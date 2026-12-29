"""A real temporary Git project, offline GitHub responses. No external dispatch."""
import base64
import io
import unittest
import zipfile
from unittest.mock import patch

import test_team as fixture
from fs_team_release import Releases, github


class Release(unittest.TestCase):
    def setUp(self):
        self.team = f = fixture.Team()
        f.setUp()
        self.addCleanup(f.doCleanups)
        self.root = f.root
        folder = self.root / ".github/workflows"
        folder.mkdir(parents=True)
        (folder / "ship.yml").write_text("on: workflow_dispatch")
        fixture.git(self.root, "add", ".")
        fixture.git(self.root, "commit", "-m", "workflow")
        fixture.git(self.root, "remote", "add", "origin", "https://github.com/example/fixture.git")
        f.id = f.create()
        f.build()
        for role in ("qa", "review"):
            f.send("pass", step=role, reviewer=role, text="checked")
        f.send("decision", text="Review before distribution")
        self.executor = Releases(f.store)
        self.posts = 0
        self.outcome = "success"
        self.remote = "wrong"

    def call(self, op, **args):
        t = self.team.t()
        return self.executor.command(dict(op=op, id=t["id"], rev=t["rev"], seq=t["seq"], **args))

    def tag(self):
        for stage in ("core", "ui"):
            for name, text in self.team.t()["done"][stage]["files"].items():
                (self.root / name).write_text(text)
        fixture.git(self.root, "add", ".")
        fixture.git(self.root, "commit", "-m", "candidate")
        fixture.git(self.root, "tag", "v1")
        self.sha = fixture.git(self.root, "rev-parse", "HEAD").stdout.decode().strip()

    def api(self, path, dispatch=None):
        if dispatch:
            self.assertEqual(dispatch, "v1")
            self.posts += 1
            if self.outcome == "rejected":
                raise github._Problem("HTTP 422", "rejected")
            if self.outcome == "lost":
                raise github._Problem("timeout")
            return dict(workflow_run_id=16)
        if "/commits/" in path:
            return dict(sha=self.remote)
        if "/workflows/" in path:
            return dict(id=7, state="active", path=".github/workflows/ship.yml")
        if "/runs/" in path:
            return dict(id=16, head_sha=self.sha, head_branch="v1", workflow_id=7, event="workflow_dispatch",
                        status="completed", conclusion=self.outcome)
        self.assertIn("/releases/tags/v1", path)
        return dict(id=6, tag_name="v1", draft=False, published_at="2026-01-01T00:00:00Z")

    def start(self):
        token = self.call("releasePlan", version="v1")["token"]
        return self.call("releaseStart", token=token, confirm=True)

    def test_dispatch_recheck_retry_and_receipt(self):
        self.tag()
        with patch.object(github, "_api", self.api):
            with self.assertRaises(ValueError):
                self.start()
            self.remote = self.sha
            plan = self.call("releasePlan", version="v1")
            self.remote = "drift"
            with self.assertRaises(ValueError):
                self.call("releaseStart", token=plan["token"], confirm=True)
            self.assertEqual(self.posts, 0)
            self.remote = self.sha
            self.assertEqual(self.start()["state"], "waiting")
            with self.assertRaises(ValueError):
                self.start()
            self.outcome = "failure"
            self.assertEqual(self.call("releaseStatus")["state"], "failed")
            self.outcome = "lost"
            self.assertEqual(self.start()["state"], "unknown")
            self.executor = Releases(self.team.store)
            with self.assertRaises(ValueError):
                self.start()
            with self.assertRaises(ValueError):
                self.call("releaseStatus", run=99)
            self.outcome = "success"
            self.assertEqual(self.call("releaseStatus", run=16)["state"], "published")
            self.assertEqual(self.posts, 2)
            with self.assertRaises(ValueError):
                self.start()

    def test_rejection_requires_fresh_confirmation(self):
        self.tag()
        self.remote = self.sha
        with patch.object(github, "_api", self.api):
            self.outcome = "rejected"
            receipt = self.start()
            self.assertEqual(receipt["state"], "failed")
            self.assertIn("422", receipt["reason"])
            self.outcome = "success"
            self.assertEqual(self.start()["state"], "waiting")
            self.assertEqual(self.posts, 2)

    def test_cli_dispatch_rejected(self):
        with patch.object(github.shutil, "which", return_value="/mock/gh"), patch.object(github.subprocess, "run") as run:
            run.return_value.stdout = b"HTTP/2 422 Unprocessable Entity\r\n\r\n{}"
            with self.assertRaises(github._Problem) as error:
                github._api("repos/example/fixture/actions/workflows/7/dispatches", dispatch="v1")
            self.assertEqual(error.exception.status, "rejected")
            self.assertIn("POST", run.call_args.args[0])
            self.assertIn("ref=v1", run.call_args.args[0])

    def test_unreviewed_commit_blocked(self):
        fixture.git(self.root, "tag", "v1")
        with self.assertRaisesRegex(ValueError, "不一致"):
            self.start()

    def test_local_reproducible_bundle(self):
        with self.team.store.tx():
            t = self.team.t()
            t["done"]["release"]["handoff"]["template"]["kind"] = "local"
            self.team.store.log(t, "local")
        self.assertEqual(self.start()["state"], "packed")
        raw = base64.b64decode(self.call("releaseBundle")["zip"])
        with zipfile.ZipFile(io.BytesIO(raw)) as z:
            self.assertEqual(z.read("files/a.py"), b"new data")
            self.assertIn("candidate.patch", z.namelist())
        self.assertEqual((self.root / "a.py").read_text(), "old")
