"""A real temporary Git project, offline GitHub responses. No external dispatch."""
import base64
import io
import unittest
import time
from datetime import datetime, timezone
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
        self.published = datetime.now(timezone.utc).isoformat()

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
        if "/git/ref/heads/" in path:
            if self.outcome == "collision":
                return dict(ref="refs/heads/v1")
            raise github._Problem("missing", "missing")
        if "/git/ref/tags/" in path:
            return dict(ref="refs/tags/v1", object=dict(type="commit", sha=self.remote))
        if "/workflows/" in path:
            return dict(id=7, state="active", path=".github/workflows/ship.yml")
        if "/jobs?" in path:
            steps = []
            for name in ("build", "test", "publish"):
                step = dict(name=name.title(), conclusion="success")
                steps.append(step)
                if name == self.outcome:
                    step.update(status="in_progress", conclusion=None)
                    break
                if name == "test" and self.outcome == "skipped":
                    step.update(conclusion="skipped")
            return dict(jobs=[dict(name="CI", steps=steps)])
        if "/runs/" in path:
            if self.outcome == "offline":
                raise github._Problem("offline")
            self.visible = self.outcome == "success"
            return dict(id=16, head_sha=self.sha, head_branch="v1", workflow_id=7, event="workflow_dispatch",
                        created_at=datetime.now(timezone.utc).isoformat(),
                        status="in_progress" if self.outcome in ("build", "test") else "completed",
                        conclusion="failure" if self.outcome == "failure" else "success")
        self.assertIn("/releases/tags/v1", path)
        if self.outcome != "already" and not getattr(self, "visible", False):
            raise github._Problem("missing", "missing")
        return dict(id=6, tag_name="v1", draft=False, published_at=self.published)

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

    def test_automatic_recovery_without_redispatch(self):
        self.tag()
        self.remote = self.sha
        with patch.object(github, "_api", self.api):
            self.start()
            self.assertEqual(self.team.store.summary()["running"], 1)
            self.executor = Releases(self.team.store)
            self.executor.interval = .02
            self.outcome = "offline"
            self.executor.watch()
            try:
                def wait_for(key, expected):
                    for _ in range(250):
                        with self.team.store.lock:
                            receipt = self.team.t()["done"]["release"]["receipt"]
                        if receipt.get(key) == expected:
                            return
                        time.sleep(.02)
                    self.fail(str(receipt))
                wait_for("delayed", True)
                self.outcome = "build"
                wait_for("stages", dict(build="in_progress"))
                self.outcome = "test"
                wait_for("stages", dict(build="success", test="in_progress"))
                self.outcome = "publishing"
                wait_for("state", "checking")
                self.outcome = "success"
                wait_for("state", "published")
                self.assertEqual(self.team.store.summary()["running"], 0)
                self.assertEqual(self.posts, 1)
            finally:
                self.executor.close()

    def test_missing_tests_never_mark_published(self):
        self.tag()
        self.remote = self.sha
        with patch.object(github, "_api", self.api):
            self.start()
            before = self.team.store.summary()["waiting"]
            self.outcome = "skipped"
            self.assertEqual(self.call("releaseStatus")["state"], "unverified")
            self.assertEqual(self.team.store.summary()["waiting"], before + 1)
            with self.assertRaises(ValueError):
                self.start()

    def test_ambiguous_ref_and_existing_release_block_dispatch(self):
        self.tag()
        self.remote = self.sha
        with patch.object(github, "_api", self.api):
            for outcome in ("collision", "already"):
                self.outcome = outcome
                with self.assertRaisesRegex(ValueError, "分支|已有发布"):
                    self.start()
            self.assertEqual(self.posts, 0)

    def test_stale_receipt_rejected(self):
        self.tag()
        self.remote = self.sha
        with patch.object(github, "_api", self.api):
            self.start()
            self.published = "2000-01-01T00:00:00Z"
            with self.assertRaisesRegex(ValueError, "早于"):
                self.call("releaseStatus")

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
