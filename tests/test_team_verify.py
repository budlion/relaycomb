import io
import os
import zipfile
from pathlib import Path
import sys
import tempfile
import threading
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
import fs_team_verify as v

BUG = "def search(items, query):\n    return [x for x in items if query in x]\n"
FIX = BUG.replace("query in", "query.strip() in")
GOAL = "搜索忽略首尾空格，空查询返回全部结果，保留原顺序"
TEST = """import unittest
from search import search
class Search(unittest.TestCase):
    def test_trim(self):
        self.assertEqual(search(['ba', 'x', 'ac'], ' a '), ['ba', 'ac'])
    def test_blank(self):
        self.assertEqual(search(['a', 'b'], '  '), ['a', 'b'])
    def test_order(self):
        self.assertEqual(search(['ba', 'ac'], 'a'), ['ba', 'ac'])
"""


class Check(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        (self.root / "search.py").write_text(BUG)
        (self.root / "test_search.py").write_text(TEST)
        v.isolated(self.root, "init", "-q")
        v.isolated(self.root, "add", ".")
        v.isolated(self.root, "-c", "user.name=test", "-c", "user.email=test@example.invalid",
                   "commit", "-qm", "fixture")
        self.base = v.head(self.root)
        self.stop = threading.Event()
        self.state = {}

    def check(self):
        v.execute(self.root, self.base, GOAL, self.stop, self.state.update)
        self.assertEqual((self.root / "search.py").read_text(), BUG)
        self.assertEqual(v.head(self.root), self.base)
        self.assertEqual(self.state["exitCode"], 0)
        self.assertEqual(self.state["sha256"], v.digest(self.state["patch"].encode()))
        v.isolated(self.root, "apply", "--check", "-", data=self.state["patch"].encode())

    @unittest.skipUnless(os.getenv("RELAY_VERIFY_LIVE"), "explicit synthetic Codex run")
    def test_live(self):
        self.check()
        print(self.state["log"], self.state["sha256"])

    @unittest.skipUnless(os.getenv("RELAY_VERIFY_MAC"), "real macOS sandbox")
    def test_real_runner(self):
        code, log = v.verify(self.root, self.stop)
        self.assertIn("failures=2", log)
        self.assertNotEqual(code, 0)
        with patch.object(v, "generate", side_effect=[{"search.py": BUG+"\n"}, {"search.py": FIX}]):
            self.check()
        self.assertEqual(self.state["attempt"], 2)
        self.assertIn("Ran 3 tests", self.state["log"])

    @patch.object(v.sys, "platform", "darwin")
    def test_boundary(self):
        for candidate in ({"test_search.py":"pass"}, {"../search.py":FIX}, {"search.py":BUG}):
            with patch.object(v, "generate", return_value=candidate), self.assertRaises(ValueError):
                v.execute(self.root, self.base, GOAL, self.stop, self.state.update)

    @unittest.skipUnless(os.getenv("RELAY_VERIFY_MAC"), "real macOS sandbox")
    def test_real_candidate(self):
        candidate = v.diff({"search.py": BUG}, {"search.py": FIX})
        with patch.object(v, "generate", side_effect=AssertionError):
            v.execute(self.root, self.base, GOAL, self.stop, self.state.update, candidate)
        self.assertEqual(self.state["exitCode"], 0)

    @unittest.skipUnless(os.getenv("RELAY_VERIFY_MAC"), "real macOS sandbox")
    def test_sandbox_restrictions(self):
        (self.root / "test_search.py").write_text("""import unittest, socket, subprocess
class Isolation(unittest.TestCase):
    def test_limits(self):
        with self.assertRaises(OSError):
            open('probe.txt', 'w')
        with self.assertRaises(OSError):
            subprocess.run(['/usr/bin/true'])
        with self.assertRaises(OSError):
            socket.create_connection(('127.0.0.1', 1))
""")
        code, log = v.verify(self.root, self.stop)
        self.assertEqual(code, 0, log)
        self.assertFalse((self.root / "probe.txt").exists())

    def test_owner_confirmation_replay_and_recovery(self):
        import json
        from fs_team import Store, Host
        store = Store(self.root, self.root / "state")
        self.addCleanup(store.db.close)
        host = Host(store, object())
        self.addCleanup(host.close)
        plan = dict(op="planCheck", goal=GOAL)
        with self.assertRaises(ValueError):
            host.command(plan, remote=True)
        token = host.command(plan)["token"]
        start = dict(op="startCheck", token=token)
        with self.assertRaises(ValueError):
            host.command(dict(op="startCheck", token="bogus"))
        with patch.object(v, "generate", return_value={"search.py": FIX}) as model, patch.object(
            v, "verify", return_value=(0, "ok")
        ), patch.object(v.sys, "platform", "darwin"):
            host.command(start)
            host.checks.worker.join(10)
            self.assertEqual(host.checks.latest()["status"], "passed")
            host.command(start)
            model.assert_called_once()
        record = host.checks.latest()
        with zipfile.ZipFile(io.BytesIO(v.engineering.bundle(self.root, record))) as archive:
            self.assertEqual(archive.read("project/search.py"), FIX.encode())
            self.assertEqual(json.loads(archive.read("verification.json"))["sourceSha256"],
                             record["sourceSha256"])
        record["status"] = "running"
        with store.db:
            store.db.execute("UPDATE local_checks SET data=?", (json.dumps(record),))
        self.assertEqual(v.Checks(store).latest()["status"], "interrupted")

    @patch.object(v.sys, "platform", "darwin")
    def test_moved(self):
        with self.assertRaisesRegex(ValueError, "提交"):
            v.execute(self.root, "other", GOAL, self.stop, self.state.update)


if __name__ == "__main__":
    unittest.main()
