"""Real SQLite connections and Git, synthetic model and release boundaries."""
import contextlib
from concurrent.futures import ThreadPoolExecutor
import threading
import unittest
from unittest.mock import patch

import test_team as fixture
import test_team_release as release
from fs_team_store import Store


class Replay(unittest.TestCase):
    def setUp(self):
        self.team = fixture.Team()
        self.team.setUp()
        self.addCleanup(self.team.doCleanups)
        self.host = self.team.store
        self.peer = Store(self.host.root, self.host.path.parent)
        self.addCleanup(self.peer.db.close)

    def test_competing_claim_and_lost_ack(self):
        # Force both schedulers through the pre-transaction read before either writes.
        gate = threading.Barrier(2, timeout=5)

        def synchronized(tx):
            @contextlib.contextmanager
            def enter():
                gate.wait()
                with tx():
                    yield
            return enter

        with ThreadPoolExecutor(max_workers=2) as pool:
            for n in range(30):
                task = self.team.create()
                t = self.host.get(task)
                body = dict(op="run", id=task, request=f"run-{n}", seq=t["seq"], rev=1, step="pm")
                a = pool.submit(self.host.change, body, True)
                b = pool.submit(self.peer.change, dict(reversed(list(body.items()))), True)
                self.assertEqual((a.result(), b.result()), (task, task))
                with patch.object(self.host, "tx", synchronized(self.host.tx)), \
                        patch.object(self.peer, "tx", synchronized(self.peer.tx)):
                    left, right = pool.submit(self.host.reserve), pool.submit(self.peer.reserve)
                    claims = [x for x in (left.result(), right.result()) if x]
                self.assertEqual(len(claims), 1)
                run = claims[0]["id"]
                self.host.started(run, 123)
                self.assertEqual(self.peer.change(body, True), task)
                self.assertTrue(self.host.finish(run, "one response"))
                self.assertFalse(self.peer.finish(run, "late response"))
                self.assertEqual(self.peer.change(body, True), task)
                self.assertIsNone(self.host.reserve())
                self.assertEqual(self.host.db.execute(
                    "SELECT COUNT(*) FROM runs WHERE task=?", (task,)).fetchone()[0], 1)

    def test_restart_never_requeues_unknown(self):
        for n in range(30):
            body = dict(op="create", flow=1, goal=f"阅读进度 {n}", request=f"req-{n}", auto=True)
            task = self.host.change(body, True)
            run = self.host.reserve()
            self.assertEqual(run["task"], task)
            self.host.started(run["id"], 123)
            self.peer.recover(execute=True)
            self.assertEqual(self.peer.change(body, True), task)
            self.assertIsNone(self.peer.reserve())
            self.assertEqual(self.peer.live(task)[0]["status"], "unknown")
            self.assertFalse(self.host.finish(run["id"], "stale"))
            # Human confirmation releases the seat for the next independent trial.
            self.team.id = task
            self.team.send("reconcile", run=run["id"], confirmed=True)
            self.assertIsNone(self.peer.reserve())

    def test_reused_request_must_match_and_legacy_receipts_fail_closed(self):
        task = self.team.create(request="fixed")
        with self.assertRaisesRegex(ValueError, "内容已变化"):
            self.team.create(request="fixed", title="different")
        with self.host.db:
            self.host.db.execute("DELETE FROM request_payloads WHERE id='fixed'")
        with self.assertRaisesRegex(ValueError, "旧版请求"):
            self.team.create(request="fixed")
        self.assertEqual(self.host.get(task)["title"], "sample")
        self.assertEqual(self.host.db.execute("SELECT COUNT(*) FROM requests").fetchone()[0], 2)


class Dispatch(unittest.TestCase):
    def test_replaying_uncertain_dispatch_never_posts_again(self):
        f = release.Release()
        f.setUp()
        self.addCleanup(f.doCleanups)
        f.tag()
        f.remote = f.sha
        f.outcome = "lost"
        with patch.object(release.github, "_api", f.api):
            token = f.call("releasePlan", version="v1")["token"]
            receipt = f.call("releaseStart", token=token, confirm=True)
            self.assertEqual(receipt["state"], "unknown")
            for _ in range(30):
                f.executor = release.Releases(f.team.store)
                with self.assertRaises(ValueError):
                    f.call("releaseStart", token=token, confirm=True)
                with self.assertRaises(ValueError):
                    f.call("releasePlan", version="v1")
            self.assertEqual(f.posts, 1)
