"""Integration coverage for local project defaults and the declarative plugin shelf."""

import unittest
import uuid

import test_team_plugins as fixtures
import fs_team_plugins as plugins


class ModeConfig(unittest.TestCase):
    setUp = fixtures.WorkflowPlugins.setUp
    open_project = fixtures.WorkflowPlugins.open_project
    create = fixtures.WorkflowPlugins.create
    command = fixtures.WorkflowPlugins.command

    def select(self, key, review="parallel"):
        db = self.store.db
        digest = plugins._digest(plugins.resolve(db, key, None)) if key != "default" else None
        return self.command("Default", pluginId=key, previous=plugins.default_mode(db),
                            review=review, confirmed=True, digest=digest)

    def install(self, version, old=None):
        m = fixtures.fixture(version=version)
        digest = self.command("Preview", manifest=m)["digest"]
        self.command("Install", manifest=m, confirmed=True, previous=old, digest=digest)
        return digest

    def test_persistence_isolation_and_snapshot(self):
        setting = self.select("mode:board-game")
        task = self.create("default")
        self.assertEqual((task["workflowName"], task["mode"]), ("桌游开发","parallel"))
        self.assertEqual(plugins.default_mode(self.open_project("one").db), setting)
        self.assertEqual(plugins.default_mode(self.open_project("two").db)["id"], "default")
        self.select("mode:game-3d","serial")
        self.assertEqual(self.create("default")["mode"], "serial")
        self.assertEqual(self.store.get(task["id"])["workflowName"], "桌游开发")
        self.assertEqual(self.create("mode:app")["workflowName"], "应用开发")
        with self.assertRaises(ValueError):
            self.command("Default", pluginId="default", previous=setting, confirmed=True, review="serial")

    def test_remote_and_stale_create(self):
        old = self.select("mode:app")
        self.select("mode:board-game")
        p = dict(op="create", goal="离线列表", request=uuid.uuid4().hex, flow=1, projectMode=old)
        with self.assertRaises(ValueError):
            self.store.change(p, False)
        self.assertNotIn("workflowName", self.store.get(self.store.change(p, False, remote=True)))

    def test_restore(self):
        digest = self.install("1.0.0")
        self.select("new-flow")
        for i in range(2,8):
            digest = self.install(f"{i}.0.0", digest)
        db = self.store.db
        self.assertEqual(plugins.default_mode(db)["id"], "default")
        self.command("Remove", pluginId="new-flow", confirmed=True, previous=digest)
        rows = plugins.history(db)
        self.assertEqual(len(rows), 5)
        body = dict(pluginId="new-flow", digest=rows[-1]["digest"])
        self.assertEqual(self.command("History", **body)["manifest"]["version"], "3.0.0")
        with self.assertRaises(ValueError):
            self.command("Rollback", **body, confirmed=True, previous=digest)
        self.command("Rollback", **body, confirmed=True, previous=None)
        self.assertEqual(self.create("new-flow")["workflowVersion"], "3.0.0")
