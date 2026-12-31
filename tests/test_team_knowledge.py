"""Agent-backed knowledge, long-lived member memory and reviewed supersession."""
from contextlib import closing
import json
import sqlite3
import unittest
import test_team_control as controls
import test_team as team
import fs_team_learning as learning
import fs_team_profiles as profiles
import fs_team_knowledge as kb


class Scope(unittest.TestCase):
    setUp = team.Team.setUp
    create = team.Team.create
    t = team.Team.t

    def test_assignment_recall_after_rename_and_across_requirements(self):
        db = self.store.db
        name = "design.agy"
        for kind, member, text in (("personal", name, "断网后记录阅读位置"),
                                   ("knowledge", "", "章节标识应保持稳定")):
            key = learning.suggest(db, "design", text, self.id, member=member, kind=kind)
            self.assertTrue(learning.decide(db,key,"approve"))
        cfg = profiles.config(db)
        cfg["people"][name] = "River"
        profiles.save(db,cfg)
        db.commit()
        other = self.store.get(self.create(title="飞机模式继续阅读"))
        with self.store.tx():
            for tool,peer in (("agy",None),("claude",None),("agy","pm")):
                self.store.queue(other,"chat","design","如何恢复阅读进度",tool,peer=peer)
        contexts = [json.loads(r[0]) for r in db.execute(
            "SELECT input FROM runs WHERE task=? AND stage='chat' ORDER BY rowid",(other["id"],))]
        self.assertEqual(contexts[0]["worker"],"River")
        self.assertEqual(contexts[0]["personal_memory"],["断网后记录阅读位置"])
        for ctx in contexts:
            self.assertEqual(ctx["role_knowledge"],["章节标识应保持稳定"])
        for ctx in contexts[1:]:
            self.assertNotIn("personal_memory",ctx)
        self.assertFalse(learning.approved(db,"pm"))


class Knowledge(unittest.TestCase):
    setUp = controls.ControlTests.setUp
    call = controls.ControlTests.call

    def record(self,text,**extra):
        self.call("learn",role="design",source="@team",text=text,**extra)
        return self.store.view()["learning"][-1]["id"]

    def test_evolution_restore_stale_and_pin(self):
        a = self.record("以后优先采用原生控件")
        self.call("learnReview",key=a,action="approve")
        self.call("learnReview",key=a,action="pin")
        self.assertEqual(a,self.record("优先使用原生控件"))
        self.assertEqual(self.store.view()["learning"][0]["mentions"],2)
        b = self.record("禁止使用原生控件")
        for args in (dict(action="approve"),dict(action="replace",previous=["stale"])):
            with self.assertRaises(ValueError):
                self.call("learnReview",key=b,**args)
        self.call("learnReview",key=b,action="replace",previous=[a])
        old, new = self.store.view()["learning"]
        self.assertEqual((old["status"],old["pinned"],new["status"]),("archived",0,"approved"))
        self.assertEqual(learning.active(self.store.db,"design"),["禁止使用原生控件"])
        self.call("learnReview",key=a,action="restore")
        self.assertEqual(self.store.view()["learning"][0]["conflicts"][0]["id"],b)
        self.call("learnReview",key=a,action="replace",previous=[b])
        self.call("learnReview",key=b,action="delete")
        self.assertEqual(self.store.db.execute("SELECT count(*) FROM team_memory_conflicts").fetchone()[0],0)

    def test_single_member_correction_no_sidecar(self):
        self.call("learnEngine",role="design",tool="agy")
        name = profiles.config(self.store.db)["people"]["design.agy"]
        self.call("ask",text="@"+name+" 以后离线保存章节进度",id="@team",rev=1,members=["design.agy"])
        item, = self.store.view()["learning"]
        self.assertEqual(item["member"],"design.agy")
        self.model.call.assert_not_called()
        with self.assertRaises(ValueError):
            self.call("learnModel",key=item["id"],tool="agy")

    def test_retrieval_and_untrusted_conflict_model(self):
        member = "design.agy"
        args = dict(kind="personal", member=member)
        a = self.record("断网时保留阅读进度",**args)
        self.call("learnReview",key=a,action="approve")
        b = self.record("仅在本地保存草稿",kind="knowledge")
        self.call("learnReview",key=b,action="approve")
        params = dict(role="design",member=member,query="离线")
        self.assertEqual(self.call("memorySearch",**params)["hits"][0]["id"],a)
        with self.assertRaises(ValueError):
            self.call("memorySearch",**params,tool="claude")
        self.model.call.return_value = ('{"indices":[0]}',"session")
        result = self.call("memorySearch",**params,tool="agy")
        self.assertEqual(result["hits"],[{"id":a}])
        self.assertEqual(self.model.call.call_args.args[2]["entries"],["断网时保留阅读进度"])
        self.model.call.return_value = ('{"indices":[-1]}',"session")
        with self.assertRaises(ValueError):
            self.call("memorySearch",**params,tool="agy")
        self.model.call.return_value = ('{"indices":[0]}',"session")
        self.record("飞行模式下清空已读位置",tool="agy",**args)
        item = self.store.view()["learning"][-1]
        self.assertEqual(item["conflicts"][0]["id"],a)
        self.assertEqual(item["status"],"pending")
        self.assertFalse(learning.approved(self.store.db,"design","design.claude"))

    def test_rules(self):
        for a,b in [("Always use tabs","Never use tabs"), ("间距保持8px","间距保持12px"),
                    ("默认使用深色主题","默认使用浅色主题"), ("开启动画","关闭动画")]:
            self.assertTrue(kb.conflict(a,b),a)
        self.assertFalse(kb.conflict("离线启用缓存","在线禁用缓存"))
        self.assertFalse(kb.conflict("规则编号1","规则编号2"))

    def test_restart_and_standby(self):
        text = "断网时保存章节位置"
        for s in [text]+["保留设计草稿"+str(i) for i in range(6)]:
            key = self.record(s,kind="knowledge")
            self.call("learnReview",key=key,action="approve")
        with closing(sqlite3.connect(self.store.db.execute("PRAGMA database_list").fetchone()[2])) as db:
            self.assertFalse(learning.items(db)[0]["active"])
            self.assertEqual(learning.recall(db,"design","design.agy","离线")["role_knowledge"][0],text)
