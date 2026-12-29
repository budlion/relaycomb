"""Offline plugin lifecycle using synthetic repositories and independent SQLite connections."""

import json
from pathlib import Path
import sys
import tempfile
import unittest
import uuid

sys.path.insert(0, str(Path(__file__).resolve().parent))
from test_team_agents import git
import fs_team_plugins as plugins
import fs_team_profiles as profiles
from fs_team_store import Store


def fixture(**changes):
    design = dict(name="视觉评审", instructions="检查不同尺寸下的排版", kind="role", target="", skill="apple")
    data = dict(schemaVersion=1, id="new-flow", version="1.0.0", scope="auto",
                name="视觉复核流程", nodes={"design": design})
    return dict(data, **changes)


class WorkflowPlugins(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.base = Path(temp.name)
        self.store = self.open_project("one")

    def open_project(self, name):
        root = self.base / name
        if not root.exists():
            root.mkdir()
            git(root, "init", "-q", "--template=")
            git(root, "commit", "--allow-empty", "-qm", "Initial")
        store = Store(root, self.base / (name + "-db"))
        self.addCleanup(store.db.close)
        return store

    def command(self, op, **kwargs):
        return plugins.command(self.store, dict(op="plugin" + op, **kwargs))

    def create(self, key, digest=None):
        payload = dict(op="create", request=uuid.uuid4().hex, flow=1, goal="优化字体",
                       developmentTemplate=key, templateDigest=digest)
        return self.store.get(self.store.change(payload, False))

    def test_example_and_host_boundary(self):
        from fs_team import Host
        host = Host(self.store)
        folder = Path(__file__).resolve().parents[1] / "docs/WorkflowPlugins"
        sample = json.loads((folder / "example.json").read_text(encoding="utf-8"))
        schema = json.loads((folder / "schema.json").read_text(encoding="utf-8"))
        self.assertEqual(schema["properties"]["schemaVersion"]["const"], sample["schemaVersion"])
        preview = host.command(dict(op="pluginPreview", manifest=sample))
        self.assertEqual(sample, preview["manifest"])
        for op in ("pluginPreview", "pluginInstall", "pluginRemove", "pluginExport"):
            with self.assertRaises(ValueError):
                host.command(dict(op=op, confirmed=True, previous=None, **preview), remote=True)
        with self.assertRaisesRegex(ValueError, "项目主机"):
            host.command(dict(op="create", goal="test", developmentTemplate="godot"), remote=True)

    def test_snapshot_survives_upgrade_removal_and_restart(self):
        settings = profiles.config(self.store.db)
        preview = self.command("Preview", manifest=fixture(review="parallel"))
        self.assertEqual(len(plugins.catalog(self.store.db)), 1)
        self.command("Install", previous=None, confirmed=True, **preview)
        task = self.create("new-flow", preview["digest"])
        self.assertEqual(task["mode"], "parallel")
        self.assertEqual(task["workflowName"], "视觉复核流程")
        self.assertEqual(task["workflowVersion"], "1.0.0")
        self.assertEqual(task["templates"]["design"], fixture()["nodes"]["design"])
        self.assertEqual(task["templates"]["release"], settings["templates"]["release"])
        self.assertEqual(settings, profiles.config(self.store.db))
        self.assertEqual(self.store.policy()["mode"], "serial")
        self.store.db.close()
        self.store = self.open_project("one")
        self.assertEqual(self.command("Export", pluginId="new-flow")["manifest"], preview["manifest"])
        other = self.open_project("two")
        self.assertEqual([x["id"] for x in plugins.catalog(other.db)], ["godot"])
        self.assertEqual(other.view()["tasks"], [])
        new = self.command("Preview", manifest=fixture(version="1.0.12", name="新模板"))
        self.command("Install", previous=preview["digest"], confirmed=True, **new)
        self.assertEqual("serial", self.create("new-flow")["mode"])
        with self.assertRaises(ValueError):
            self.create("new-flow", preview["digest"])
        self.command("Remove", pluginId="new-flow", previous=new["digest"], confirmed=True)
        with self.assertRaises(ValueError):
            self.create("new-flow")
        self.assertEqual(task, self.store.get(task["id"]))

    def test_builtin_removal_persists_and_reinstall_preserves_old_requests(self):
        builtin, = plugins.catalog(self.store.db)
        task = self.create("godot")
        self.command("Remove", pluginId="godot", previous=builtin["digest"], confirmed=True)
        self.store.db.close()
        self.store = self.open_project("one")
        self.assertFalse(plugins.catalog(self.store.db)[0]["installed"])
        with self.assertRaises(ValueError):
            self.create("godot")
        preview = self.command("Preview", pluginId="godot")
        self.command("Install", pluginId="godot", digest=preview["digest"], confirmed=True, previous=None)
        self.assertEqual(plugins.catalog(self.store.db), [builtin])
        self.assertEqual(self.create("godot")["templates"], task["templates"])

    def test_queued_input_inherits_snapshot_and_platform_defaults(self):
        pm = fixture()["nodes"]["design"]
        preview = self.command("Preview", manifest=fixture(nodes={"pm": pm}))
        self.command("Install", previous=None, confirmed=True, **preview)
        key = self.store.change(dict(op="create", request=uuid.uuid4().hex, flow=1,
                                     goal="iOS 字体调整", developmentTemplate="new-flow", auto=True), True)
        self.command("Remove", pluginId="new-flow", previous=preview["digest"], confirmed=True)
        self.assertEqual("ios", self.store.get(key)["templates"]["ui"]["skill"])
        context = json.loads(self.store.reserve()["input"])
        self.assertEqual(context["node_template"]["pm"], pm["instructions"])
        self.assertIn("Apple 设计师", context["role_skill"])

    def test_imported_godot_scope(self):
        preview = self.command("Preview", manifest=fixture(scope="godot"))
        self.command("Install", previous=None, confirmed=True, **preview)
        task = self.create("new-flow")
        for paths in task["paths"].values():
            self.assertTrue(paths[0].endswith(".gd"))

    def test_confirm_digest_and_compare_and_swap(self):
        preview = self.command("Preview", manifest=fixture())
        self.assertEqual("project", preview["manifest"]["review"])
        payload = dict(op="pluginInstall", confirmed=True, previous=None, **preview)
        for override in (dict(confirmed=1), dict(manifest=fixture(name="改动")), dict(previous="bad")):
            with self.assertRaises(ValueError):
                plugins.command(self.store, dict(payload, **override))
        second = self.open_project("one")
        plugins.command(self.store, payload)
        with self.assertRaises(ValueError):
            plugins.command(second, payload)
        with self.assertRaises(ValueError):
            self.command("Install", previous=preview["digest"], confirmed=True, **preview)
        new = self.command("Preview", manifest=fixture(version="2.0.0"))
        self.command("Install", previous=preview["digest"], confirmed=True, **new)
        with self.assertRaises(ValueError):
            plugins.command(second, dict(op="pluginRemove", pluginId="new-flow",
                                         confirmed=True, previous=preview["digest"]))
        self.assertEqual(self.command("Export", pluginId="new-flow")["manifest"], new["manifest"])

    def test_protocol_rejects_invalid_or_executable_fields(self):
        node = fixture()["nodes"]["design"]
        huge = {k: dict(profiles.template(k), instructions="文"*1200) for k in profiles.GUIDES}
        for override in (dict(schemaVersion=True), dict(schemaVersion=2), dict(id="default"), dict(id="godot"),
                         dict(id="../path"), dict(id="test--1"), dict(version="01.2.3"), dict(version=1),
                         dict(name=" "), dict(scope="script"), dict(review="skip"), dict(nodes={}),
                         dict(nodes={"new": node}), dict(nodes=huge), dict(auto=True), dict(command="run")):
            with self.assertRaises(ValueError):
                self.command("Preview", manifest=fixture(**override))
        for override in (dict(target="build.yml"), dict(kind="git"), dict(name="a\nb"),
                         dict(instructions="x"*1201), dict(skill="unknown"), dict(script="go")):
            with self.assertRaises(ValueError):
                self.command("Preview", manifest=fixture(nodes={"design": dict(node, **override)}))
        self.assertEqual(len(plugins.catalog(self.store.db)), 1)
