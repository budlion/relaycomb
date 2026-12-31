"""Host-side delegation tests. Never launch providers or touch the user's queue."""
from concurrent.futures import ThreadPoolExecutor
import unittest
import uuid

import test_team as fixture
import fs_team


class Delegation(unittest.TestCase):
    def setUp(self):
        self.team = fixture.Team()
        self.team.setUp()
        self.addCleanup(self.team.doCleanups)
        self.store = self.team.store
        self.host = fs_team.Host(self.store)
        self.host.preview = "project"
        self.host.transport = object()
        self.addCleanup(self.host.close)
        self.host.command(dict(op="shareStart", allowRun=True))
        self.project = self.store.dispatch_project()
        self.query = dict(op="delegateStatus", key=str(uuid.uuid4()), project=self.project)
        self.send = dict(self.query, op="delegate", goal="优化书架搜索", base=fs_team.head(self.team.root))

    def remote(self, data):
        return self.host.command(data, remote=True)

    def test_replay_and_restore(self):
        self.assertEqual(self.remote(self.query)["state"], "unknown")
        with ThreadPoolExecutor(max_workers=5) as pool:
            replies = list(pool.map(self.remote, [self.send]*12))
        self.assertEqual({r["id"] for r in replies}, {"T-2"})
        self.assertTrue(self.store.get("T-2")["auto"])
        self.assertEqual(self.remote(self.query)["state"], "running")
        with self.assertRaises(ValueError):
            self.remote(dict(self.send, goal="另一个需求"))
        restored = fs_team.Store(self.team.root, self.store.path.parent)
        self.addCleanup(restored.db.close)
        self.assertEqual(restored.dispatch_project(), self.project)
        self.assertEqual(restored.dispatch_status("delegate:"+self.send["key"])["id"], "T-2")
        for _ in range(100):
            self.assertEqual(self.remote(self.send)["id"], "T-2")
        self.assertEqual(restored.summary()["total"], 2)
        self.assertEqual(len(self.store.live("T-2")), 1)

    def test_scope(self):
        for change in [dict(project="other"),dict(base="old"),dict(key="invalid")]:
            with self.assertRaises(ValueError):
                self.remote(dict(self.send, **change))
        with self.assertRaises(ValueError):
            self.host.command(self.send)
        self.host.transport = None
        with self.assertRaises(ValueError):
            self.remote(self.send)
        self.host.transport = object()
        for flags in [dict(allowRun=True, mobile=True),dict(allowRun=False)]:
            self.host.command(dict(op="shareStart", **flags))
            self.assertEqual(self.host.dispatch_info(True), {})
            with self.assertRaises(ValueError):
                self.remote(self.send)
        self.assertEqual(self.store.summary()["total"], 1)

    def test_review(self):
        self.team.id = self.remote(self.send)["id"]
        for step in ("pm", "design"):
            run = self.store.reserve()
            self.assertEqual(run["stage"], step)
            self.store.started(run["id"], 1234)
            self.assertEqual(self.team.finish(run), "returned")
        self.assertEqual(self.remote(self.query)["state"], "review")
        self.team.send("approve")
        for _ in range(4):
            run = self.store.reserve()
            self.assertIsNotNone(run)
            self.store.started(run["id"], 1234)
            self.assertEqual(self.team.finish(run), "returned")
        self.assertEqual(self.remote(self.query)["state"], "review")
        self.team.send("integrate")
        task = self.team.t()
        fixture.git(self.team.root, "apply", "--check", "-",
                    input=task["done"]["integrate"]["patch"].encode())
        self.assertEqual((self.team.root / "a.py").read_text(), "old")
        self.assertEqual(self.remote(self.query)["state"], "review")
