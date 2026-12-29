"""No model credentials required. Workers are replaceable file-editing fixtures."""
import io
import json
import os
from pathlib import Path
import sys
import tempfile
import threading
import unittest
from unittest.mock import patch
import zipfile

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"src"))
import fs_team_parallel as p
from fs_team_verify import isolated
from fs_team_redaction import redact
from fs_team import Store, Host


class TeamParallel(unittest.TestCase):
    def setUp(self):
        folder=tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root=Path(folder.name).resolve()
        for x in ("a","b","c"):
            (self.root/(x+".js")).write_text("module.exports = 0;\n")
        (self.root/"accept.test.js").write_text("""const test = require('node:test');
const assert = require('node:assert/strict');
test('integration', () => assert.equal(require('./a')+require('./b')+require('./c'), 3));
""")
        (self.root/"secret.js").write_text("not shared")
        p.bootstrap(self.root)
        self.spec=p.plan(self.root,"a.js b.js c.js")
        self.spec["goal"]="integrate"
        self.stop=threading.Event()
        self.state={}
        self.calls=[]

    def edit(self,tool,folder,goal,paths,stop):
        self.calls.append((tool,folder))
        self.assertFalse((folder/"secret.js").exists())
        (folder/paths[0]).write_text("module.exports = 1;\n")

    def execute(self):
        p.develop(self.root,self.spec,self.stop,self.state.update)

    @patch.object(p,"RETRY_DELAY",0)
    @patch.object(p,"verify_project")
    def test_transient_failure_retries_on_clean_tree(self,verify):
        failed=[]
        def edit(tool,folder,goal,paths,stop):
            path=folder/paths[0]
            if tool=="claude":
                if not failed:
                    failed.append(folder)
                    path.write_text("partial")
                    from fs_team_worker import LaunchBusy
                    raise LaunchBusy("系统繁忙，工具尚未启动。")
                self.assertNotEqual(folder,failed[0])
                self.assertNotIn("partial",path.read_text())
            self.edit(tool,folder,goal,paths,stop)
        with patch.object(p,"agent",side_effect=edit):
            self.execute()
        self.assertEqual(len(failed),1)
        self.assertEqual(len(self.calls),3)
        verify.assert_called_once()

    @patch.object(p,"verify_project")
    def test_isolation_and_export(self,verify):
        barrier=threading.Barrier(3,timeout=8)
        def edit(*args):
            barrier.wait()
            self.edit(*args)
        (self.root/"a.js").write_text("unsaved local changes")
        with patch.object(p,"agent",side_effect=edit):
            self.execute()
        verify.assert_called_once()
        self.assertEqual(len(set(path for _,path in self.calls)),3)
        self.assertEqual((self.root/"a.js").read_text(),"unsaved local changes")
        record=dict(self.spec,**self.state,status="passed",native=True)
        # A Git-managed TMPDIR used to make git apply skip every file without error.
        with patch.object(tempfile, "tempdir", str(self.root)):
            data = p.bundle(self.root,record)
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            self.assertEqual(json.loads(archive.read("verification.json"))["sourceSha256"],
                             record["sourceSha256"])
            for name in ("a.js", "b.js", "c.js"):
                self.assertEqual(archive.read("project/" + name),b"module.exports = 1;\n")
            self.assertNotIn("project/secret.js",archive.namelist())
        with self.assertRaisesRegex(ValueError,"导出源码"):
            p.bundle(self.root, dict(record, paths=["a.js", "b.js", "c.js"]))

    def test_reject_source_changed_during_verification(self):
        def mutate(check, *args):
            (check / "a.js").write_text("module.exports = 2;\n")
        with patch.object(p, "agent", side_effect=self.edit), patch.object(p, "verify_project", mutate):
            with self.assertRaisesRegex(ValueError, "测试期间"):
                self.execute()
        self.assertNotIn("sourceSha256", self.state)

    @patch.object(p,"verify_project")
    def test_retry_one(self,verify):
        attempts=[]
        def edit(tool,*args):
            if tool=="agy":
                attempts.append(tool)
                raise ValueError("网络连接失败")
            self.edit(tool,*args)
        with patch.object(p,"agent",side_effect=edit), self.assertRaisesRegex(ValueError,"分工"):
            self.execute()
        self.assertEqual(attempts,["agy"])
        self.assertEqual(set(self.state["parts"]),{"claude","codex"})
        verify.assert_not_called()
        self.calls.clear()
        self.spec["parts"]=self.state["parts"]
        with patch.object(p,"agent",side_effect=self.edit):
            self.execute()
        self.assertEqual([x[0] for x in self.calls],["agy"])
        verify.assert_called_once()

    def test_conflict_and_scope(self):
        self.spec["owners"]["agy"]=["a.js"]
        with self.assertRaisesRegex(ValueError,"冲突"):
            self.execute()
        self.spec["owners"]["agy"]=["c.js"]
        def wrong(tool,folder,*args):
            (folder/"accept.test.js").write_text("skip")
        with patch.object(p,"agent",side_effect=wrong), self.assertRaisesRegex(ValueError,"分工"):
            self.execute()
        self.assertEqual(self.state["parts"],{})

    def test_disallow_stale(self):
        self.spec["base"]="stale"
        with self.assertRaisesRegex(ValueError,"变化"):
            self.execute()

    def test_redact(self):
        out=redact("password=hunter2\nAuthorization: Bearer testvalue\n/Users/someone/x\nghp_sample")
        for secret in ("hunter2","testvalue","someone","ghp_sample"):
            self.assertNotIn(secret,out)

    def test_owner_and_persistence(self):
        with tempfile.TemporaryDirectory() as folder:
            store=Store(self.root,Path(folder))
            host=Host(store,object())
            try:
                query=dict(op="planCheck",goal="a.js b.js c.js",parallel=True)
                with self.assertRaises(ValueError):
                    host.command(query,remote=True)
                plan=host.command(query)
                with patch.object(p,"agent",side_effect=self.edit),patch.object(p,"verify_project"):
                    host.command(dict(op="startCheck",token=plan["token"]))
                    host.checks.worker.join(15)
                    self.assertEqual(host.checks.latest()["status"],"passed")
            finally:
                host.close()
                store.db.close()

    @unittest.skipUnless(os.getenv("RELAY_VERIFY_MAC"),"macOS process sandbox")
    def test_real_node(self):
        with patch.object(p,"agent",side_effect=self.edit):
            self.execute()
        self.assertIn("# pass 1",self.state["log"])
        self.assertEqual(self.state["exitCode"],0)

    def test_reject_assigning_tests_and_collisions(self):
        with tempfile.TemporaryDirectory() as folder:
            store=Store(self.root,Path(folder))
            host=Host(store,object())
            try:
                for bad in ("accept.test.js", "secret.js", "b.js", "../a.js"):
                    plan=host.command(dict(op="planCheck",goal="a.js b.js c.js",parallel=True))
                    owners=dict(plan["owners"],claude=[bad])
                    with self.assertRaisesRegex(ValueError,"冲突"):
                        host.command(dict(op="startCheck",token=plan["token"],owners=owners))
            finally:
                host.close()
                store.db.close()

    @unittest.skipUnless(os.getenv("RELAY_VERIFY_MAC") and p.shutil.which("go"), "macOS Go toolchain")
    def test_go(self):
        (self.root/"go.mod").write_text("module example.test/verify\n\ngo 1.21\n")
        (self.root/"sum.go").write_text("package sum\nfunc Sum(a,b int) int {return a+b}\n")
        (self.root/"sum_test.go").write_text('package sum\nimport "testing"\nfunc TestSum(t *testing.T) {if Sum(2,3)!=5 {t.Fail()}}\n')
        p.verify_project(self.root,p.checks(["go.mod"]),self.stop,self.state.update)
        self.assertEqual(self.state["exitCode"],0)

    @patch("fs_team_verify.sys.platform", "darwin")
    @patch("fs_team_verify.subprocess.check_output")
    def test_selected_toolchain_boundary(self, output):
        from fs_team_verify import selected_xcode
        for name in ("Xcode.app", "Xcode-27.2.app", "Xcode Beta.app"):
            output.return_value = "/Applications/" + name + "/Contents/Developer\n"
            self.assertEqual(selected_xcode(), Path("/Applications") / name)
        for path in ("/", "/Applications", "/tmp/Xcode.app/Contents/Developer",
                     "/Applications/Xcode.app/Contents", "/Library/Developer/CommandLineTools"):
            output.return_value = path
            self.assertIsNone(selected_xcode())
        output.side_effect = OSError()
        self.assertIsNone(selected_xcode())

    @unittest.skipUnless(os.getenv("RELAY_VERIFY_MAC") and p.shutil.which("cargo"), "macOS Cargo")
    def test_cargo(self):
        (self.root/"Cargo.toml").write_text('[package]\nname="fixture"\nversion="0.1.0"\nedition="2021"\n')
        (self.root/"Cargo.lock").write_text('version = 3\n[[package]]\nname = "fixture"\nversion = "0.1.0"\n')
        (self.root/"src").mkdir()
        (self.root/"src/lib.rs").write_text('#[test] fn sum(){assert_eq!(1+1,2);}')
        p.verify_project(self.root,p.checks(["Cargo.toml"]),self.stop,self.state.update)
        self.assertEqual(self.state["exitCode"],0)

    @unittest.skipUnless(os.getenv("RELAY_VERIFY_MAC") and p.shutil.which("swift"), "macOS SwiftPM")
    def test_swiftpm_isolated_xctest(self):
        (self.root/"Package.swift").write_text("""// swift-tools-version: 5.9
import PackageDescription
let package = Package(name: "Fixture", platforms: [.macOS(.v14)], targets: [
    .target(name: "Fixture"), .testTarget(name: "FixtureTests", dependencies: ["Fixture"])
])
""")
        sources = self.root/"Sources/Fixture"
        tests = self.root/"Tests/FixtureTests"
        sources.mkdir(parents=True)
        tests.mkdir(parents=True)
        (sources/"Sum.swift").write_text("public func sum(_ a:Int,_ b:Int)->Int { a+b }")
        probe = self.root.parent / "outside"
        probe.write_text("private")
        (tests/"SumTests.swift").write_text("""import XCTest
import Fixture
final class SumTests: XCTestCase {
    func testSum() {
        XCTAssertEqual(Fixture.sum(1,1), 2)
        let external = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("outside")
        XCTAssertThrowsError(try Data(contentsOf: external))
        XCTAssertThrowsError(try Data().write(to: external))
    }
}
""")
        p.verify_project(self.root,p.checks(["Package.swift"]),self.stop,self.state.update)
        self.assertEqual(self.state["exitCode"],0)
        self.assertEqual(probe.read_text(), "private")
