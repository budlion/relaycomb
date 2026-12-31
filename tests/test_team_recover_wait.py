"""Durable queue boundaries, using only temporary Git fixtures and synthetic tools."""
import threading
import unittest
from unittest.mock import patch

import test_team as fixture
import test_team_queue_host as integrated
import fs_team
import fs_team_worker
from fs_team_resources import slot
from fs_team_store import Store


class WaitRecovery(unittest.TestCase):
    def setUp(self):
        self.team = fixture.Team()
        self.team.setUp()
        self.addCleanup(self.team.doCleanups)
        self.store = self.team.store

    def reserve(self):
        self.team.id = self.team.create(auto=True)
        return self.store.reserve(resource_wait=True)

    def test_crash_restore_requires_permission_and_rejects_stale_claim(self):
        old = self.reserve()
        peer = Store(self.store.root, self.store.path.parent)
        self.addCleanup(peer.db.close)
        peer.recover(execute=False)
        self.assertIsNone(peer.reserve())
        self.assertEqual(peer.live(old["task"])[0]["status"], "paused")
        peer.recover(execute=True)
        new = peer.reserve(resource_wait=True)
        self.assertEqual((new["id"], new["input"]), (old["id"], old["input"]))
        self.assertNotEqual(new["attempt"], old["attempt"])
        with self.assertRaises(ValueError):
            self.store.authorize_attempt(old, old["attempt"])
        peer.authorize_attempt(new, new["attempt"])
        # Crash before PID was recorded. Dispatch may already have succeeded.
        self.store.recover(execute=True)
        self.assertEqual(self.store.live(old["task"])[0]["status"], "unknown")
        self.assertIsNone(self.store.reserve())

    def test_100_mixed_faults(self):
        counts = {}
        for index in range(100):
            run = self.reserve()
            fault = index % 5
            if fault == 0:
                self.team.send("stop", run=run["id"])
            elif fault == 1:
                self.store.interrupt(run["id"])
            elif fault == 2:
                self.store.authorize_attempt(run, run["attempt"])
                counts[run["id"]] = 1
            elif fault == 3:
                self.store.authorize_attempt(run, run["attempt"])
                self.store.retry_unlaunched(run["id"], run["attempt"])
            # fault 4 simulates a process kill before admission.
            self.store.recover(execute=True)
            new = self.store.reserve(resource_wait=True)
            if fault in (0, 2):
                self.assertIsNone(new)
                if fault == 2:
                    self.team.send("reconcile", run=run["id"], confirmed=True)
                self.team.send("auto", auto=False)
                continue
            self.assertEqual(new["id"], run["id"])
            self.assertEqual(new["retried"], fault == 3)
            self.store.authorize_attempt(new, new["attempt"])
            counts[new["id"]] = counts.get(new["id"], 0) + 1
            self.store.started(new["id"], 1)
            self.team.send("auto", auto=False)
            self.store.finish(new["id"], "single result")
        self.assertEqual(len(counts), 80)
        self.assertEqual(set(counts.values()), {1})

    def test_manual_jobs_and_chat_do_not_auto_resume(self):
        self.team.send("run", step="pm")
        self.team.send("ask", roles=["pm"], text="status")
        self.assertIsNotNone(self.store.reserve(resource_wait=True))
        self.assertIsNotNone(self.store.reserve(resource_wait=True))
        self.store.recover(execute=True)
        self.assertEqual(["paused", "paused"], [r["status"] for r in self.store.live(self.team.id)])
        self.assertIsNone(self.store.reserve())

    def test_stale_head_blocks_relaunch(self):
        run = self.reserve()
        fixture.git(self.team.root, "commit", "--allow-empty", "-qm", "Changed")
        with self.assertRaises(ValueError):
            self.store.authorize_attempt(run, run["attempt"])
        self.store.recover(execute=True)
        self.assertIsNone(self.store.reserve())

    def test_unavailable_tool_stays_paused(self):
        run = self.reserve()
        self.store.available.remove(run["tool"])
        self.store.recover(execute=True)
        self.assertIsNone(self.store.reserve())
        self.assertEqual(self.store.live(run["task"])[0]["status"], "paused")


class RealScheduler(unittest.TestCase):
    setUp = integrated.HostQueue.setUp
    wait = integrated.HostQueue.wait

    def test_clean_shutdown_preserves_wait_without_starting(self):
        with slot("claude", threading.Event()):
            self.team.send("auto", auto=True)
            self.host.wake.set()
            self.wait(lambda: self.host.waiting)
            key = next(iter(self.host.waiting))
            self.host.close()
        self.assertEqual(self.team.store.live(self.team.id)[0]["status"], "paused")
        self.team.store.recover(execute=True)
        self.assertEqual(self.team.store.reserve()["id"], key)
        self.assertFalse(self.cli.with_suffix(".log").exists())

    @patch.object(fs_team, "RETRY_DELAY", 0)
    def test_busy_retry_works_once_before_process_start(self):
        original = fs_team_worker.launch
        calls = []

        def busy_once(*args, **options):
            calls.append(1)
            if len(calls) == 1:
                raise fs_team_worker.LaunchBusy("synthetic")
            return original(*args, **options)

        with patch.object(fs_team_worker, "launch", busy_once):
            self.team.send("run", step="pm")
            self.host.wake.set()
            self.wait(lambda: "pm" in self.team.t()["done"])
        self.assertEqual(len(calls), 2)
        self.assertEqual(self.cli.with_suffix(".log").read_text(), "started\n")
