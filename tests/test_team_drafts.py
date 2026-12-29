"""Private draft state must not reach shared project views or commands."""
import json
import sys
import tempfile
import threading
import unittest
import uuid
from http.client import HTTPConnection
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
from fs_team import Host, Store, serve


class DraftTests(unittest.TestCase):
    def test_owner_only_and_compare_before_write(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name) / "project"
        root.mkdir()
        store = Store(root, root.parent / "private")
        self.addCleanup(store.db.close)
        host = Host(store)
        self.addCleanup(host.close)
        host.preview = "project"
        remote = host.command(dict(op="shareStart", request=uuid.uuid4().hex))["token"]
        server = serve(host)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)

        def request(token, data=None, path="/drafts"):
            conn = HTTPConnection(server.authority, timeout=4)
            try:
                conn.request("POST" if data else "GET", path, json.dumps(data) if data else None, {
                    "Authorization": "Bearer " + token,
                    "Origin": "http://" + server.authority,
                    "Content-Type": "application/json",
                })
                reply = conn.getresponse()
                return reply.status, json.loads(reply.read())
            finally:
                conn.close()

        version = store.version
        saved = dict(version=0, entries=[["main", "T1", "secret-note"]])
        owner = server.owner
        self.assertEqual((200, {"version": 1}), request(owner, saved))
        self.assertEqual(version, store.version)
        self.assertEqual(400, request(owner, dict(version=0, entries=[]))[0])
        self.assertEqual(400, request(owner, dict(version=1, entries=[["action", "T1", "run"]]))[0])
        for token in (remote, server.viewer):
            self.assertEqual(403, request(token)[0])
            self.assertEqual(403, request(token, dict(version=1, entries=[]))[0])
            status, state = request(token, path="/state")
            self.assertEqual(200, status)
            self.assertNotIn("secret-note", str(state))
            self.assertNotIn("draftStore", state)
        self.assertEqual((200, dict(saved, version=1)), request(owner))
