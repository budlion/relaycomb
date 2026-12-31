"""7.0 split development on two isolated checkouts at the same commit."""
import io
import hashlib
import json
import os
import shutil
import unittest
import uuid
import zipfile

import test_team as fixture
import fs_team
from fs_team_parallel import bundle


class SplitDelivery(unittest.TestCase):
    def setUp(self):
        self.local = fixture.Team()
        self.local.setUp()
        self.addCleanup(self.local.doCleanups)
        (self.local.root / "test_both.py").write_text("""import pathlib, unittest
class TestMerge(unittest.TestCase):
    def test_both(self):
        names = [f.name for f in pathlib.Path('src').glob('*.py')]
        self.assertEqual(len(names), 2)
        self.assertTrue(any('SearchCore' in p for p in names))
        self.assertTrue(any('SearchView' in p for p in names))
""")
        fixture.git(self.local.root, "add", "test_both.py")
        fixture.git(self.local.root, "commit", "-m", "accept both lanes only")
        self.remote = fixture.Team()
        self.remote.root = self.local.root.parent / "peer"
        # Git may remove this transient lock between scandir and copy.
        objects = self.local.root / ".git" / "objects"
        shutil.copytree(self.local.root, self.remote.root,
                        ignore=lambda path, _: {"maintenance.lock"} if os.fspath(path) == str(objects) else set())
        self.remote.store = fs_team.Store(self.remote.root, self.remote.root.parent / "peer-db")
        self.addCleanup(self.remote.store.db.close)
        self.key = str(uuid.uuid4())
        self.request = "delegate:" + self.key
        self.partner = self.remote.store.dispatch_project()
        self.base = fs_team.head(self.local.root)
        for team, lane in ((self.local, "core"), (self.remote, "ui")):
            host = fs_team.Host(team.store)
            self.addCleanup(host.close)
            team.host = host
            host.transport = object()
            host.preview = "project"
            self.address = dict(key=self.key, project=self.partner)
            payload = dict(self.address, goal="搜索", base=self.base)
            if lane == "ui":
                host.command(dict(op="shareStart", allowRun=True))
                team.id = host.command(dict(payload, op="delegate", split="ui"), remote=True)["id"]
            else:
                team.id = host.command(dict(payload, op="coreStart"))["id"]
            spec = dict(op="create", request=self.request, goal="搜索", base=self.base,
                        auto=True, ownedLane=lane, partner=self.partner)
            self.assertEqual(team.store.change(spec, True, delegated=True), team.id)
            self.drain(team, ["pm", "design"])
            team.send("approve")
        # Different local task counters must not change the assigned file paths.
        self.assertNotEqual(self.local.id, self.remote.id)
        self.assertEqual(self.local.t()["paths"], self.remote.t()["paths"])
        self.drain(self.local, ["tech", "core", "handoff"])
        self.drain(self.remote, ["tech", "handoff", "ui"])
        self.assertNotIn("ui", self.local.t()["done"])
        self.assertNotIn("core", self.remote.t()["done"])
        self.report = self.remote.store.dispatch_delivery(self.request)

    def drain(self, team, expected):
        stages = []
        while (run := team.store.reserve()) is not None:
            self.assertEqual(run["task"], team.id)
            stages.append(run["stage"])
            self.assertIn(run["stage"], expected)
            team.store.started(run["id"], 1234)
            if run["stage"] in ("core", "ui"):
                files = {path: "# " + run["id"] + "\n" for path in json.loads(run["input"])["files"]}
                result = team.store.finish(run["id"], json.dumps(dict(summary="updated", files=files)))
            else:
                result = team.finish(run)
            self.assertEqual(result, "returned")
        self.assertCountEqual(stages, expected)

    def combine(self, partner=None, **changes):
        with self.local.store.tx():
            return self.local.store.combine(dict(request=self.request, partner=partner or self.partner,
                                                 report=dict(self.report, **changes)))

    def check(self, status="passed", **changes):
        t = self.local.t()
        evidence = dict(task=t["id"], rev=t["rev"], candidate=t["candidate"],
                        base=t["base"], status=status, exitCode=int(status != "passed"),
                        sourceSha256="a" * 64)
        with self.local.store.db as db:
            db.execute("INSERT INTO local_checks VALUES(?,?)",
                       (uuid.uuid4().hex, json.dumps(dict(evidence, **changes))))

    def test_host_command_replay_and_revoke(self):
        read = dict(self.address, op="delegateDelivery")
        report = self.remote.host.command(read, remote=True)
        payload = dict(self.address, op="coreCombine", report=report)
        with self.assertRaises(ValueError):
            self.local.host.command(payload, remote=True)
        with self.assertRaises(ValueError):
            self.local.host.command(dict(payload, report=dict(report, stamp="wrong")))
        first = self.local.host.command(payload)
        self.assertEqual(first["candidate"], self.local.t()["candidate"])
        self.assertEqual(self.local.host.command(payload), first)
        self.remote.host.command(dict(op="shareStop"))
        with self.assertRaises(ValueError):
            self.remote.host.command(read, remote=True)

    def test_foreign_stale_and_malformed_delivery(self):
        for changes in (dict(requestDigest="wrong"), dict(base="old"), dict(rev=2), dict(goalDigest="another"),
                        dict(partner="foreign"), dict(patch="tampered"),
                        dict(files={"../other": "outside scope"}), dict(files={})):
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                self.combine(**changes)
        self.assertFalse(self.local.t()["candidate"])
        self.assertNotIn("ui", self.local.t()["done"])
        fixture.git(self.local.root, "commit", "--allow-empty", "-m", "drift")
        with self.assertRaises(ValueError):
            self.combine()

    def test_merge_replay_and_review(self):
        t = self.combine()
        self.assertEqual(self.combine()["candidate"], t["candidate"])
        self.assertEqual(self.local.t()["round"], 1)
        patch = t["done"]["integrate"]["patch"]
        for lane in ("core", "ui"):
            for path in t["paths"][lane]:
                self.assertIn(path, patch)
        fixture.git(self.local.root, "apply", "--check", "-", input=patch.encode())
        for team in (self.local, self.remote):
            self.assertFalse(fixture.git(team.root, "status", "--porcelain").stdout)
        with self.assertRaises(ValueError):
            self.local.send("pass", step="qa", reviewer="A", text="未验证")
        self.check(candidate="old")
        with self.assertRaises(ValueError):
            self.local.send("pass", step="qa", reviewer="A", text="旧候选")
        self.check()
        self.local.send("pass", step="qa", reviewer="A", text="通过")
        self.local.send("pass", step="review", reviewer="B", text="通过")
        self.check(status="failed")
        with self.assertRaises(ValueError):
            self.local.send("decision", text="禁止交付")
        self.check()
        self.local.send("decision", text="待发布")
        self.assertEqual(self.local.t()["done"]["release"]["text"], "待发布")

    def test_ui_rework_invalidates_old_candidate_only(self):
        first = self.combine()
        self.local.send("reject", step="qa", reviewer="A", text="调整",
                        lane="ui", instruction="提高对比度")
        self.assertFalse(self.local.t()["candidate"])
        with self.assertRaises(ValueError):
            self.combine()
        self.drain(self.local, ["ui"])
        self.local.send("integrate")
        t = self.local.t()
        self.assertNotEqual(first["candidate"], t["candidate"])
        self.assertEqual(first["done"]["core"], t["done"]["core"])
        self.assertNotEqual(first["done"]["ui"]["files"], t["done"]["ui"]["files"])
        self.check()
        with self.assertRaises(ValueError):
            self.local.send("pass", step="qa", reviewer="A", text="旧候选", candidate=first["candidate"])

    @unittest.skipUnless(os.getenv("RELAY_VERIFY_MAC"), "real macOS sandbox")
    def test_verify_merged_candidate(self):
        t = self.combine()
        checks = self.local.host.checks
        for parallel in (False, True):
            with self.subTest(parallel=parallel):
                spec = checks.command(dict(op="planCheck", goal="验证两份交付", parallel=parallel,
                                           id=t["id"], rev=t["rev"], candidate=t["candidate"]))
                checks.command(dict(op="startCheck", token=spec["token"]))
                checks.worker.join(30)
                self.assertFalse(checks.worker.is_alive())
                record = checks.latest()
                self.assertEqual(self.local.store.check_evidence(t)["status"], "passed", record)
                self.assertFalse(fixture.git(self.local.root, "status", "--porcelain").stdout)
                with zipfile.ZipFile(io.BytesIO(bundle(self.local.root, record))) as archive:
                    digest = hashlib.sha256()
                    for name in sorted(n for n in archive.namelist() if n.startswith("project/")):
                        digest.update(name[8:].encode() + b"\0" + hashlib.sha256(archive.read(name)).digest())
                    self.assertEqual(digest.hexdigest(), record["sourceSha256"])
                    for lane in ("core", "ui"):
                        for name, text in t["done"][lane]["files"].items():
                            self.assertEqual(archive.read("project/" + name), text.encode())
