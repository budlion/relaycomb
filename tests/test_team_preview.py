"""The Mac launcher owns a private pipe, one loopback endpoint and a temporary demo."""
import contextlib
import http.client
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest
from urllib.parse import urlsplit


ENTRY = Path(__file__).resolve().parents[1] / "src" / "fs_team_preview.py"


class Preview(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.home = Path(folder.name).resolve()
        self.env = dict(PATH=os.environ["PATH"], HOME=str(self.home), TMPDIR=str(self.home),
                        GIT_CONFIG_NOSYSTEM="1", LANG="en_US.UTF-8")

    @contextlib.contextmanager
    def launch(self, *args):
        with subprocess.Popen(
            [sys.executable, "-ISB", str(ENTRY), *args], env=self.env,
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, cwd=self.home,
        ) as child:
            try:
                url = urlsplit(child.stdout.readline().decode().strip())
                self.assertEqual(url.hostname, "127.0.0.1")
                self.assertTrue(url.fragment)
                self.port = url.port
                self.headers = {"Authorization": "Bearer " + url.fragment,
                                "Origin": "http://" + url.netloc, "Content-Type": "application/json"}
                yield
            finally:
                child.stdin.close()
                try:
                    child.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    child.kill()
                    raise
                self.assertEqual(child.returncode, 0)

    def request(self, cmd=None, path="/state"):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        with contextlib.closing(conn):
            if cmd:
                conn.request("POST", "/command", json.dumps(cmd), self.headers)
            else:
                conn.request("GET", path, headers=self.headers)
            response = conn.getresponse()
            self.assertEqual(response.status, 200)
            return json.loads(response.read())

    def wait_stage(self, step):
        for _ in range(100):
            tasks = self.request()["tasks"]
            if len(tasks) == 2 and all(step in t["ready"] for t in tasks):
                return tasks
            time.sleep(0.12)
        self.fail("Sample failed to reach " + step)

    def test_synthetic_workers_and_parent_exit(self):
        with self.launch():
            self.assertEqual(self.request()["preview"], "sample")
            for task in self.wait_stage("approve"):
                self.request(dict(op="approve", id=task["id"], request=task["id"],
                                  seq=task["seq"], rev=task["rev"]))
            self.wait_stage("integrate")
            self.assertTrue(all(r["session"] == "sample" for r in self.request()["runs"]))
        self.assertFalse(list(self.home.glob("relaycomb-sample-*")))
        self.assertFalse((self.home / ".config").exists())
        with self.assertRaises(OSError):
            self.request()

    def init_project(self):
        for args in (["init", "-q"], ["commit", "--allow-empty", "-qm", "initial"]):
            subprocess.run(["git", "-c", "user.name=Test", "-c", "user.email=test@example.invalid",
                            *args], cwd=self.home, env=self.env, check=True)

    def test_real_project_starts_idle_without_samples(self):
        self.init_project()
        with self.launch(str(self.home), "0"):
            state = self.request()
            self.assertEqual(state["preview"], "project")
            self.assertFalse(state["execute"])
            self.assertEqual(state["tasks"], [])
            self.assertNotIn("remaining", state)
            self.assertNotIn("freeCalls", state)

    def test_three_provider_cli_barrier_and_rediscovery(self):
        self.init_project()
        self.env["PATH"] = str(self.home) + os.pathsep + "/usr/bin:/bin"
        script = """#!/bin/sh
set -eu
read_payload=$(cat)
test -n "$read_payload"
name=${0##*/}
pwd > "$HOME/$name.ready"
for i in $(seq 1 60); do
  if [ -f "$HOME/claude.ready" ] && [ -f "$HOME/agy.ready" ] && [ -f "$HOME/codex.ready" ]; then
    case "$name" in
      claude) echo '{"type":"result","result":"Claude report"}' ;;
      agy) echo '{"event":"result","result":{"status":"SUCCESS","response":"Agy report"}}' ;;
      codex)
        case "$*" in *"--sandbox read-only"*"--json -"*) ;; *) exit 22;; esac
        echo '{"type":"thread.started","thread_id":"fixture"}'
        echo '{"type":"item.completed","item":{"type":"reasoning","text":"never display"}}'
        echo '{"type":"item.completed","item":{"type":"agent_message","text":"Codex report"}}'
        echo '{"type":"turn.completed"}'
        ;;
    esac
    exit 0
  fi
  sleep 0.05
done
exit 21
"""
        def install(name):
            path = self.home / name
            path.write_text(script)
            path.chmod(0o700)
        install("codex")
        with self.launch(str(self.home), "--execute"):
            self.assertEqual(["codex"], self.request()["defaults"]["pm"])
            install("claude")
            install("agy")
            self.assertCountEqual(["claude", "agy", "codex"], self.request(dict(op="detectTools"))["available"])
            plan = self.request(dict(op="intent", text="给产品经理配置 Claude、Codex 和 Antigravity 并行"))
            self.assertCountEqual(["claude", "agy", "codex"], plan["body"]["tools"])
            self.request(dict(plan["body"], request="setup"))
            self.request(dict(op="create", goal="搜索条", flow=1, request="create", auto=True))
            for _ in range(80):
                task = self.request()["tasks"][0]
                if task["choices"].get("pm"):
                    break
                time.sleep(.1)
            self.assertCountEqual(["Claude report", "Agy report", "Codex report"],
                                  [c["text"] for c in task["choices"].get("pm", [])])
            self.assertEqual(3, len({p.read_text() for p in self.home.glob("*.ready")}))
            self.assertNotIn("never display", str(self.request()))

    def test_execute_enables_only_an_explicit_project_and_starts_idle(self):
        self.init_project()
        stub = self.home / "claude"
        stub.write_text("#!/bin/sh\nexit 1\n")
        stub.chmod(0o700)
        self.env["PATH"] = str(self.home) + os.pathsep + self.env["PATH"]
        with self.launch(str(self.home), "--execute"):
            state = self.request()
            self.assertEqual("project", state["preview"])
            self.assertTrue(state["execute"])
            self.assertFalse(state["runs"])
            self.assertNotIn("remaining", state)
            self.assertNotIn("freeCalls", state)

    def test_enable_after_local_registration_claims_once(self):
        self.init_project()
        for name in ("claude", "agy"):
            stub = self.home / name
            stub.write_text('#!/bin/sh\necho called >> "$HOME/invoked"\nexit 1\n')
            stub.chmod(0o700)
        self.env["PATH"] = str(self.home) + os.pathsep + "/usr/bin:/bin"
        with self.launch(str(self.home), "0"):
            self.request(dict(op="create", goal="支持搜索", flow=1, request="first", autoOnEnable=True))
            self.request(dict(op="create", goal="手动登记", flow=1, request="manual"))
            self.assertFalse(self.request()["execute"])
            self.assertEqual(self.request()["pendingCalls"], 1)
            plan = self.request(path="/call-preview")
            self.assertEqual(plan["count"], 1)
            job, = plan["jobs"]
            self.assertEqual({k: job[k] for k in ("id", "rev", "roles", "title", "tools")},
                             dict(id="T-1", rev=1, roles="产品经理", title="支持搜索", tools=["claude"]))
            self.assertFalse(self.request()["runs"])
        with self.launch(str(self.home), "--execute"):
            self.assertTrue(self.request()["execute"])
            for _ in range(80):
                if (self.home / "invoked").exists():
                    break
                time.sleep(.05)
            self.assertEqual((self.home / "invoked").read_text().splitlines(), ["called"])
        with self.launch(str(self.home), "0"):
            self.assertFalse(self.request()["execute"])
            self.assertEqual(len(self.request()["runs"]), 1)

    def test_numeric_grants_cannot_enable_execution_or_fall_back_to_sample(self):
        self.init_project()
        for grant in ("1", "100", "101"):
            with self.subTest(grant=grant):
                result = subprocess.run(
                    [sys.executable, "-ISB", str(ENTRY), str(self.home), grant],
                    env=self.env, cwd=self.home, stdin=subprocess.DEVNULL, capture_output=True, timeout=10,
                )
                self.assertEqual(b"project", result.stdout.strip())
