"""Exercise resource limits with isolated Python hosts. No model or network access."""
from concurrent.futures import ThreadPoolExecutor
import os
from pathlib import Path
import select
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
import fs_team_resources as resources


def worker(tool, limit, child):
    # Hold until explicitly released. A separate process can stand in for a
    # CLI surviving its host, without leaving an orphan for the test to reap.
    resources.LIMIT = int(limit)
    with resources.slot(tool, threading.Event(), label="synthetic host") as register:
        if int(child):
            register(int(child))
        print("started", flush=True)
        sys.stdin.readline()


class ResourceQueue(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        env = patch.dict(os.environ, RELAYCOMB_CONFIG_DIR=directory.name)
        env.start()
        self.addCleanup(env.stop)

    def spawn(self, tool, child=0):
        proc = subprocess.Popen(
            [sys.executable, "-ISB", str(Path(__file__).resolve()), tool,
             str(resources.LIMIT), str(child)],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        )
        self.addCleanup(self.reap, proc)
        return proc

    @staticmethod
    def reap(proc):
        if proc.poll() is None:
            proc.kill()
        proc.communicate(timeout=5)

    def started(self, proc):
        ready, _, _ = select.select([proc.stdout], [], [], 8)
        self.assertTrue(ready, resources.snapshot())
        if proc.stdout.readline() != b"started\n":
            self.fail(proc.communicate(timeout=5)[1].decode())

    def release(self, proc):
        _, stderr = proc.communicate(input=b"release\n", timeout=5)
        self.assertEqual(proc.returncode, 0, stderr.decode())

    def wait_counts(self, running, waiting):
        deadline = time.monotonic() + 8
        while True:
            state = resources.snapshot()
            if (state["running"], state["waiting"]) == (running, waiting):
                return state
            if time.monotonic() > deadline:
                self.fail(f"expected {running} running, {waiting} waiting: {state}")
            time.sleep(.03)

    @patch.object(resources, "LIMIT", 2)
    def test_cross_project_fifo_and_free_tool_bypass(self):
        first = self.spawn("codex")
        self.started(first)
        second = self.spawn("codex")
        self.wait_counts(1, 1)
        third = self.spawn("codex")
        self.wait_counts(1, 2)
        # A blocked tool must not idle a slot usable by a different tool.
        other = self.spawn("agy")
        self.started(other)
        last = self.spawn("claude")
        state = self.wait_counts(2, 3)
        self.assertEqual(state["local"], [])
        self.assertEqual((state["limit"], state["perTool"]), (2, 1))
        self.release(first)
        self.started(second)
        self.wait_counts(2, 2)
        self.release(other)
        self.started(last)
        self.wait_counts(2, 1)
        self.release(second)
        self.started(third)
        self.wait_counts(2, 0)
        self.release(third)
        self.release(last)
        self.wait_counts(0, 0)

    @patch.object(resources, "LIMIT", 2)
    def test_simultaneous_submissions_never_overbook(self):
        tools = ("codex", "claude", "agy") * 3
        gate = threading.Barrier(len(tools), timeout=5)
        stop = threading.Event()
        lock = threading.Lock()
        active = set()

        def run(tool):
            gate.wait()
            with resources.slot(tool, stop):
                with lock:
                    self.assertNotIn(tool, active)
                    self.assertLess(len(active), 2)
                    active.add(tool)
                time.sleep(.04)
                with lock:
                    active.remove(tool)

        with ThreadPoolExecutor(max_workers=len(tools)) as pool:
            jobs = [pool.submit(run, tool) for tool in tools]
            try:
                for job in jobs:
                    job.result(timeout=10)
            finally:
                stop.set()
        self.assertEqual(self.wait_counts(0, 0)["recent"], len(tools))

    def test_cancel_waiter_no_call_or_quota(self):
        stop = threading.Event()
        waiting = threading.Event()
        def pending():
            with resources.slot("agy", stop, progress=lambda status: waiting.set() if status else None):
                self.fail("Cancelled operation was admitted")
        with resources.slot("agy", threading.Event()):
            with ThreadPoolExecutor(max_workers=1) as pool:
                future = pool.submit(pending)
                try:
                    self.assertTrue(waiting.wait(timeout=5))
                    state = self.wait_counts(1, 1)
                    row, = [r for r in state["local"] if r["position"]]
                    self.assertTrue(row["reason"])
                    self.assertEqual(row["tool"], "agy")
                finally:
                    stop.set()
                with self.assertRaises(ValueError):
                    future.result(timeout=5)
            self.wait_counts(1, 0)
        self.assertEqual(self.wait_counts(0, 0)["recent"], 1)
        with self.assertRaises(ValueError), resources.slot("agy", stop):
            self.fail("Pre-cancelled operation was admitted")

    def test_dead_host_and_waiter_cleanup(self):
        holder = self.spawn("claude")
        self.started(holder)
        dead = self.spawn("claude")
        self.wait_counts(1, 1)
        live = self.spawn("claude")
        self.wait_counts(1, 2)
        dead.kill()
        dead.wait(timeout=5)
        self.wait_counts(1, 1)
        holder.kill()
        holder.wait(timeout=5)
        self.started(live)
        self.release(live)
        self.assertEqual(self.wait_counts(0, 0)["recent"], 2)

    def test_live_agent_survives_host(self):
        agent = subprocess.Popen([sys.executable, "-ISB", "-c", "import time; time.sleep(30)"])
        self.addCleanup(self.reap, agent)
        holder = self.spawn("codex", agent.pid)
        self.started(holder)
        holder.kill()
        holder.wait(timeout=5)
        pending = self.spawn("codex")
        self.wait_counts(1, 1)
        agent.kill()
        agent.wait(timeout=5)
        self.started(pending)
        self.release(pending)
        self.wait_counts(0, 0)

    @patch.object(resources, "PER_MINUTE", 2)
    @patch.object(resources, "WINDOW", 1.0)
    def test_rolling_budget_and_failed_body_release(self):
        stop = threading.Event()
        start = time.monotonic()
        with self.assertRaisesRegex(RuntimeError, "synthetic"), resources.slot("agy", stop):
            raise RuntimeError("synthetic")
        with resources.slot("claude", stop):
            self.wait_counts(1, 0)
        messages = []
        with resources.slot("codex", stop, progress=messages.append):
            self.assertGreaterEqual(time.monotonic() - start, resources.WINDOW - .01)
            self.assertTrue(any(messages))
            self.assertLessEqual(resources.snapshot()["recent"], 2)
        self.wait_counts(0, 0)


if __name__ == "__main__":
    if len(sys.argv) == 4 and sys.argv[1] in {"codex", "agy", "claude"}:
        worker(*sys.argv[1:])
    else:
        unittest.main()
