"""7.0-06. Drop a committed response, restart, then challenge the old grant and run."""
import http.client
import json
import subprocess
import sys
import threading
import unittest
import uuid
from contextlib import contextmanager

import test_team as fixture
import fs_team


class DispatchFaults(unittest.TestCase):
    def post(self, token, payload, expected=200):
        conn = http.client.HTTPConnection(self.server.authority, timeout=5)
        try:
            conn.request("POST", "/command", json.dumps(payload), {
                "Authorization": "Bearer " + token, "Content-Type": "application/json",
                "Origin": "http://" + self.server.authority,
            })
            reply = conn.getresponse()
            self.assertEqual(reply.status, expected)
            return json.loads(reply.read())
        finally:
            conn.close()

    @contextmanager
    def reopen(self, folder):
        store = fs_team.Store(self.root, folder)
        host = fs_team.Host(store, object())  # No worker thread or external model.
        host.preview = "project"
        self.server = fs_team.serve(host)
        worker = threading.Thread(target=self.server.serve_forever, args=(.002,), daemon=True)
        worker.start()
        try:
            store.recover(execute=True)
            token = host.command(dict(op="shareStart", allowRun=True))["token"]
            yield host, store, token
        finally:
            self.server.shutdown()
            self.server.server_close()
            worker.join()
            host.close()
            store.db.close()

    def test_100_lost_receipts_and_restarts(self):
        fixture_team = fixture.Team()
        fixture_team.setUp()
        self.addCleanup(fixture_team.doCleanups)
        self.root = fixture_team.root
        base = fs_team.head(self.root)
        for index in range(100):
            with self.subTest(round=index):
                self.round_trip(self.root.parent / str(index), base, index)

    def launch(self, store, run, folder):
        store.authorize_attempt(run, run["attempt"])
        with subprocess.Popen([sys.executable, "-IB", "-c",
                               "with open('starts', 'a') as f: f.write('x')"], cwd=folder) as proc:
            store.started(run["id"], proc.pid)
            self.assertEqual(proc.wait(timeout=5), 0)

    def round_trip(self, folder, base, index):
        with self.reopen(folder) as (host, store, old):
            query = dict(op="delegateStatus", key=str(uuid.uuid4()), project=store.dispatch_project())
            send = dict(query, op="delegate", base=base, goal=f"合成搜索需求 {index}")
            # Fault at the HTTP boundary after the real handler committed the receipt.
            # The client sees EOF, never the body; don't substitute a successful response.
            class DropReply(fs_team.Handler):
                def answer(self, status, data, *args, **kwargs):
                    if status == 200:
                        self.close_connection = True
                        return
                    return super().answer(status, data, *args, **kwargs)

            self.server.RequestHandlerClass = DropReply
            with self.assertRaises(http.client.RemoteDisconnected):
                self.post(old, send)
            self.server.RequestHandlerClass = fs_team.Handler
            run = store.reserve(resource_wait=True)
            self.assertEqual(run["stage"], "pm")
            # Half the hosts were still queued for a resource, half already launched.
            if index % 2:
                self.launch(store, run, folder)
            host.command(dict(op="shareStop"))
            self.post(old, query, 403)
            self.post(old, send, 403)

        with self.reopen(folder) as (_, store, new):
            self.post(old, query, 403)
            report = self.post(new, query)
            self.assertEqual(report["id"], run["task"])
            self.assertEqual(self.post(new, send), {"id": run["task"]})
            self.post(new, dict(send, goal="更换需求后重放"), 400)
            if index % 2:
                self.assertEqual(report["state"], "unknown")
            else:
                self.assertEqual(report["state"], "running")
                resumed = store.reserve(resource_wait=True)
                self.assertEqual(resumed["id"], run["id"])
                with self.assertRaises(ValueError):
                    store.authorize_attempt(run, run["attempt"])
                self.launch(store, resumed, folder)
                store.interrupt(resumed["id"])
            self.assertIsNone(store.reserve())
            self.assertEqual((folder / "starts").read_text(), "x")
            self.assertFalse(store.finish(run["id"], "迟到的产品方案"))
            self.assertEqual(self.post(new, query)["state"], "unknown")
            self.assertNotIn("pm", store.get(run["task"])["done"])
            self.assertEqual(store.summary()["total"], 1)
            rows = store.db.execute("SELECT id,status,started FROM runs").fetchall()
            self.assertEqual([(r["id"], r["status"]) for r in rows], [(run["id"], "unknown")])
            self.assertIsNotNone(rows[0]["started"])
