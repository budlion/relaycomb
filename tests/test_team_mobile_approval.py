"""One mobile approval, scoped to an invitation and an immutable review snapshot."""
from concurrent.futures import ThreadPoolExecutor
import http.client
import json
import threading
import unittest
from unittest.mock import patch

import test_team as fixture
import fs_team


class MobileApproval(unittest.TestCase):
    def setUp(self):
        self.team = fixture.Team()
        self.team.setUp()
        self.addCleanup(self.team.doCleanups)
        self.team.do("pm", "design")
        self.host = fs_team.Host(self.team.store)
        self.host.preview = "project"
        self.addCleanup(self.host.close)
        self.server = fs_team.serve(self.host)
        self.owner = self.server.owner
        self.addCleanup(self.server.server_close)
        threading.Thread(target=self.server.serve_forever, args=(.02,), daemon=True).start()
        self.addCleanup(self.server.shutdown)

    def http(self, token, data=None, status=200, version=""):
        client = http.client.HTTPConnection(self.server.authority, timeout=5)
        try:
            headers = {"Authorization": "Bearer " + token, "Content-Type": "application/json",
                       "Origin": "http://" + self.server.authority, "If-None-Match": version}
            if data is None:
                client.request("GET", "/state", headers=headers)
            else:
                client.request("POST", "/command", json.dumps(data), headers)
            response = client.getresponse()
            self.assertEqual(response.status, status)
            return json.loads(response.read()) if status != 304 else {}
        finally:
            client.close()

    def share(self, mobile=True, execute=True):
        return self.http(self.owner, dict(op="shareStart", grantID="only",
                                          mobile=mobile, allowRun=execute))["token"]

    def grant(self):
        t = self.team.t()
        session = self.http(self.owner)["mobileApprovalSession"]
        return dict(op="mobileApprovalGrant", session=session, id=t["id"],
                    rev=t["rev"], seq=t["seq"], confirmed=True)

    def enable(self):
        payload = self.grant()
        ticket = self.http(self.owner, payload)["mobileApproval"]
        self.assertEqual(ticket, self.http(self.mobile)["mobileApproval"])
        return dict(op="mobileApprove", request="once", nonce=ticket["nonce"],
                    id=ticket["id"], seq=ticket["seq"], rev=ticket["rev"], confirmed=True)

    def test_scope_and_visibility(self):
        for mobile, run in [(False, True), (True, False)]:
            self.share(mobile, run)
            self.assertNotIn("mobileApprovalSession", self.http(self.owner))
        self.mobile = self.share()
        payload = self.grant()
        self.http(self.mobile, payload, 400)
        self.http(self.owner, dict(payload, confirmed=False), 400)
        self.http(self.owner, dict(payload, seq=0), 400)
        self.share()
        self.http(self.owner, payload, 400)
        self.mobile = self.share()
        before = self.http(self.mobile)
        self.assertNotIn("mobileApproval", before)
        self.assertNotIn("mobileApprovalSession", before)
        data = self.enable()
        changed = self.http(self.mobile, version=before["version"])
        self.assertNotIn("mobileApproval", self.http(self.server.viewer))
        for op in ("approve", "releaseStart", "release", "mobileApprovalRevoke"):
            self.http(self.mobile, dict(data, op=op), 400)
        for invalid in ({"confirmed": False}, {"confirmed": 1}, {"seq": 0}, {"rev": 0},
                        {"nonce": "invalid"}, {"id": "T-2"}):
            self.http(self.mobile, dict(data, **invalid), 400)
        self.http(self.owner, dict(op="mobileApprovalRevoke", nonce=data["nonce"]))
        self.assertNotIn("mobileApproval", self.http(self.mobile, version=changed["version"]))
        self.http(self.mobile, data, 400)
        self.assertNotIn("approve", self.team.t()["done"])

    def test_expiry_and_replacement(self):
        self.mobile = self.share()
        data = self.enable()
        with patch("fs_team_control.time.monotonic", return_value=self.host.control.approval[1] + .1):
            self.http(self.mobile, data, 400)
            self.assertNotIn("mobileApproval", self.http(self.mobile))
        data = self.enable()
        replacement = self.share()
        self.http(self.mobile, data, 403)
        self.http(replacement, data, 400)
        self.mobile = replacement
        data = self.enable()
        self.http(self.owner, dict(op="shareAdd", grantID="second"))
        self.http(self.mobile, data, 400)
        self.assertNotIn("mobileApprovalSession", self.http(self.owner))
        self.assertNotIn("approve", self.team.t()["done"])

    def test_stale_and_concurrent(self):
        self.mobile = self.share()
        data = self.enable()
        self.team.send("ask", roles=["pm"], text="clarify")
        self.http(self.mobile, data, 400)
        self.assertNotIn("mobileApproval", self.http(self.mobile))
        data = self.enable()

        def approve(n):
            try:
                self.host.control.approve_mobile(dict(data, request=str(n)), "Bearer " + self.mobile)
                return 1
            except ValueError:
                return 0

        with ThreadPoolExecutor(max_workers=3) as pool:
            self.assertEqual(sum(pool.map(approve, range(3))), 1)
        self.http(self.mobile, data, 400)
        self.assertIn("approve", self.team.t()["done"])
        logs = self.team.store.db.execute("SELECT text FROM events WHERE text LIKE '移动端一次性批准%'")
        self.assertEqual(len(logs.fetchall()), 1)

    def test_http_success_and_default_denial(self):
        self.mobile = self.share()
        self.http(self.mobile, dict(op="mobileApprove"), 400)
        data = self.enable()
        self.assertEqual(self.http(self.mobile, data)["id"], self.team.id)
        self.assertNotIn("mobileApproval", self.http(self.mobile))
        self.http(self.mobile, data, 400)
        self.assertNotIn("release", self.team.t()["done"])
