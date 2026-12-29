"""Local-only archive with stable cursors and bounded live previews."""

import http.client
import json
from pathlib import Path
import sys
import tempfile
import threading
import time
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
import fs_team
from fs_team_store import Store


class FlowHistory(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.open()
        self.ticket = {"id": "T-1", "rev": 1}

    def open(self):
        self.store = Store(self.root, self.root / "db")
        self.addCleanup(self.store.db.close)

    def add(self, task, *texts):
        with self.store.tx():
            for text in texts:
                self.store.flow(task, "pm", "design", "交接", text, "design.agy")
            self.store.log(task, "test")

    def test_cursor_revision_isolation_and_reopen(self):
        original = ["消息 " + str(i) + "a" * 700 for i in range(99)]
        self.add(self.ticket, *original)
        self.add({"id": "T-2", "rev": 1}, "other")
        self.add({"id": "@team", "rev": 1}, "discussion")
        self.ticket["rev"] = 2
        self.add(self.ticket, "rev2")
        recent = self.store.get("T-1")["flows"]
        self.assertEqual(len(recent), 60)
        self.assertTrue(recent[-2]["text"].endswith("…"))
        self.assertLessEqual(len(recent[-2]["text"]), 601)
        page = self.store.flow_page("T-1", 1)
        self.assertEqual(len(page["items"]), 20)
        self.ticket["rev"] = 3
        self.add(self.ticket, "rev3")
        self.store.db.close()
        self.open()
        saved = []
        while True:
            saved.extend(page["items"])
            if not page["before"]:
                break
            page = self.store.flow_page("T-1", 1, page["before"])
        self.assertEqual([f["text"] for f in saved], original[::-1])
        self.assertEqual(saved[0]["id"], recent[-2]["id"])
        self.assertEqual(saved[0]["member"], "design.agy")
        self.assertEqual(self.store.flow_page("T-1")["items"][0]["text"], "rev3")
        self.assertEqual(self.store.flow_page("@team")["items"][0]["text"], "discussion")

    def test_legacy_import_and_rollback(self):
        self.add(self.ticket, "x" * 701)
        with self.store.tx():
            self.store.db.execute("DROP TABLE flow_log")
        for _ in range(2):
            self.store.db.close()
            self.open()
        with self.assertRaises(RuntimeError):
            with self.store.tx():
                self.store.flow(self.ticket, "design", "lead", "已返回", "aborted")
                raise RuntimeError()
        entries = self.store.flow_page("T-1")["items"]
        self.assertEqual(len(entries), 1)
        self.assertTrue(entries[0]["legacy"])
        self.assertEqual(entries[0]["text"], "x" * 600 + "…")

    def test_permissions_and_big_record(self):
        self.add(self.ticket, "previous", "  " + "一" * 130000 + "\n")
        host = fs_team.Host(self.store)
        host.control.invitations["fixture"] = "remote"
        host.control.expires = time.monotonic() + 30
        host.control.allow_run = True
        server = fs_team.serve(host)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)

        def call(key, path="/flow-log/T-1/1/0"):
            conn = http.client.HTTPConnection(server.authority, timeout=4)
            try:
                conn.request("GET", path, headers={"Authorization": "Bearer " + key})
                response = conn.getresponse()
                return response.status, json.loads(response.read())
            finally:
                conn.close()

        for key in ("", "remote", server.viewer):
            self.assertEqual(call(key)[0], 403)
        for path in ("/flow-log/T-1/1/-1", "/flow-log/T-1/1/9223372036854775808", "/flow-log/T-2/1/0"):
            self.assertEqual(call(server.owner, path)[0], 400)
        status, page = call(server.owner)
        self.assertEqual(status, 200)
        self.assertEqual(len(page["items"]), 1)
        self.assertEqual(page["items"][0]["text"], "  " + "一" * 130000 + "\n")
        self.assertIsNotNone(page["before"])


if __name__ == "__main__":
    unittest.main()
