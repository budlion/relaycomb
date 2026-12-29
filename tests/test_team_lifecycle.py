"""Lifecycle contracts using only an isolated Git fixture and synthetic worker replies."""

import json
from pathlib import Path
import sys
import tempfile
import threading
import unittest
import uuid

sys.path.insert(0, str(Path(__file__).resolve().parent))
from test_team_agents import git, reply
from fs_team import Host
from fs_team_store import Store


class AdvisorLifecycle(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name) / "fixture"
        self.root.mkdir()
        git(self.root, "init", "-q", "--template=")
        git(self.root, "commit", "--allow-empty", "-qm", "Initial")
        self.open_store()

    def open_store(self):
        self.store = Store(self.root, self.root.parent / "db")
        self.addCleanup(self.store.db.close)

    def command(self, op, task=None, **payload):
        if task:
            t = self.store.get(task)
            payload.update(id=task, seq=t["seq"], rev=t["rev"], candidate=t["candidate"])
        return self.store.change(dict(payload, op=op, request=uuid.uuid4().hex), True)

    def add(self, name, before="pm", task=None):
        role = dict(title=name, before=before, instructions="检查交接是否完整")
        return self.command("addRole", task, role=role, tools=["claude"])

    def create(self):
        return self.command("create", goal="支持搜索", flow=1)

    def complete(self, task, step, answer=None):
        self.command("run", task, step=step)
        row = self.store.reserve()
        self.assertEqual(step, row["stage"])
        context = json.loads(row["input"])
        self.store.started(row["id"], 42)
        self.assertEqual("returned", self.store.finish(row["id"], answer or reply(step, context)))
        return context

    def test_call_plan_covers_changed_second_job_and_queued_seats(self):
        first = self.command("create", goal="同名需求", flow=1, auto=True)
        self.assertEqual(first, self.store.call_plan(True)["jobs"][0]["id"])
        self.store.recover(execute=False)
        second = self.store.change(dict(op="create", goal="同名需求", flow=1,
                                       request="deferred", autoOnEnable=True), False)
        # The first job keeps its paused seat, the second is still configurable.
        baseline = self.store.call_plan(False)
        self.assertEqual([first, second], [job["id"] for job in baseline["jobs"]])
        self.assertEqual(baseline, self.store.call_plan(False))
        self.command("agents", second, step="pm", tools=["agy"])
        after = self.store.call_plan(False)
        self.assertEqual(2, after["count"])
        self.assertEqual(baseline["jobs"][0], after["jobs"][0])
        self.assertEqual(["claude"], baseline["jobs"][1]["tools"])
        self.assertEqual(["agy"], after["jobs"][1]["tools"])
        self.assertNotEqual(baseline["jobs"][1]["version"], after["jobs"][1]["version"])

    def test_local_deferred_claim_starts_on_enabled_host_and_waits_for_approval(self):
        local = Host(self.store)
        self.addCleanup(local.close)
        payload = dict(op="create", goal="支持搜索", flow=1, autoOnEnable=True)
        task = local.command(dict(payload, request="new"))["id"]
        manual = self.create()
        cancelled = local.command(dict(payload, request="cancel"))["id"]
        local.start()
        self.assertTrue(self.store.get(task)["resumeAuto"])
        self.assertIsNone(self.store.reserve())
        local.command(dict(op="auto", auto=False, id=cancelled, request="pause",
                           seq=self.store.get(cancelled)["seq"], rev=1))
        self.assertEqual(self.store.call_plan(False)["count"], 1)
        seen = []
        ready = threading.Event()

        class Fake:
            def call(self, tool, stage, ctx, key, started, stop):
                started(42)
                seen.append(stage)
                if stage == "design":
                    ready.set()
                return reply(stage, ctx), ""

        enabled = Host(self.store, Fake())
        enabled.start()
        try:
            self.assertTrue(ready.wait(5))
        finally:
            enabled.close()
        self.assertEqual(["pm", "design"], seen)
        self.assertNotIn("resumeAuto", self.store.get(task))
        self.assertTrue(self.store.get(task)["auto"])
        self.assertEqual({"pm", "design"}, set(self.store.get(task)["done"]))
        self.store.recover(execute=False)
        self.assertEqual(self.store.call_plan(False)["count"], 0)
        self.assertFalse(self.store.get(manual)["auto"])
        self.assertFalse(self.store.get(cancelled)["auto"])
        self.assertIsNone(self.store.reserve())

    def test_restart_reuses_queue_respects_pause_and_holds_unknown_seat(self):
        task = self.command("create", goal="支持搜索", flow=1, auto=True)
        first = self.store.live(task)[0]["id"]
        self.command("ask", task, roles=["pm"], text="说明进度")
        paused = self.command("create", goal="支持排序", flow=1, auto=True)
        self.command("auto", paused, auto=False)
        self.store.recover()
        for _ in range(2):
            self.store.recover(execute=True)
            self.assertEqual([first], [r["id"] for r in self.store.live(task, "pm")])
            self.assertEqual("paused", self.store.live(task, "chat")[0]["status"])
            self.assertEqual("paused", self.store.live(paused)[0]["status"])
        self.assertEqual(first, self.store.reserve()["id"])
        other = self.command("create", goal="支持筛选", flow=1, auto=True)
        self.store.recover(execute=True)
        self.assertEqual("unknown", self.store.live(task, "pm")[0]["status"])
        self.assertIsNone(self.store.reserve())
        self.command("reconcile", task, run=first, confirmed=True)
        self.assertEqual(other, self.store.reserve()["task"])
        self.assertIsNone(self.store.reserve())

    def test_restart_does_not_retry_failure_or_start_stale_work(self):
        failed = self.command("create", goal="支持搜索", flow=1, auto=True)
        run = self.store.reserve()
        self.store.finish(run["id"], error="synthetic")
        self.store.recover(execute=True)
        self.assertIn("pm", self.store.get(failed)["problems"])
        self.assertIsNone(self.store.reserve())
        stale = self.command("create", goal="支持排序", flow=1, auto=True)
        git(self.root, "commit", "--allow-empty", "-qm", "Changed")
        self.store.recover(execute=True)
        self.assertFalse(self.store.get(stale)["auto"])
        self.assertEqual(self.store.call_plan(False)["count"], 0)
        self.assertIsNone(self.store.reserve())

    def test_partial_upgrade_retains_retired_role_for_inflight_codex_assignment(self):
        old = self.add("设计评估师")
        task = self.create()
        self.command("retireRole", step=old)
        with self.store.tx():
            profile = json.loads(self.store.db.execute("SELECT data FROM team_profile").fetchone()[0])
            del profile["people"][old + ".codex"]
            self.store.db.execute("UPDATE team_profile SET data=?", (json.dumps(profile),))
        self.store.db.close()
        self.open_store()
        self.command("assign", task, step=old, tools=["codex"])
        self.assertEqual(self.store.view()["people"][old + ".codex"], self.complete(task, old)["worker"])
        self.assertNotIn(old, self.store.view()["defaults"])

    def test_graceful_exit_holds_only_unfinished_member_until_confirmation(self):
        started = threading.Event()

        class Wait:
            def call(self, tool, stage, context, run, register, stop):
                register(42)
                started.set()
                stop.wait(5)
                raise RuntimeError("shutdown")

        host = Host(self.store, Wait())
        host.start()
        try:
            task = self.command("create", goal="支持搜索", flow=1, auto=True)
            host.wake.set()
            self.assertTrue(started.wait(3))
        finally:
            host.close()
        self.store.recover(execute=True)
        self.assertIsNone(self.store.reserve())
        run = self.store.view()["runs"][0]
        self.assertEqual("unknown", run["status"])
        self.assertTrue(run["canResume"])
        with self.assertRaises(ValueError):
            host.command(dict(op="resumeInterrupted", run=run["id"], confirmed=True), remote=True)
        self.assertNotIn("pm", self.store.get(task)["done"])

    def test_retirement_keeps_existing_task_identity_history_and_pending_work(self):
        old = self.add("Apple 设计师")
        self.command("agents", step=old, tools=["agy"])
        task = self.create()
        self.command("ask", task, roles=[old], text="请检查可读性")
        run = self.store.reserve()
        self.store.started(run["id"], 42)
        record = self.store.get(task)
        member = old + ".agy"
        speaker = self.store.view()["people"][member]
        self.command("retireRole", step=old)
        self.assertEqual(record, self.store.get(task))
        self.assertEqual("returned", self.store.finish(run["id"], "已检查可读性"))
        self.store.db.close()
        self.open_store()
        state = self.store.view()
        self.assertEqual(record["extra"], state["retired"])
        self.assertEqual([], state["extra"])
        self.assertNotIn(old, state["templates"])
        self.assertNotIn(old, state["defaults"])
        self.assertEqual(speaker, state["people"][member])
        self.assertEqual("已检查可读性", state["tasks"][0]["messages"][0]["answer"])
        self.assertEqual(speaker, state["tasks"][0]["messages"][0]["speaker"])
        self.assertEqual([old], state["tasks"][0]["ready"])
        self.assertEqual(speaker, self.complete(task, old, "核对间距")["worker"])
        self.assertEqual({old: "核对间距"}, self.complete(task, "pm")["role_deliveries"])
        fresh = self.create()
        self.assertNotIn(old, self.store.get(fresh)["agents"])
        with self.assertRaises(ValueError):
            self.command("ask", fresh, roles=[old], text="过期成员")
        with self.assertRaises(ValueError):
            self.command("rename", member=member, name="Archived")
        new = self.add("Apple 设计师")
        self.assertNotEqual(old, new)
        latest = self.store.get(self.create())
        self.assertEqual([new], [row["id"] for row in latest["extra"]])
        self.assertEqual(["agy"], self.store.get(task)["agents"][old])

    def test_host_only_rejects_unknown_built_in_and_task_scoped_retirement(self):
        key = self.add("用研顾问")
        task = self.create()
        host = Host(self.store)
        self.addCleanup(host.close)
        op = dict(op="retireRole", step=key, request=uuid.uuid4().hex)
        with self.assertRaises(ValueError):
            host.command(op, remote=True)
        with self.assertRaises(ValueError):
            self.command("retireRole", task, step=key)
        for bad in ("pm", "role_unknown", "", None):
            with self.assertRaises(ValueError):
                self.command("retireRole", step=bad)
        self.assertEqual("retireRole", host.command(op)["id"])
        self.assertEqual("retireRole", host.command(op)["id"])
        with self.assertRaises(ValueError):
            self.command("retireRole", step=key)
        self.assertEqual([key], [r["id"] for r in self.store.view()["retired"]])

    def test_role_replacements_release_capacity_without_aliasing_old_tasks(self):
        keys = [self.add("顾问" + str(i)) for i in range(8)]
        old = self.create()
        with self.assertRaises(ValueError):
            self.add("额外席位")
        for i in range(12):
            self.command("retireRole", step=keys.pop())
            with self.assertRaises(ValueError):
                self.add("新成员", task=old)
            keys.append(self.add("新成员"))
        state = self.store.view()
        self.assertEqual(keys, [r["id"] for r in state["extra"]])
        self.assertEqual(12, len(state["retired"]))
        names = list(state["people"].values())
        self.assertEqual(len(names), len({name.casefold() for name in names}))

    def test_names_cannot_conflict_in_either_project_or_task(self):
        role = self.add("Apple 设计师")
        old = self.create()
        for bad in ("ＡＰＰＬＥ  设计师", "产品经理", self.store.view()["people"]["pm.claude"]):
            with self.assertRaises(ValueError):
                self.add(bad)
        self.add("TestHero")
        with self.assertRaises(ValueError):
            self.command("rename", member="pm.claude", name="testhero")
        self.command("retireRole", step=role)
        with self.assertRaises(ValueError):
            self.add("apple 设计师", task=old)
        self.assertEqual(["TestHero"], [r["title"] for r in self.store.view()["extra"]])

    def test_integration_receives_both_summaries_without_source_and_handoff_records_checks(self):
        first = self.add("接口核对", "integrate")
        last = self.add("发布顾问", "release")
        task = self.create()
        for stage in ("pm", "design", "tech", "core", "handoff", "ui"):
            if stage == "tech":
                self.command("approve", task)
            self.complete(task, stage)
        context = self.complete(task, first, "已核对接口")
        for lane in ("core", "ui"):
            self.assertEqual("done", context["materials"][lane])
        self.assertTrue({"files", "patch", "candidate", "before_files"}.isdisjoint(context))
        self.assertNotIn("secret body", json.dumps(context))
        self.assertEqual({"core", "ui"}, {e["from"] for e in self.store.get(task)["flows"] if e["to"] == first})
        self.command("integrate", task)
        self.command("pass", task, step="qa", reviewer="Jane Lee", text="测试通过")
        with self.assertRaisesRegex(ValueError, "同名"):
            self.command("pass", task, step="review", reviewer="ＪＡＮＥ  lee", text="复核通过")
        self.command("pass", task, step="review", reviewer="Sam", text="复核通过")
        self.complete(task, last, "已核对回退步骤")
        self.command("decision", task, text="交接给负责人")
        handoff = self.store.get(task)["done"]["release"]["handoff"]
        self.assertFalse(handoff["published"])
        self.assertTrue(handoff["distinctReviewers"])
        self.assertEqual(["已核对接口", "已核对回退步骤"], [a["summary"] for a in handoff["advisors"]])
        self.assertNotIn("secret body", json.dumps(handoff))


if __name__ == "__main__":
    unittest.main()
