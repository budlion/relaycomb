"""Project-local durable workflow. Only the host can attest launch or delivery."""

import contextlib
import hashlib
import json
import os
from pathlib import Path
import re
import sqlite3
import threading
import time
import uuid

from fs_team_model import dependencies, dry_run, parse_policy, ready, validate_paths
import fs_team_profiles as prof
import fs_team_plugins as plugins
import fs_team_learning as learning
import fs_team_skills as skills
from fs_team_scope import plan
from fs_team_worker import TOOLS, StageOutputError, checked_diff, head, output_for, source

ACTIVE = ("reserved", "running", "stopping", "unknown")
DEVELOPMENT = ("core", "ui")
ROLES = ("pm", "design", "tech", "core", "ui", "qa")
MODEL_STEPS = ("pm", "design", "tech", "core", "handoff", "ui")
REVIEW = ("qa", "review")
SUPPORTED = prof.TOOLS_AVAILABLE
UNFINISHED = ("failed", "cancelled", "stale")


def require(ok, reason="当前条件已改变，请刷新后核对"):
    if not ok:
        raise ValueError(reason)


def clean(value, limit=3000):
    require(
        isinstance(value, str) and value.strip() and len(value) <= limit and "\0" not in value,
        "缺少有效内容或内容过长",
    )
    return value.strip()


def checks(items):
    require(isinstance(items, list) and 1 <= len(items) <= 24, "需要 1–24 条验收要求")
    out = [clean(x, 300) for x in items]
    require(len(set(out)) == len(out), "验收要求重复")
    return out


def encode(data):
    return json.dumps(data, ensure_ascii=False, separators=(",", ":"), allow_nan=False)


def report_stamp(value):
    canonical = json.dumps(value, sort_keys=True, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
    return hashlib.sha256(canonical.encode()).hexdigest()


def fingerprint(value):
    return hashlib.sha256(encode(value).encode()).hexdigest()


def team(p, valid=prof.GUIDES):
    step, names = p.get("step"), p.get("tools")
    require(
        isinstance(step, str)
        and step in valid
        and isinstance(names, list)
        and 1 <= len(names) <= len(SUPPORTED)
        and all(isinstance(n, str) and n in SUPPORTED for n in names)
        and len(set(names)) == len(names),
        "每个节点选择 1–3 个不同的可用工具",
    )
    return step, names


def assigned(t, step):
    """Records created before per-node agents keep the built-in tool."""
    return (t.get("agents") or {}).get(step) or [TOOLS.get(step, "claude")]


def obligations(t):
    done = t["done"]
    return dict(
        revision=str(t["rev"]),
        requirements=t["items"],
        design=fingerprint(done["design"]),
        interface=fingerprint(done["tech"]),
    )


def snapshot(t, stage, role=None, question=None):
    data = dict(
        title=t["title"],
        revision=t["rev"],
        requirements=t["items"],
        materials={k: v["text"] for k, v in t["done"].items() if k in ("pm", "design", "tech")},
    )
    deliveries = {x["id"]: t["done"][x["id"]]["text"][:3000] for x in t.get("extra", [])
                  if x["before"] == stage and x["id"] in t["done"]}
    if deliveries:
        data["role_deliveries"] = deliveries
    if stage.startswith("role_"):
        data["role"] = t["templates"][stage]["name"]
        data["before"] = next(x["before"] for x in t["extra"] if x["id"] == stage)
        if data["before"] == "integrate":
            # An integration advisor reviews the accepted lane summaries, never file contents.
            data["materials"].update({lane: t["done"][lane]["text"][:1200] for lane in DEVELOPMENT})
        elif t["candidate"]:
            data["candidate"] = t["candidate"]
            data["patch"] = t["done"]["integrate"]["patch"]
    if t.get("goal"):
        data["goal"] = t["goal"]
    if stage == "pm" and t.get("feedback"):
        data["feedback"] = t["feedback"]
    if stage == "chat":
        data.update(role=role, question=question, completed=list(t["done"]))
    elif stage in ("impact", "art"):
        data["change"] = t["draft"]["text"]
        data["proposed_requirements"] = t["draft"]["items"]
    elif stage in DEVELOPMENT:
        if stage in t.get("rework", {}):
            data.update(t["rework"][stage])
        else:
            data["files"] = {k: t["before"][k] for k in t["paths"][stage]}
    elif stage == "handoff":
        data["receipt"] = obligations(t)
    elif stage in REVIEW:
        data["candidate"] = t["candidate"]
        data["patch"] = t["done"]["integrate"]["patch"]
    elif stage == "tech":
        data["file_ownership"] = t["paths"]
    return data


def chat_history(t, run):
    """Add only prior replies within this meeting or this role's private thread."""
    messages = t["messages"]
    current = next(m for m in messages if m["id"] == run)
    members = [m["role"] for m in messages if m["group"] == current["group"]]
    speakers = [m.get("speaker", m["role"]) for m in messages if m["group"] == current["group"]]
    history = []
    if current.get("peer"):
        return dict(members=members, speakers=speakers, history=[])
    for m in messages:
        if m == current:
            break
        if m["rev"] != current["rev"]:
            continue
        if m["group"] == current["group"]:
            history.append(dict(role=m["role"], speaker=m.get("speaker", m["role"]), question=m["question"], answer=m.get("answer")))
        elif (
            len(members) == 1 and not m.get("meeting") and m["role"] == current["role"]
            and m.get("member") == current.get("member") and m.get("answer")
        ):
            history.append(dict(role=m["role"], speaker=m.get("speaker", m["role"]), question=m["question"], answer=m["answer"]))
    return dict(members=members, speakers=speakers, history=history[-max(len(members), len(ROLES)):])


def invalidate(t, stages):
    stages = list(stages) + [x["id"] for x in t.get("extra", []) if x["before"] in stages]
    for k in stages:
        t["done"].pop(k, None)
        t["problems"].pop(k, None)
        t.get("batch", {}).pop(k, None)
        t.get("choices", {}).pop(k, None)
    if "integrate" in stages:
        t["candidate"] = ""
        t["opinions"] = {}


def automatic(step):
    return step in (*MODEL_STEPS, "impact", "art") or step.startswith("role_")


def allowed(t):
    if t["id"] == prof.TEAM:
        return []
    steps = ready(t["mode"], [k for k in t["done"] if not k.startswith("role_")])
    if t["draft"]:
        steps = [k for k in steps if k not in ("integrate", "qa", "review", "release")]
        steps.extend(k for k in ("impact", "art") if k not in t["draft"])
    # Custom workers gate their named stage only, preserving other parallel lanes.
    pending = {}
    for x in t.get("extra", []):
        if x["id"] not in t["done"]:
            pending.setdefault(x["before"], []).append(x["id"])
    foreign = {"core": "ui", "ui": "core"}.get(t.get("ownedLane"))
    return [node for step in steps for node in pending.get(step, [step]) if node != foreign]


class Store:
    def __init__(self, root, directory):
        self.root = Path(root).resolve()
        self.path = directory / "team.sqlite3"
        directory.mkdir(mode=0o700, parents=True, exist_ok=True)
        require(not directory.is_symlink() and not self.path.is_symlink(), "工作台目录不可为链接")
        self.lock = threading.RLock()
        self.db = sqlite3.connect(self.path, check_same_thread=False)
        self.path.chmod(0o600)
        self.db.row_factory = sqlite3.Row
        self.db.executescript("""
            PRAGMA journal_mode=WAL;
            CREATE TABLE IF NOT EXISTS private_drafts(project TEXT PRIMARY KEY, version INTEGER, entries TEXT);
            CREATE TABLE IF NOT EXISTS tasks(id TEXT PRIMARY KEY, data TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS policy(version INTEGER PRIMARY KEY, mode TEXT, words TEXT);
            INSERT OR IGNORE INTO policy VALUES(1,'serial','质量通过后设计复核');
            CREATE TABLE IF NOT EXISTS events(seq INTEGER PRIMARY KEY, task TEXT, rev INTEGER,
                at INTEGER, text TEXT, detail TEXT);
            CREATE TABLE IF NOT EXISTS flow_log(seq INTEGER PRIMARY KEY, task TEXT NOT NULL, rev INTEGER NOT NULL,
                event_id TEXT NOT NULL, payload TEXT NOT NULL, UNIQUE(task,event_id));
            CREATE INDEX IF NOT EXISTS flow_by_task ON flow_log(task,seq);
            CREATE INDEX IF NOT EXISTS flow_by_revision ON flow_log(task,rev,seq);
            CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY, task TEXT, stage TEXT, rev INTEGER,
                base TEXT, tool TEXT, seat TEXT, status TEXT, pid INTEGER, session TEXT,
                queued INTEGER, started INTEGER, ended INTEGER, input TEXT, result TEXT);
            CREATE INDEX IF NOT EXISTS by_task ON runs(task,status);
            CREATE UNIQUE INDEX IF NOT EXISTS seats ON runs(seat)
                WHERE status IN ('reserved','running','stopping','unknown');
            CREATE TABLE IF NOT EXISTS dispatch_attempts(
                token TEXT PRIMARY KEY, run TEXT NOT NULL, at INTEGER NOT NULL, state TEXT NOT NULL);
            CREATE INDEX IF NOT EXISTS dispatch_by_run ON dispatch_attempts(run,state);
            CREATE UNIQUE INDEX IF NOT EXISTS waiting_dispatch ON dispatch_attempts(run) WHERE state='waiting';
            CREATE TABLE IF NOT EXISTS delegation_identity(
                singleton INTEGER PRIMARY KEY CHECK(singleton=1), value TEXT NOT NULL);
            INSERT OR IGNORE INTO delegation_identity VALUES(1,lower(hex(randomblob(16))));
            CREATE TABLE IF NOT EXISTS requests(id TEXT PRIMARY KEY, result TEXT);
            CREATE TABLE IF NOT EXISTS request_payloads(id TEXT PRIMARY KEY, digest TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS workflow_default(singleton INTEGER PRIMARY KEY, id TEXT, review TEXT);
            CREATE TABLE IF NOT EXISTS workflow_history(seq INTEGER PRIMARY KEY, plugin TEXT, digest TEXT, manifest TEXT, UNIQUE(plugin,digest));
            CREATE TABLE IF NOT EXISTS workflow_plugins(id TEXT PRIMARY KEY, manifest TEXT);
            CREATE TABLE IF NOT EXISTS agents(step TEXT PRIMARY KEY, tools TEXT NOT NULL);
        """)
        with self.db:
            prof.config(self.db)
            # Import each pre-upgrade snapshot once, preserving the original event
            # IDs and marking the limits of the older, already shortened data.
            for row in self.db.execute(
                "SELECT id,data FROM tasks WHERE NOT EXISTS (SELECT 1 FROM flow_log WHERE task=tasks.id)"
            ):
                for event in json.loads(row["data"]).get("flows", []):
                    self._archive_flow(row["id"], dict(event, legacy=True))
        self.available = set(SUPPORTED)
        self.version = uuid.uuid4().hex

    @contextlib.contextmanager
    def tx(self):
        with self.lock:
            with self.db:
                self.db.execute("BEGIN IMMEDIATE")
                yield
            self.version = uuid.uuid4().hex

    def private_drafts(self, value=None, *, write=False):
        # Separate from task events, exports, worker context and remote state.
        # Do not change the shared task ETag when the operator types.
        info = self.root.stat()
        project = f"{info.st_dev}-{info.st_ino}"
        with self.lock, self.db:
            row = self.db.execute(
                "SELECT version,entries FROM private_drafts WHERE project=?", (project,)
            ).fetchone()
            version = row["version"] if row else 0
            if not write:
                return dict(version=version, entries=json.loads(row["entries"]) if row else [])
            require(isinstance(value, dict) and value.get("version") == version, "本机草稿已变化")
            entries = value.get("entries")
            require(isinstance(entries, list) and len(entries) <= 4096)
            for item in entries:
                require(isinstance(item, list) and len(item) == 3 and
                        all(isinstance(x, str) for x in item) and
                        item[0] in ("main", "form", "ask", "review", "snooze", "delegation") and len(item[1]) <= 4096)
            content = encode(entries)
            require(len(content.encode()) <= 2 * 1024 * 1024)
            self.db.execute("INSERT OR REPLACE INTO private_drafts VALUES(?,?,?)", (project, version + 1, content))
            return dict(version=version + 1)

    def _wait_for_resource(self, run):
        # A durable positive record is necessary. Missing PID alone cannot prove
        # non-delivery between a subprocess launch and its started callback.
        token = uuid.uuid4().hex
        self.db.execute("INSERT INTO dispatch_attempts VALUES(?,?,?,'waiting')", (token, run, int(time.time())))
        return token

    def _end_wait(self, run, state):
        return self.db.execute(
            "UPDATE dispatch_attempts SET state=? WHERE run=? AND state='waiting'", (state, run)
        ).rowcount

    def authorize_attempt(self, run, token):
        """Fence abandoned workers and commit the point of no safe replay before launch."""
        with self.tx():
            row = self.db.execute("SELECT * FROM runs WHERE id=?", (run["id"],)).fetchone()
            require(row and row["status"] == "reserved" and row["tool"] in self.available,
                    "任务已停止或工具不可用")
            if row["stage"] != "chat":
                t = self.get(row["task"])
                kept = row["stage"] == "core" and (t["carry"] == row["id"] or row["id"] in t.get("carried", []))
                require((row["rev"] == t["rev"] or kept) and row["base"] == t["base"]
                        and row["stage"] in allowed(t) and self.on_baseline(row["base"])
                        and (row["stage"] not in REVIEW or json.loads(row["input"])["candidate"] == t["candidate"]),
                        "需求版本或基线已变化")
            require(self.db.execute(
                "UPDATE dispatch_attempts SET state='dispatching' WHERE run=? AND token=? AND state='waiting'",
                (row["id"], token),
            ).rowcount, "领取已失效")

    def retry_unlaunched(self, run, token):
        """Only LaunchBusy before process creation qualifies, never a peer continuation."""
        with self.tx():
            require(self.db.execute(
                "SELECT 1 FROM runs WHERE id=? AND status='reserved' AND started IS NULL", (run,)
            ).fetchone())
            require(self.db.execute(
                "UPDATE dispatch_attempts SET state='busy' WHERE token=? AND run=? AND state='dispatching'",
                (token, run),
            ).rowcount)
            return self._wait_for_resource(run)

    def _checkpoint_wait(self, run):
        if (run["status"] != "reserved" or run["started"] is not None or run["pid"] is not None
                or not self._end_wait(run["id"], "paused")):
            return False
        self.db.execute("UPDATE runs SET status='paused' WHERE id=?", (run["id"],))
        self.log(self.get(run["task"]), "资源等待已保存，尚未调用工具", run["id"])
        return True

    def _hold(self, r):
        # Old / manually stopping runs remain reconcilable, never silently restart them.
        marker = encode({"interrupted": True}) if r["status"] != "stopping" and r["stage"] != "chat" else None
        self.db.execute("UPDATE runs SET status='unknown',result=? WHERE id=?", (marker, r["id"]))
        self.log(self.get(r["task"]), "启动记录待核实，保留席位", r["id"])

    def interrupt(self, key):
        """Checkpoint a node interrupted by host shutdown, distinct from an explicit stop."""
        with self.tx():
            run = self.db.execute("SELECT * FROM runs WHERE id=?", (key,)).fetchone()
            if run and self._checkpoint_wait(run):
                return True
            if not run or run["stage"] == "chat" or run["status"] not in ("reserved", "running"):
                return False
            self._hold(run)
            return True

    def _restart_member(self, t, old):
        # A third-party CLI may have received an interrupted request. A human must attest
        # that the previous work has stopped. Also refuse while its process group exists.
        stage, tool = old["stage"], old["tool"]
        require(old["status"] == "unknown" and old["result"] == encode({"interrupted": True})
                and stage != "chat" and stage in allowed(t), "仅可续跑当前节点中断的成员")
        require(tool in self.available and tool in assigned(t, stage), "请先核对成员和已安装工具")
        require(old["rev"] == t["rev"] and old["base"] == t["base"] and self.on_baseline(t["base"]),
                "版本或 Git 基线已变化，请重新核对")
        if old["pid"] and old["pid"] > 0:
            try:
                os.killpg(old["pid"], 0)
            except ProcessLookupError:
                pass
            except OSError:
                raise ValueError("无法确认旧进程状态，暂不能续跑") from None
            else:
                raise ValueError("旧进程组仍在运行，请先核实")
        ctx = json.loads(old["input"])
        require(stage not in REVIEW or ctx.get("candidate") == t["candidate"], "复核候选已更新")
        for msg in t["messages"]:
            if msg.get("parentRun") != old["id"]:
                continue
            require(not any(r["id"] == msg["id"] for r in self.live(t["id"], "chat")),
                    "请先处理该节点未完成的补问")
            if msg.get("answer"):
                ctx["peer_reply"] = dict(role=msg["role"], question=msg["question"], answer=msg["answer"])
        # Replace this member only. A fresh ID fences late results; preserving the input
        # retains targeted instructions and any replies even if the role was later edited.
        new = uuid.uuid4().hex
        batch = t.get("batch", {}).get(stage)
        if batch:
            require(batch.get(tool) == old["id"])
            batch[tool] = new
        now = int(time.time())
        self.db.execute("UPDATE runs SET status='cancelled',ended=? WHERE id=?", (now, old["id"]))
        self.db.execute("""INSERT INTO runs(id,task,stage,rev,base,tool,seat,status,queued,input)
                           VALUES(?,?,?,?,?,?,?,'queued',?,?)""",
                        (new, t["id"], stage, t["rev"], t["base"], tool, old["seat"], now, encode(ctx)))
        self.log(t, "核实中断，按原输入续跑 · " + stage + " · " + tool, dict(previous=old["id"], run=new))

    def recover(self, execute=False):
        with self.tx():
            for r in self.db.execute(
                "SELECT * FROM runs WHERE status IN ('reserved','running','stopping')"
            ).fetchall():
                if not self._checkpoint_wait(r):
                    self._hold(r)
            self.db.execute("UPDATE runs SET status='paused' WHERE status='queued'")
            for row in self.db.execute("SELECT data FROM tasks").fetchall():
                t = json.loads(row[0])
                if not (t["auto"] or t.get("resumeAuto")):
                    continue
                if "release" in t["done"]:
                    t.pop("resumeAuto", None)
                    t["auto"] = False
                    self.log(t, "已完成，结束自动领取")
                elif (execute and not any(r["status"] == "unknown" for r in self.live(t["id"]))
                      and self.on_baseline(t["base"])):
                    t.pop("resumeAuto", None)
                    t["auto"] = True
                    # Reuse unstarted jobs with their original inputs and seat. Explicit
                    # discussions and review requests always wait for manual confirmation.
                    options = allowed(t)
                    for run in self.db.execute(
                        "SELECT id,stage,tool FROM runs WHERE task=? AND status='paused' "
                        "AND rev=? AND base=? AND started IS NULL",
                        (t["id"], t["rev"], t["base"]),
                    ).fetchall():
                        step = run["stage"]
                        if (step in options and automatic(step) and step not in t["problems"]
                                and run["tool"] in self.available):
                            self.db.execute("UPDATE runs SET status='queued' WHERE id=?", (run["id"],))
                    self.schedule(t)
                    self.log(t, "主机已开启执行，恢复自动领取")
                elif t["auto"]:
                    t["auto"] = False
                    t["resumeAuto"] = True
                    self.log(t, "重启后暂停自动领取")

    def get(self, key):
        row = self.db.execute("SELECT data FROM tasks WHERE id=?", (key,)).fetchone()
        require(row, "未找到需求")
        return json.loads(row[0])

    def log(self, t, text, detail=None):
        self.db.execute(
            "INSERT INTO events(task,rev,at,text,detail) VALUES(?,?,?,?,?)",
            (t["id"], t["rev"], int(time.time()), text, encode(detail)),
        )
        t["seq"] = self.db.execute("SELECT last_insert_rowid()").fetchone()[0]
        self.db.execute("INSERT OR REPLACE INTO tasks VALUES(?,?)", (t["id"], encode(t)))

    def policy(self):
        return dict(self.db.execute("SELECT * FROM policy ORDER BY version DESC LIMIT 1").fetchone())

    def live(self, key, stage=None):
        return [
            r
            for r in self.db.execute(
                "SELECT id,stage,status FROM runs WHERE task=? AND status IN ('queued','paused','reserved','running','stopping','unknown')",
                (key,),
            )
            if stage is None or r["stage"] == stage
        ]

    def defaults(self):
        out = {**{k: [v] for k, v in TOOLS.items()}, **prof.config(self.db)["advisors"]}
        # Fall back only for built-in defaults. Never silently replace an explicit assignment.
        if self.available:
            fallback = next(tool for tool in SUPPORTED if tool in self.available)
            for role in prof.GUIDES:
                if not set(out[role]) <= self.available:
                    out[role] = [fallback]
        for r in self.db.execute("SELECT step,tools FROM agents").fetchall():
            if r["step"] in out:
                out[r["step"]] = json.loads(r["tools"])
        return out

    def launch(self, t, step, names=None, directive=None):
        """One job per assigned tool. Siblings stay tracked until every one has settled."""
        names = names or assigned(t, step)
        t.setdefault("choices", {}).pop(step, None)
        batch = t.setdefault("batch", {})
        batch.pop(step, None)
        if len(names) == 1:
            self.queue(t, step, tool=names[0] if directive else None, directive=directive)
        else:
            batch[step] = {tool: self.queue(t, step, tool=tool, directive=directive) for tool in names}

    def settle(self, t, step):
        """Publish candidates only after every sibling stopped. Results stay in runs."""
        batch = t.get("batch", {}).get(step)
        if not batch or self.live(t["id"], step):
            return
        found = []
        for tool, run in batch.items():
            r = self.db.execute("SELECT status,result FROM runs WHERE id=?", (run,)).fetchone()
            if r and r["status"] == "returned":
                result = json.loads(r["result"])
                found.append(dict(id=run, tool=tool, text=result["text"], hash=fingerprint(result)))
        t.setdefault("choices", {})[step] = found
        if len(found) == len(batch):
            t["problems"].pop(step, None)
        else:
            t["problems"].setdefault(step, "部分执行未完成，可重试该工具或选用已返回结果")

    def accept(self, t, stage, rev, result):
        if stage in ("impact", "art"):
            t["draft"][stage] = result
        elif stage in REVIEW:
            t["opinions"][stage] = result["text"]
        else:
            result["revision"] = rev
            t["done"][stage] = result
            t.get("rework", {}).pop(stage, None)
        t["problems"].pop(stage, None)

    def _archive_flow(self, task, event):
        self.db.execute(
            "INSERT INTO flow_log(task,rev,event_id,payload) VALUES(?,?,?,?)",
            (task, event["rev"], event["id"], encode(event)),
        )

    def flow_page(self, task, rev=0, before=0):
        """Newest first. Cursor excludes new arrivals and never crosses projects."""
        require(task == prof.TEAM or re.fullmatch(r"T-[0-9]+", task))
        require(0 <= rev < 2**63 and 0 <= before < 2**63)
        query = "SELECT seq,payload FROM flow_log WHERE task=?"
        args = [task]
        if rev:
            query += " AND rev=?"
            args.append(rev)
        if before:
            query += " AND seq<?"
            args.append(before)
        with self.lock:
            require(self.db.execute("SELECT 1 FROM tasks WHERE id=?", (task,)).fetchone(), "未找到需求")
            # A long response occupies a page by itself. Never split its Markdown.
            items, size, cursor = [], 0, None
            for row in self.db.execute(query + " ORDER BY seq DESC LIMIT 21", args):
                if len(items) == 20 or (items and size + len(row["payload"]) > 128_000):
                    return dict(task=task, rev=rev, items=items, before=cursor)
                items.append(json.loads(row["payload"]))
                size += len(row["payload"])
                cursor = row["seq"]
            return dict(task=task, rev=rev, items=items, before=None)

    def flow(self, t, src, dest, label, text, member=None):
        if not text:
            return
        event = dict(id=uuid.uuid4().hex, rev=t["rev"], at=int(time.time()), label=label,
                     text=text.strip()[:600] + ("…" if len(text.strip()) > 600 else ""), member=member, to=dest)
        event["from"] = src
        # Store full content in the same transaction as the bounded UI preview.
        self._archive_flow(t["id"], dict(event, text=text))
        t["flows"] = (t.get("flows", []) + [event])[-60:]

    def queue(self, t, stage, role=None, question=None, tool=None, directive=None, peer=None, side=False):
        ctx = snapshot(t, stage, role, question)
        if stage == "chat":
            # Freeze the role's progress at send time, even if the reply lands in a later revision.
            ctx["progress"] = {
                "in_flight": {r["stage"]: r["status"] for r in self.live(t["id"]) if r["stage"] != "chat"},
                "needs_attention": list(t["problems"]),
                "available": allowed(t),
                "candidate": t["candidate"],
                "change_pending": bool(t["draft"]),
            }
        paired = tool is not None
        tool = tool or assigned(t, role or stage)[0]
        member = (role or stage) + "." + tool
        # Project-wide guidance is frozen per call, including private chats and paired runs.
        profile = prof.config(self.db)
        ctx["worker"] = profile["people"][member]
        duty = profile.get("duties", {}).get(member)
        if duty:
            ctx["member_duty"] = duty
        if directive:
            ctx["task_instruction"] = directive
            self.flow(t, "lead", stage, "派发", directive, member)
        # Reuse this member's own public work and consultation results within the revision.
        # Personal chats and unrelated requirements never become another role's context.
        if not peer:
            notes = []
            for m in reversed(t["messages"]):
                if m.get("rev") != t["rev"] or not m.get("answer"):
                    continue
                if m.get("peer") == (role or stage) and m.get("parentRun"):
                    source = self.db.execute("SELECT tool FROM runs WHERE id=?", (m["parentRun"],)).fetchone()
                    if source and source[0] == tool:
                        notes.append({"from":m["role"], "answer":m["answer"][:600]})
                if len(notes) == 3:
                    break
            if notes:
                ctx["prior_consultations"] = notes[::-1]
        if stage == "chat":
            if side:
                ctx["side_task"] = True
            label = "补问" if peer else "临时任务" if side else "代问"
            self.flow(t, peer or "lead", role, label, question, member)
            if peer:
                ctx["asking_role"] = peer
        else:
            parents = dependencies(t["mode"]).get(ctx.get("before", stage), [])
            sources = [k for k in parents if k in ctx["materials"]]
            for k in sources:
                self.flow(t, k, stage, "交接", ctx["materials"][k], member)
            for k, value in ctx.get("role_deliveries", {}).items():
                self.flow(t, k, stage, "交接", value, member)
            if stage in REVIEW:
                self.flow(t, "integrate", stage, "复核", "候选 " + t["candidate"][:12] + " · " + t["title"], member)
            elif stage == "ui":
                self.flow(t, "handoff", stage, "签收", t["done"]["handoff"]["text"], member)
            elif stage == "tech":
                self.flow(t, "approve", stage, "通过", t["done"]["approve"]["text"], member)
            elif not directive and not sources and not ctx.get("role_deliveries"):
                self.flow(t, "lead", stage, "派发", t["title"], member)
        target = role or stage
        template = t.get("templates", {}).get(target, {})
        ctx["role_skill"] = skills.briefing(skills.for_role(target,template))
        query = " ".join(str(v) for v in (question, directive, t.get("goal"), t.get("title"), *t.get("items", [])) if v)
        ctx.update(learning.recall(self.db, target, "" if peer else member, query))
        ctx["node_template"] = prof.instructions(t, role or stage, tool)
        seat = "chat" if stage == "chat" else "change" if stage in ("impact", "art") and not paired else tool
        # Keep the chat seat free for a single non-recursive consultation.
        if side:
            seat = "side"
        run = uuid.uuid4().hex
        self.db.execute(
            """INSERT INTO runs(id,task,stage,rev,base,tool,seat,status,queued,input)
                        VALUES(?,?,?,?,?,?,?,'queued',?,?)""",
            (run, t["id"], stage, t["rev"], t["base"], tool, seat, int(time.time()), encode(ctx)),
        )
        return run

    def consult(self, run, target, question):
        """The coordinator routes a bounded question through the normal chat seat."""
        with self.tx():
            t = self.get(run["task"])
            side = run["stage"] == "chat"
            stage = json.loads(run["input"])["role"] if side else run["stage"]
            require(self.current_call(t, run) and stage != target
                    and (target in TOOLS or (side and target in prof.GUIDES)
                         or any(x["id"] == target for x in t.get("extra", []))))
            require(not any(m.get("parentRun") == run["id"] for m in t["messages"]))
            tool = assigned(t, target)[0]
            require(tool in self.available)
            member = target + "." + tool
            child = self.queue(t, "chat", target, clean(question, 360), tool, peer=stage)
            t["messages"].append(dict(id=child, group=child, meeting=True, parallel=False,
                peer=stage, parentRun=run["id"], role=target, member=member, rev=t["rev"],
                speaker=prof.config(self.db)["people"][member], question=question))
            self.log(t, "节点补问 · " + stage + " → " + target, child)
            return child

    def current_call(self, t, run):
        side = (run["stage"] == "chat" and run["seat"] == "side"
                and any(m["id"] == run["id"] and m.get("side") for m in t["messages"]))
        return (run["rev"] == t["rev"] and run["base"] == t["base"]
                and (side or run["stage"] in allowed(t)) and self.on_baseline(run["base"])
                and self.db.execute("SELECT status FROM runs WHERE id=?", (run["id"],)).fetchone()[0] == "running")

    def continue_call(self, run, child, pid):
        with self.tx():
            t = self.get(run["task"])
            require(self.current_call(t, run))
            self.db.execute("UPDATE runs SET pid=? WHERE id=?", (pid, run["id"]))
            self.log(t, ("已补充上下文 · " if child else "自动重试 · ") + run["stage"], child)

    def schedule(self, t):
        if not t["auto"]:
            return
        for step in allowed(t):
            if (
                automatic(step)
                and not self.live(t["id"], step)
                and step not in t["problems"]
                and step not in t.get("batch", {})
            ):
                if set(assigned(t, step)) <= self.available:
                    self.launch(t, step)
                else:
                    t["problems"][step] = "未找到所选工具，请调整节点成员。"

    def split_scope(self, base, request, goal):
        key = "T-" + str(int(fingerprint(request)[:12], 16))
        return plan(self.root, base, key, goal)

    def create(self, p, *, local=True):
        preset = p.get("developmentTemplate", "default")
        setting = plugins.default_mode(self.db) if local and preset == "default" else None
        if setting:
            require(p.get("projectMode", setting) == setting, "项目默认配置已变化，请重新确认")
            preset = setting["id"]
        plugin = None if preset == "default" else plugins.resolve(self.db, preset, p.get("templateDigest"))
        godot = bool(plugin and plugin["scope"] == "godot")
        policy = self.policy()
        require(p.get("flow") == policy["version"])
        n = self.db.execute("SELECT COUNT(*) FROM tasks WHERE id!=?", (prof.TEAM,)).fetchone()[0] + 1
        base = head(self.root)
        if p.get("request", "").startswith("delegate:"):
            require(p["base"] == base, "主机代码已变化，请先同步版本")
        paths = {k: p.get(k) for k in DEVELOPMENT}
        if "goal" in p:
            goal = clean(p["goal"])
            require(not any(k in p for k in DEVELOPMENT))
            require(isinstance(p.get("picks", {}), dict))
            if p.get("picks") and any(p["picks"].values()):
                require(p.get("base") == base, "项目提交已变化，请重新选择文件")
            # Both hosts derive the same file scope without accepting remote paths.
            lane = p.get("ownedLane")
            key = "T-" + str(n)
            if lane:
                require(lane in DEVELOPMENT and p["request"].startswith("delegate:"))
                paths = self.split_scope(base, p["request"], goal)
            else:
                paths = plan(self.root, base, key, goal, p.get("picks"), godot=godot)
            p = dict(p, title=goal.splitlines()[0][:60], items=p.get("items") or [goal[:300]])
        require(
            all(
                isinstance(v, list) and 1 <= len(v) <= 10 and all(isinstance(i, str) for i in v)
                for v in paths.values()
            ),
            "每个分支选择 1–10 个文件",
        )
        validate_paths(paths["core"], paths["ui"])
        before = source(self.root, base, paths["core"] + paths["ui"])

        t = dict(
            id="T-" + str(n),
            title=clean(p.get("title"), 120),
            items=checks(p.get("items")),
            flow=policy["version"],
            mode=policy["mode"],
            base=base,
            paths=paths,
            before=before,
            done={},
            draft=None,
            problems={},
            messages=[],
            candidate="",
            opinions={},
            round=0,
            rev=1,
            auto=p.get("auto") is True,
            carry=None,
            feedback="",
            agents=self.defaults(),
            templates=prof.config(self.db)["templates"],
            extra=prof.config(self.db).get("extra", []),
            goal=p.get("goal", "").strip(),
            batch={},
            choices={},
        )
        if p.get("ownedLane"):
            require("goal" in p and p["request"].startswith("delegate:"))
            t.update(ownedLane=p["ownedLane"], delegation=p["request"], partner=p["partner"])
        if p.get("autoOnEnable") is True:
            t["resumeAuto"] = True
        platform = None if godot else skills.infer_platform(t["goal"])
        if platform:
            for node, chosen in (("ui", platform), ("design", skills.PLATFORM[platform])):
                if t["templates"][node] == prof.template(node):
                    t["templates"][node]["skill"] = chosen
        if plugin:
            if preset.startswith("mode:"):
                # Specialize deliverables without discarding project or platform skills.
                skills_by_node = {k: v["skill"] for k,v in t["templates"].items() if v.get("skill")}
                plugin = dict(plugin, nodes={k: dict(v) for k,v in plugin["nodes"].items()})
            plugins.apply(t, plugin)
            if preset.startswith("mode:"):
                t["developmentTemplate"] = preset
                for k, skill in skills_by_node.items():
                    t["templates"][k].setdefault("skill", skill)
        if setting and setting["review"] != "project":
            t["mode"] = setting["review"]
        self.schedule(t)
        self.log(t, "超级节点已登记需求", dict(items=t["items"], base=base, flow=t["flow"]))
        return t["id"]

    def project_chat(self):
        row = self.db.execute("SELECT data FROM tasks WHERE id=?", (prof.TEAM,)).fetchone()
        t = json.loads(row[0]) if row else dict(
            id=prof.TEAM, title="项目讨论", base=head(self.root), rev=1, seq=0, items=[], done={},
            draft=None, problems={}, messages=[], before={}, auto=False, candidate="", opinions={}
        )
        settings = prof.config(self.db)
        return dict(t, agents=self.defaults(), templates=settings["templates"], extra=settings.get("extra", []))

    def dispatch_project(self):
        with self.lock:
            return self.db.execute("SELECT value FROM delegation_identity WHERE singleton=1").fetchone()[0]

    def dispatch_status(self, request):
        with self.lock:
            row = self.db.execute("SELECT result FROM requests WHERE id=?", (request,)).fetchone()
            if not row:
                return dict(id="", state="unknown", reason="未查到回执，请在主机核对后再决定")
            t = self.get(json.loads(row[0]))
            receipt = t["done"].get("release", {}).get("receipt", {})
            active = self.db.execute("SELECT status FROM runs WHERE task=? AND ended IS NULL",
                                     (t["id"],)).fetchall()
            statuses = {r[0] for r in active}
            if "unknown" in statuses or receipt.get("state") in ("unknown", "unverified"):
                state, reason = "unknown", "执行结果待核对"
            elif t["problems"] or "paused" in statuses or receipt.get("state") == "failed":
                state, reason = "blocked", "请打开需求处理异常"
            elif receipt.get("state") in ("checking", "waiting"):
                state, reason = "running", "正在等待发布回执"
            elif "release" in t["done"]:
                state, reason = "done", "已记录交付决定"
            elif t.get("ownedLane") == "ui" and "ui" in t["done"]:
                state, reason = "review", "界面已交付，回到本机核对合并"
            elif t.get("choices") or set(allowed(t)) & {"approve", "release", "integrate", "qa", "review"}:
                state, reason = "review", "打开需求查看交付物"
            elif active or t["auto"]:
                state, reason = "running", "执行中" if "running" in statuses else "已进入主机队列"
            else:
                state, reason = "blocked", "请在主机查看当前进度"
            return dict(id=t["id"], state=state, reason=reason)

    def check_evidence(self, t):
        if not t["candidate"] or not self.db.execute(
                "SELECT 1 FROM sqlite_master WHERE type='table' AND name='local_checks'").fetchone():
            return None
        for row in self.db.execute("SELECT data FROM local_checks ORDER BY rowid DESC"):
            check = json.loads(row[0])
            if all(check.get(k) == v for k, v in dict(task=t["id"], rev=t["rev"],
                    base=t["base"], candidate=t["candidate"]).items()):
                return {k: check[k] for k in ("status", "exitCode", "sourceSha256", "updated") if k in check}

    def dispatch_delivery(self, request):
        with self.lock:
            status = self.dispatch_status(request)
            require(status["id"], "尚未收到交付")
            t = self.get(status["id"])
            require(self.on_baseline(t["base"]) and not t["draft"], "基线或需求已变化")
            done = t["done"]
            docs = {k: done[k]["text"] for k in ("pm", "design", "tech") if k in done}
            files = {}
            patch = done.get("integrate", {}).get("patch", "")
            if t.get("ownedLane") == "ui" and "ui" in done:
                files = done["ui"]["files"]
                patch = checked_diff(t["before"], files)
            report = dict(id=t["id"], base=t["base"], rev=t["rev"], seq=t["seq"],
                          docs=docs, patch=patch, files=files, candidate=t["candidate"],
                          check=self.check_evidence(t), requestDigest=fingerprint(request), goalDigest=fingerprint(t["goal"]))
            require(len(encode(report).encode()) < 1500000, "交付较大，请在远程项目查看")
            return report

    def combine(self, p):
        # Import data only. Validate exact local paths and reconstruct the patch locally.
        request = p["request"]
        prior = self.dispatch_status(request)
        require(prior["id"], "未找到本机分工")
        t = self.get(prior["id"])
        report = p["report"]
        require(t.get("ownedLane") == "core" and t["delegation"] == request and
                p["partner"] == t["partner"] and isinstance(report, dict) and
                t["base"] == report.get("base") and self.on_baseline(t["base"]) and
                t["rev"] == report.get("rev") == 1 and not t["draft"] and
                report.get("requestDigest") == fingerprint(request) and
                fingerprint(t["goal"]) == report.get("goalDigest"), "版本或分工已变化")
        stamp = report_stamp(report)
        if t.get("imported") == stamp and t["candidate"]:
            return t
        require("handoff" in t["done"] and "core" in t["done"] and "ui" not in t["done"]
                and not self.live(t["id"], "ui"), "请先完成本机核心开发和界面交接")
        files = report.get("files")
        ctx = snapshot(t, "ui")
        result = output_for("ui", encode(dict(files=files, summary="远程界面交付")), ctx)
        require(checked_diff(t["before"], files) == report.get("patch"), "界面差异不一致")
        t["done"]["ui"] = result
        t["imported"] = stamp
        self.flow(t, "ui", "integrate", "远程交付", result["text"])
        self.edit(t, dict(op="integrate"), False)
        self.schedule(t)
        return t

    def change(self, p, execute, *, delegated=False, remote=False, assessment=None):
        op = p.get("op")
        request = clean(p.get("request"), 80)
        require(delegated == request.startswith("delegate:"), "委派回执标识不可复用")
        # Bind a retry to its original command, including task revision and member.
        # Keep the two-column receipt format readable by earlier app versions.
        canonical = json.dumps(p, sort_keys=True, separators=(",", ":"), allow_nan=False)
        digest = hashlib.sha256(canonical.encode()).hexdigest()
        with self.tx():
            prior = self.db.execute("""SELECT result,digest FROM requests
                LEFT JOIN request_payloads USING(id) WHERE id=?""", (request,)).fetchone()
            if prior:
                require(prior["digest"], "旧版请求已处理，请核对任务记录，不要重复提交")
                require(prior["digest"] == digest, "同一请求的内容已变化，请核对原操作结果")
                return json.loads(prior["result"])
            require(execute or not p.get("auto"), "请在本机明确开启执行")
            if execute and op in ("agents", "assign", "addRole") and p.get("tools"):
                require(isinstance(p["tools"], list) and all(
                    isinstance(tool, str) and tool in self.available for tool in p["tools"]
                ), "请先安装所选工具并重新检测")
            if op == "learn":
                role, src = clean(p.get("role"), 50), clean(p.get("source"), 40)
                scope = self.get(src) if src != prof.TEAM else prof.config(self.db)
                require(role in prof.GUIDES or role in scope.get("templates", {}))
                member, kind = p.get("member",""), p.get("kind","practice")
                require(not remote and isinstance(member,str) and (not member or
                        member in prof.config(self.db)["people"] and member.startswith(role+".")))
                conflicts = []
                if assessment is not None:
                    snapshot_ids, conflicts = assessment
                    require(snapshot_ids == {x["id"] for x in learning.approved(self.db,role,member)},
                            "知识库已更新，请重新检查")
                require(learning.suggest(self.db, role, clean(p.get("text"),1200),src,
                                         member=member, kind=kind, manual=True, conflicts=conflicts),
                        "请检查字数、敏感信息或已归档记录。每个角色或成员最多 30 条。")
                result = "learn"
            elif op == "learnReview":
                require(not remote and learning.decide(self.db,p.get("key"),p.get("action"),p.get("previous")), "记录或冲突已变化，请刷新后核对")
                result = "learnReview"
            elif op == "assign" and p.get("id") is None:
                self.assign(None,p)
                result = "assign"
            elif op == "retireRole":
                require(p.get("id") is None, "停用只适用于项目默认流程，已有需求保留原角色。")
                prof.retire_role(self.db, clean(p.get("step"), 50))
                result = "retireRole"
            elif op == "addRole":
                tools = team(dict(step="lead", tools=p.get("tools")))[1]
                row, spec = prof.add_role(self.db, p.get("role"), tools,p.get("skill"))
                result = row["id"]
                if p.get("id"):
                    t = self.get(clean(p["id"], 30))
                    before = row["before"]
                    require(t["id"] != prof.TEAM and t["seq"] == p.get("seq") and t["rev"] == p.get("rev")
                            and before not in t["done"] and not self.live(t["id"], before)
                            and before not in t.get("batch", {}) and before not in t["opinions"]
                            and not t.get("draft") and not t["auto"],
                            "该步骤已启动或处于自动模式，请仅应用于后续需求。")
                    # Older tasks can include advisors that are no longer project defaults.
                    prof.check_slot(t.get("extra", []), row["title"])
                    t.setdefault("extra", []).append(row)
                    t.setdefault("templates", {})[result] = spec
                    t.setdefault("agents", {})[result] = tools
                    self.log(t, "增加角色 · " + row["title"])
            elif op == "rename":
                prof.rename(self.db, p.get("member"), p.get("name"))
                result = "rename"
            elif op == "duty":
                require(p.get("id") is None, "成员职责适用于整个项目。")
                prof.set_duty(self.db, p.get("member"), p.get("duty"), p.get("previous"), p.get("addressed"))
                result = "duty"
            elif op == "template" and p.get("id") is None:
                prof.patch_template(self.db, None, p.get("step"), p.get("template"), self.root, head(self.root))
                result = "template"
            elif op == "create":
                require(not execute or not p.get("autoOnEnable"), "已开启执行，请直接选择是否自动领取")
                if delegated:
                    p = dict(p, flow=self.policy()["version"])
                result = self.create(p, local=not (remote or delegated))
            elif op == "policy":
                words = clean(p.get("text"), 240)
                mode = parse_policy(words)
                current = self.policy()
                require(mode != current["mode"] and p.get("flow") == current["version"])
                require(
                    p.get("trial") == fingerprint([words, current["version"], dry_run(mode)]),
                    "请先试跑本次规则",
                )
                self.db.execute("INSERT INTO policy VALUES(?,?,?)", (current["version"] + 1, mode, words))
                self.db.execute("UPDATE workflow_default SET review=? WHERE singleton=1", (mode,))
                result = "policy"
            elif op == "agents" and p.get("id") is None:
                step, names = team(p, prof.config(self.db)["templates"])
                self.db.execute("INSERT OR REPLACE INTO agents VALUES(?,?)", (step, encode(names)))
                result = "agents"
            else:
                if p.get("id") == prof.TEAM:
                    require(op in ("ask", "stop", "resume", "reconcile"))
                    t = self.project_chat()
                else:
                    t = self.get(clean(p.get("id"), 30))
                require(
                    t["rev"] == p.get("rev") and (op == "ask" or t["seq"] == p.get("seq")),
                    "任务已更新，请核对最新版本",
                )
                if t["id"] != prof.TEAM:
                    t.setdefault("templates", {k: prof.template(k) for k in prof.GUIDES})
                self.edit(t, p, execute, local=not (remote or delegated))
                if execute:
                    self.schedule(t)
                self.db.execute("UPDATE tasks SET data=? WHERE id=?", (encode(t), t["id"]))
                result = t["id"]
            self.db.execute("INSERT INTO requests VALUES(?,?)", (request, encode(result)))
            self.db.execute("INSERT INTO request_payloads VALUES(?,?)", (request, digest))
            return result

    def assign(self, t, p):
        node = p.get("step")
        templates = (t or prof.config(self.db))["templates"]
        require(isinstance(node,str) and node in templates and (p.get("skill") or p.get("tools")))
        if p.get("skill"):
            spec = dict(templates[node],skill=p["skill"])
            if t:
                self.edit(t,dict(op="template",step=node,template=spec),False)
            else:
                prof.patch_template(self.db,None,node,spec,self.root,head(self.root))
        if p.get("tools"):
            _, tools = team(p, templates)
            if t:
                self.edit(t,dict(op="agents",step=node,tools=tools),False)
            else:
                self.db.execute("INSERT OR REPLACE INTO agents VALUES(?,?)", (node, encode(tools)))

    def edit(self, t, p, execute, *, local=True):
        op, step = p.get("op"), p.get("step")
        if step is not None:
            require(isinstance(step, str))
        done, key = t["done"], t["id"]
        options = allowed(t)
        if op in ("ask", "run") and "addressed" in p:
            # Resolve and pin display names in the same transaction as queueing.
            recipients = prof.recipients(t, p)
            people = prof.config(self.db)["people"]
            require(p["addressed"] == [people[m] for m in recipients],
                    "成员名字已变更，请重新确认收件人")
        if op == "assign":
            self.assign(t,p)
        elif op == "auto":
            require(execute or (t.get("resumeAuto") and p.get("auto") is False))
            t.pop("resumeAuto", None)
            t["auto"] = p.get("auto") is True
            if not t["auto"]:
                self.db.execute(
                    "UPDATE runs SET status='paused' WHERE task=? AND status='queued' AND stage!='chat'",
                    (key,),
                )
            else:
                self.db.execute(
                    "UPDATE runs SET status='queued' WHERE task=? AND status='paused' AND stage!='chat'",
                    (key,),
                )
            self.log(t, "已允许自动领取" if t["auto"] else "暂停新领取，运行中任务继续")
        elif op == "ask":
            members = prof.recipients(t, p)
            require(execute, "请先开启调用")
            question = clean(p.get("text"), 900)
            group = uuid.uuid4().hex
            independent = p.get("parallel") is True
            side = p.get("side") is True
            if side:
                require(not independent and len(members) == 1 and p.get("confirmed") is True,
                        "请确认一位成员承接临时任务")
            if independent:
                require(2 <= len(members) <= len(SUPPORTED) and len({m.split(".")[0] for m in members}) == 1,
                        "并行征询需要同一节点的两至三名不同成员")
            addressed = {m.split(".")[0] for m in members}
            if local and len(addressed) == 1:
                mention = re.match(r"^[@＠]([\w-]+)\s*", question)
                name = prof.config(self.db)["people"][members[0]]
                personal = len(members) == 1 and mention and prof.name_key(mention[1]) == prof.name_key(name)
                learning.observe(self.db, next(iter(addressed)), question[mention.end():] if mention else question,
                                 key, members[0] if personal else "")
            for member in members:
                role, tool = member.split(".")
                require(tool in self.available, "未找到所选成员的工具")
                run = self.queue(t, "chat", role, question, tool, side=side)
                if independent:
                    self.db.execute("UPDATE runs SET seat=? WHERE id=?", (tool, run))
                t["messages"].append(
                    dict(
                        group=uuid.uuid4().hex if independent else group,
                        parallel=independent, side=side,
                        meeting=len(members) > 1,
                        role=role,
                        member=member,
                        speaker=prof.config(self.db)["people"][member],
                        question=question,
                        id=run,
                        rev=t["rev"],
                    )
                )
            self.log(t, "超级节点并行征询" if independent else
                     "超级节点召集讨论" if len(members) > 1 else "超级节点代问", members)
        elif op == "run":
            require(execute and step in options and (step in TOOLS or step.startswith("role_")) and not self.live(key, step))
            names, directive = assigned(t, step), None
            if any(k in p for k in ("members", "addressed", "directive")):
                require("addressed" in p and "members" in p, "请确认派发成员")
                require(all(m.split(".")[0] == step for m in recipients), "每次只能派发给一个节点")
                directive = clean(p.get("directive"), 900)
                names = [m.split(".")[1] for m in recipients]
            require(set(names) <= self.available, "请先选择已安装的工具")
            require(step not in t["opinions"])
            require(not t.get("choices", {}).get(step), "请先选用候选结果或重试未完成的工具")
            t["problems"].pop(step, None)
            self.launch(t, step, names, directive)
            self.log(t, "等待席位 · " + step)
        elif op == "template":
            require(not self.live(key, step) and step not in t.get("batch", {}) and step not in (t["draft"] or {}))
            prof.patch_template(self.db, t, step, p.get("template"), self.root, t["base"])
            self.log(t, "调整节点模板 · " + step)
        elif op == "agents":
            step, names = team(p, t.get("templates", prof.GUIDES))
            require(
                not self.live(key, step)
                and step not in done
                and step not in t["opinions"]
                and step not in (t["draft"] or {})
                and step not in t.get("batch", {}),
                "该节点已有运行或结果，无法调整工具",
            )
            t["agents"] = {**{k: [v] for k, v in TOOLS.items()}, **t.get("agents", {}), step: names}
            self.log(t, "调整节点工具 · " + step, names)
        elif op == "choose":
            batch = t.get("batch", {}).get(step, {})
            entry = next((c for c in t.get("choices", {}).get(step, []) if c["id"] == p.get("run")), None)
            require(entry and step in options and not self.live(key, step), "候选尚未全部返回或已失效")
            r = self.db.execute(
                "SELECT * FROM runs WHERE id=? AND task=? AND stage=? AND status='returned'",
                (entry["id"], key, step),
            ).fetchone()
            require(r and batch.get(r["tool"]) == r["id"], "候选尚未全部返回或已失效")
            result = json.loads(r["result"])
            require(
                fingerprint(result) == entry["hash"]
                and r["base"] == t["base"]
                and self.on_baseline(t["base"])
                and (r["rev"] == t["rev"] or (step == "core" and r["id"] in t.get("carried", [])))
                and (step not in REVIEW or json.loads(r["input"])["candidate"] == t["candidate"]),
                "候选已过期，请重新运行",
            )
            self.accept(t, step, r["rev"], result)
            t["batch"].pop(step, None)
            t["choices"].pop(step, None)
            self.log(t, "已选用候选 · " + step + " · " + r["tool"], r["id"])
        elif op == "retry":
            batch = t.get("batch", {}).get(step, {})
            tool = p.get("tool")
            require(execute and step in options and isinstance(tool, str) and tool in batch)
            old = self.db.execute("SELECT status FROM runs WHERE id=?", (batch[tool],)).fetchone()
            require(tool in self.available, "未找到所选工具")
            require(old and old["status"] in UNFINISHED, "仅可重试未成功的工具")
            t["choices"].pop(step, None)
            t["problems"].pop(step, None)
            batch[tool] = self.queue(t, step, tool=tool)
            self.log(t, "重试 · " + step + " · " + tool, batch[tool])
        elif op == "approve":
            require("approve" in options)
            done["approve"] = {"text": "r" + str(t["rev"]) + " 已批准"}
            for step in ("pm", "design"):
                self.flow(t, step, "approve", "评审通过", done[step]["text"])
            self.log(t, "用户批准方案，未授权发布", t["items"])
        elif op == "revise":
            require("approve" in options and not self.live(key, "design"))
            new = checks(p.get("items"))
            self.log(t, "退回修改", dict(items=t["items"], done=done))
            t.update(rev=t["rev"] + 1, items=new, feedback=clean(p.get("text")), done={}, problems={})
            t.update(batch={}, choices={})
            self.log(t, "修订需求，重新准备方案", new)
        elif op == "proposal":
            require("tech" in done and not t["draft"] and not t["candidate"])
            t["draft"] = {"text": clean(p.get("text")), "items": checks(p.get("items"))}
            self.log(t, "变更待核对，当前版本继续", t["draft"])
        elif op in ("defer", "adopt"):
            draft = t["draft"]
            require(
                draft and not self.live(key, "impact") and not self.live(key, "art"),
                "先等变更核对返回或取消核对",
            )
            if op == "adopt":
                require("impact" in draft and "art" in draft)
                keep = draft["impact"]["compatible"] and p.get("keep") is True
                require(
                    all(r["stage"] in (("chat", "core") if keep else ("chat",)) for r in self.live(key)),
                    "请先停止受影响的旧工作并核实返回",
                )
                self.log(t, "存档旧方案与交付记录", dict(items=t["items"], done=done))
                t["carry"] = next((r["id"] for r in self.live(key, "core")), None) if keep else None
                siblings = t.get("batch", {}).get("core", {})
                t["carried"] = [r["id"] for r in self.live(key, "core")] + list(siblings.values()) if keep else []
                t["rev"] += 1
                t["items"] = draft["items"]
                invalidate(
                    t, ["ui", "handoff", "integrate", "qa", "review"] + ([] if keep else ["core", "tech"])
                )
                done.update(
                    pm={"text": done["pm"]["text"] + "\n\n用户批准的修订\n" + draft["text"]},
                    design=draft["art"],
                    approve={"text": "批准修订方案"},
                )
                t["feedback"] = ""
                t["rework"] = {k: v for k, v in t.get("rework", {}).items() if keep and k == "core"}
                self.log(
                    t, "批准修订，界面重新交接" + ("，核准复用核心" if keep else "，重新核对接口"), draft
                )
            else:
                self.log(t, "搁置提案，保留当前版本", draft)
            t["draft"] = None
            invalidate(t, ["impact", "art"])
        elif op == "integrate":
            require(
                "integrate" in options and head(self.root) == t["base"],
                "前置未完成、存在提案或 Git 基线已变更",
            )
            after = {k: v for lane in DEVELOPMENT for k, v in done[lane]["files"].items()}
            patch = checked_diff(t["before"], after)
            require(patch, "没有可集成变更")
            t["round"] += 1
            t["candidate"] = fingerprint([t["base"], t["rev"], t["round"], patch])
            done["integrate"] = {"text": "c" + str(t["round"]), "patch": patch}
            for lane in DEVELOPMENT:
                self.flow(t, lane, "integrate", "集成", done[lane]["text"])
            self.log(t, "已组装候选 " + done["integrate"]["text"], t["candidate"])
        elif op in ("pass", "reject"):
            require(self.on_baseline(t["base"]), "Git 基线已改变")
            require(
                step in REVIEW
                and step in options
                and t["candidate"]
                and t["candidate"] == p.get("candidate")
            )
            require(not self.live(key, step) and (op == "reject" or not t.get("choices", {}).get(step)), "请先完成复核并选择候选")
            evidence = dict(
                text=clean(p.get("text")), candidate=t["candidate"], reviewer=clean(p.get("reviewer"), 80)
            )
            if op == "pass":
                if t.get("ownedLane"):
                    require((self.check_evidence(t) or {}).get("status") == "passed",
                            "请先在本机验证本次合并候选")
                other = "qa" if step == "review" else "review"
                require(
                    prof.name_key(done.get(other, {}).get("reviewer", "")) != prof.name_key(evidence["reviewer"]),
                    f"{prof.GUIDES[other][0]}已有同名复核人。请由另一位复核人提供独立证据。",
                )
                done[step] = evidence
                self.flow(t, step, "release", "验收通过", evidence["text"])
                self.log(t, "登记人工复核通过 · " + step, evidence)
            else:
                lane = p.get("lane")
                require(lane in DEVELOPMENT and all(r["stage"] == "chat" for r in self.live(key)))
                if local:
                    learning.observe(self.db, lane, clean(p.get("instruction")),key)
                self.flow(t, step, lane, "退回", clean(p.get("instruction")))
                self.log(t, "退回 " + lane, dict(evidence=evidence, done=done))
                t.setdefault("rework", {})[lane] = dict(
                    files=done[lane]["files"],
                    candidate=t["candidate"],
                    feedback=clean(p.get("instruction")),
                )
                if lane == "ui" and t.get("ownedLane") == "core":
                    # Explicit rework happens on the owner after the remote lane has settled.
                    t["ownedLane"] = "rework"
                invalidate(t, [lane, "integrate", "qa", "review"])
        elif op == "decision":
            if t.get("ownedLane"):
                require((self.check_evidence(t) or {}).get("status") == "passed",
                        "请先在本机验证本次合并候选")
            require(
                "release" in options
                and p.get("candidate") == t["candidate"]
                and head(self.root) == t["base"]
            )
            prof.check_workflow(self.root, t["base"], t["templates"]["release"])
            done["release"] = {"text": clean(p.get("text"), 300)}
            done["release"]["handoff"] = prof.handoff(t)
            self.flow(t, "release", "lead", "决定已记录", done["release"]["text"])
            self.log(t, "记录用户决定，未触发发布", done["release"])
        elif op in ("stop", "reconcile", "resume", "resumeInterrupted"):
            r = self.db.execute(
                "SELECT * FROM runs WHERE id=? AND task=?", (clean(p.get("run"), 40), key)
            ).fetchone()
            require(r)
            state = r["status"]
            if op == "resumeInterrupted":
                require(execute and p.get("confirmed") is True, "请开启调用并确认旧进程已结束")
                self._restart_member(t, r)
                return
            if op == "reconcile":
                require(state == "unknown" and p.get("confirmed") is True)
                state = "cancelled"
            elif op == "resume":
                require(execute and state == "paused")
                if r["stage"] == "chat":
                    prior = {x["id"] for x in self.live(key, "chat") if x["status"] == "paused"}
                    current = next(m for m in t["messages"] if m["id"] == r["id"])
                    for m in t["messages"]:
                        if m == current:
                            break
                        same = m["group"] == current["group"] or (
                            not current.get("meeting")
                            and not m.get("meeting")
                            and m.get("member") == current.get("member")
                            and m["role"] == current["role"]
                            and m["rev"] == current["rev"]
                        )
                        require(
                            not same or m["id"] not in prior, "请先恢复或取消同一讨论中尚未处理的前序发言"
                        )
                state = "queued"
            else:
                require(state in ("queued", "paused", "running", "reserved"))
                waiting = state == "reserved" and self._end_wait(r["id"], "cancelled")
                state = "stopping" if state in ACTIVE and not waiting else "cancelled"
            self.db.execute(
                "UPDATE runs SET status=?,ended=? WHERE id=?",
                (state, int(time.time()) if state == "cancelled" else None, r["id"]),
            )
            if state == "cancelled" and r["stage"] != "chat":
                t["problems"][r["stage"]] = "已取消，等待明确重试"
                if t.get("batch", {}).get(r["stage"], {}).get(r["tool"]) == r["id"]:
                    self.settle(t, r["stage"])
            self.log(t, "处置执行记录 · " + state, r["id"])
        else:
            raise ValueError("未知操作")

    def reserve(self, *, resource_wait=False):
        with self.lock:
            # Skip idle writes, but never act on a read made before BEGIN IMMEDIATE.
            # Another connection may reserve, pause or cancel the row in between.
            eligible = """ FROM runs WHERE status='queued' AND seat NOT IN
                (SELECT seat FROM runs WHERE status IN ('reserved','running','stopping','unknown'))
                ORDER BY rowid LIMIT 1"""
            if not self.db.execute("SELECT 1" + eligible).fetchone():
                return None
            with self.tx():
                item = self.db.execute("SELECT *" + eligible).fetchone()
                if not item:
                    return None
                t = self.get(item["task"])
                item = dict(item)
                if item["stage"] == "chat":
                    ctx = json.loads(item["input"])
                    ctx.update(chat_history(t, item["id"]))
                    item["input"] = encode(ctx)
                self.db.execute(
                    "UPDATE runs SET status='reserved',input=? WHERE id=?", (item["input"], item["id"])
                )
                if resource_wait:
                    item["attempt"] = self._wait_for_resource(item["id"])
                    item["retried"] = bool(self.db.execute(
                        "SELECT 1 FROM dispatch_attempts WHERE run=? AND state='busy'", (item["id"],)
                    ).fetchone())
                self.log(t, "已领取，等待启动记录 · " + item["stage"], item["id"])
                return dict(item)

    def on_baseline(self, base):
        try:
            return head(self.root) == base
        except (ValueError, OSError, TimeoutError):
            return False

    def started(self, run, pid):
        with self.tx():
            r = self.db.execute("SELECT * FROM runs WHERE id=?", (run,)).fetchone()
            require(r and r["status"] == "reserved")
            self.db.execute(
                "UPDATE runs SET status='running',pid=?,started=? WHERE id=?", (pid, int(time.time()), run)
            )
            self.db.execute("UPDATE dispatch_attempts SET state='started' WHERE run=? AND state='dispatching'", (run,))
            task = self.get(r["task"])
            if r["stage"] != "chat" and task["rev"] == r["rev"]:
                stage = r["stage"]
                activity = {
                    "pm": "正在梳理需求和验收条件", "design": "正在准备交互稿和视觉预览",
                    "tech": "正在制定接口契约", "handoff": "正在核对交接材料",
                    "core": "正在实现核心功能", "ui": "正在实现界面",
                    "qa": "正在核对质量要求", "review": "正在复核设计",
                    "impact": "正在评估变更影响", "art": "正在修订交互稿",
                }.get(stage, "正在处理任务")
                self.flow(task, stage, "lead", "执行中", activity + " · " + task["title"], stage + "." + r["tool"])
            self.log(task, "已启动 · " + r["tool"] + " · " + r["stage"], run)

    def finish(self, run, text="", session="", error=""):
        with self.tx():
            r = self.db.execute("SELECT * FROM runs WHERE id=?", (run,)).fetchone()
            if not r or r["status"] not in ("running", "reserved", "stopping"):
                return False
            self._end_wait(run, "aborted")
            t = self.get(r["task"])
            stage = r["stage"]
            ctx = json.loads(r["input"])
            state = "returned"
            result = {}
            member = t.get("batch", {}).get(stage, {}).get(r["tool"]) == run
            kept = stage == "core" and (t["carry"] == run or run in t.get("carried", []))
            if r["status"] == "stopping":
                state = "cancelled"
            elif error or r["status"] != "running":
                state = "failed"
            elif stage != "chat" and not self.on_baseline(r["base"]):
                state = "stale"
                t["problems"][stage] = "Git 基线发生变化，结果已隔离。请恢复原提交或建立新需求。"
            elif stage != "chat" and (
                stage not in allowed(t)
                or r["base"] != t["base"]
                or (r["rev"] != t["rev"] and not kept)
                or (stage in REVIEW and ctx["candidate"] != t["candidate"])
            ):
                state = "stale"
            else:
                try:
                    result = output_for(stage, text, ctx)
                    if stage in DEVELOPMENT and all(
                        t["before"][k] == v for k, v in result["files"].items()
                    ):
                        raise StageOutputError("文件已全部还原至原始基线，请核对返工要求并保留有效改动后重试。")
                except StageOutputError as exc:
                    error = str(exc)
                    state = "failed"
                except (ValueError, TypeError, KeyError, AttributeError, RecursionError):
                    error = "无法校验工具输出，请核对本阶段的输出要求后重试。"
                    state = "failed"
            if state == "returned":
                if stage == "chat":
                    for msg in t["messages"]:
                        if msg["id"] == run:
                            msg["answer"] = result["text"]
                elif not member:
                    self.accept(t, stage, r["rev"], result)
                # A sibling's result waits in runs until all have settled and the user chooses.
            elif state != "stale" and stage != "chat":
                result = {}
                t["problems"][stage] = error or "已取消"
            self.db.execute(
                "UPDATE runs SET status=?,ended=?,session=?,result=? WHERE id=?",
                (state, int(time.time()), session, encode(result), run),
            )
            if member:
                self.settle(t, stage)
            if state == "returned":
                if stage == "chat":
                    msg = next(m for m in t["messages"] if m["id"] == run)
                    label = "答复" if msg.get("peer") else "临时交付" if msg.get("side") else "回复"
                    self.flow(t, msg["role"], msg.get("peer", "lead"), label,
                              result["text"], msg.get("member"))
                else:
                    self.flow(t, stage, "lead", "候选返回" if member else "已返回", result["text"], stage + "." + r["tool"])
            elif stage == "chat":
                msg = next(m for m in t["messages"] if m["id"] == run)
                if state == "failed":
                    msg["error"] = error or "本次未收到有效回复，请检查成员工具后重试。"
                if msg.get("side"):
                    self.flow(t, msg["role"], "lead", "临时任务中断", error or "已停止", msg["member"])
                if msg.get("peer"):
                    self.flow(t, msg["role"], msg["peer"], "补问中断", error or "已停止", msg["member"])
            elif stage != "chat" and state in ("failed", "cancelled") and r["rev"] == t["rev"]:
                self.flow(t, stage, "lead", "失败" if state == "failed" else "已停止",
                          t["problems"].get(stage) or "本次执行已停止", stage + "." + r["tool"])
            self.schedule(t)
            self.log(
                t,
                {
                    "returned": "已返回",
                    "failed": "调用失败",
                    "cancelled": "已取消",
                    "stale": "过期，已隔离",
                }[state]
                + " · "
                + stage
                + " · r"
                + str(r["rev"]),
                {"id": run, "error": error},
            )
            return state

    def call_plan(self, enabled, tasks=None):
        """Read-only preview of work affected by restarting this local project."""
        with self.lock:
            rows = self.db.execute(
                "SELECT id,task,stage,status,started,rev,base,tool FROM runs WHERE ended IS NULL ORDER BY rowid"
            ).fetchall()
            by_task = {}
            for row in rows:
                by_task.setdefault(row["task"], []).append(row)
            jobs = []
            baseline = None
            if tasks is None:
                tasks = (json.loads(row[0]) for row in self.db.execute("SELECT data FROM tasks ORDER BY rowid"))
            for t in tasks:
                runs = by_task.get(t["id"], [])
                affected = []
                if enabled:
                    affected = [r for r in runs if r["status"] in ("queued", "running", "reserved", "stopping")]
                    steps = [r["stage"] for r in affected]
                else:
                    if not t.get("resumeAuto") or "release" in t["done"] or any(r["status"] == "unknown" for r in runs):
                        continue
                    if baseline is None:
                        try:
                            baseline = head(self.root)
                        except (ValueError, OSError, TimeoutError):
                            baseline = ""
                    if t["base"] != baseline:
                        continue
                    steps = []
                    for step in allowed(t):
                        if not automatic(step) or step in t["problems"]:
                            continue
                        prior = [r for r in runs if r["stage"] == step]
                        if prior:
                            paused = [r for r in prior if r["status"] == "paused" and r["started"] is None
                                      and r["rev"] == t["rev"] and r["base"] == baseline
                                      and r["tool"] in self.available]
                            if not paused:
                                continue
                            affected.extend(paused)
                        elif step in t.get("batch", {}) or not set(assigned(t, step)) <= self.available:
                            continue
                        steps.append(step)
                if steps:
                    names = {k: v[0] for k, v in prof.GUIDES.items()}
                    names.update({x["id"]: x["title"] for x in t.get("extra", [])})
                    # Paused jobs retain their original seats, even if assignments changed.
                    members = [(r["stage"], r["tool"]) for r in affected]
                    reserved = {step for step, _ in members}
                    members.extend((step, tool) for step in steps if step not in reserved for tool in assigned(t, step))
                    roles = "、".join(dict.fromkeys(names.get(k, "团队讨论") for k in steps))
                    jobs.append(dict(id=t["id"], rev=t["rev"], title=t.get("title", "团队讨论")[:96],
                                     roles=roles, tools=sorted({tool for _, tool in members}),
                                     version=fingerprint([t["base"], t["seq"], members, [r["id"] for r in affected]])))
            return dict(count=len(jobs), jobs=jobs)

    def summary(self):
        """Only counts cross project windows. Cache until the next transaction."""
        with self.lock:
            if getattr(self, "_count_version", None) != self.version:
                counts = dict(self.db.execute(
                    "SELECT status,COUNT(*) FROM runs WHERE ended IS NULL GROUP BY status"
                ).fetchall())
                total = waiting = publishing = 0
                busy = {r[0] for r in self.db.execute(
                    "SELECT DISTINCT task FROM runs WHERE ended IS NULL AND stage!='chat'"
                )}
                for row in self.db.execute("SELECT id,data FROM tasks WHERE id!=?", (prof.TEAM,)):
                    total += 1
                    task = json.loads(row["data"])
                    receipt = task["done"].get("release", {}).get("receipt", {})
                    if receipt.get("state") in ("failed", "unknown", "unverified"):
                        waiting += 1
                    elif receipt.get("state") in ("waiting", "checking"):
                        publishing += 1
                    elif ("release" not in task["done"] and
                            (row["id"] not in busy or task["problems"] or task.get("choices"))):
                        waiting += 1
                self._counts = dict(
                    total=total, waiting=waiting, queued=counts.get("queued", 0),
                    running=publishing + sum(counts.get(k, 0) for k in ("running", "reserved", "stopping")),
                    paused=counts.get("paused", 0) + counts.get("unknown", 0),
                )
                self._count_version = self.version
            return dict(self._counts)

    def view(self, *, local_files=False):
        with self.lock:
            tasks = []
            settings = prof.config(self.db)
            discussion = dict(id=prof.TEAM, rev=1, seq=0, messages=[])
            for row in self.db.execute("SELECT data FROM tasks ORDER BY rowid DESC"):
                t = json.loads(row[0])
                if t["id"] == prof.TEAM:
                    discussion = {k: t[k] for k in ("id", "rev", "seq", "messages", "flows") if k in t}
                    continue
                t["ready"] = allowed(t)
                t["templates"] = {**{k: prof.template(k) for k in prof.GUIDES}, **t.get("templates", {})}
                t.pop("before")
                for private in ("delegation", "partner", "imported"):
                    t.pop(private, None)
                t["agents"] = {**{k: [TOOLS.get(k, "claude")] for k in prof.GUIDES}, **t.get("agents", {})}
                t["choices"] = {
                    k: [dict(id=c["id"], tool=c["tool"], text=c["text"]) for c in v]
                    for k, v in t.get("choices", {}).items()
                }
                t["rework"] = {
                    k: dict(candidate=v["candidate"], feedback=v["feedback"])
                    for k, v in t.get("rework", {}).items()
                }
                for key in DEVELOPMENT:
                    if key in t["done"]:
                        files = t["done"][key].pop("files", None)
                        if local_files and files:
                            # Only accepted text snapshots. Never resolve paths against the checkout.
                            t["done"][key]["attachments"] = files
                t["events"] = []
                for e in self.db.execute(
                    "SELECT * FROM events WHERE task=? ORDER BY seq DESC LIMIT 100", (t["id"],)
                ):
                    event = dict(e)
                    info = json.loads(event.pop("detail"))
                    if isinstance(info, dict):
                        evidence = info.get("evidence", info)
                        event["note"] = evidence.get("text") or "\n".join(info.get("items", []))
                        event["reviewer"] = evidence.get("reviewer")
                        event["candidate"] = evidence.get("candidate") or info.get("handoff", {}).get("candidate")
                        if info.get("done"):
                            event["hasDocuments"] = True
                        archived = info.get("done", {}).get("integrate")
                        if archived:
                            event["archived"] = archived["text"]
                    t["events"].append(event)
                tasks.append(t)
            if local_files and any(t.get("candidate") for t in tasks) and self.db.execute(
                "SELECT 1 FROM sqlite_master WHERE type='table' AND name='local_checks'"
            ).fetchone():
                # Check runs are append-only and serialized. Revisit the mutable tail,
                # not every historical source bundle and log on every UI refresh.
                cursor, index = getattr(self, "_candidate_checks", (0, {}))
                keys = ("task", "rev", "base", "candidate")
                fields = keys + ("status", "commands", "exitCode", "sourceSha256", "updated")
                for rowid, data in self.db.execute(
                    "SELECT rowid,data FROM local_checks WHERE rowid>=? ORDER BY rowid", (cursor,)
                ):
                    check = json.loads(data)
                    cursor = rowid if check.get("status") == "running" else rowid + 1
                    if check.get("candidate"):
                        key = tuple(check.get(k) for k in keys)
                        index[key] = {k: check[k] for k in fields if k in check}
                self._candidate_checks = cursor, index
                for t in tasks:
                    key = (t["id"], t["rev"], t["base"], t["candidate"])
                    if key in index:
                        t["candidateCheck"] = dict(index[key])
            runs = [
                dict(r)
                for r in self.db.execute("""SELECT id,task,rev,stage,tool,seat,status,queued,
                started,ended,session,pid,(status='unknown' AND result IS ?) AS canResume
                FROM runs WHERE ended IS NULL OR id IN
                (SELECT id FROM runs ORDER BY rowid DESC LIMIT 150) ORDER BY rowid DESC""",
                (encode({"interrupted": True}),))
            ]
            return dict(
                project=self.root.name,
                learning=learning.items(self.db),
                skills=skills.catalog(),
                defaults=self.defaults(),
                extra=settings.get("extra", []),
                retired=settings.get("retired", []),
                people=settings["people"], templates=settings["templates"], discussion=discussion,
                duties=settings.get("duties", {}),
                available=sorted(self.available),
                tasks=tasks,
                policy=self.policy(),
                runs=runs,
                version=self.version,
            )

    def archived_documents(self, seq):
        with self.lock:
            row = self.db.execute("SELECT task,rev,detail FROM events WHERE seq=?", (seq,)).fetchone()
            require(row)
            info = json.loads(row["detail"])
            require(isinstance(info, dict))
            done = info.get("done", {})
            require(done)
            return dict(task=row["task"], rev=row["rev"],
                        documents={k: v["text"] for k,v in done.items() if v.get("text") and k != "approve"},
                        patch=done.get("integrate", {}).get("patch"))

    def archived_patch(self, seq):
        with self.lock:
            e = self.db.execute("SELECT detail FROM events WHERE seq=?", (seq,)).fetchone()
            require(e)
            return json.loads(e[0])["done"]["integrate"]["patch"]

    def trial(self, words):
        with self.lock:
            words = clean(words, 240)
            mode = parse_policy(words)
            order = dry_run(mode)
            version = self.policy()["version"]
            return dict(
                mode=mode,
                order=order,
                graph=dependencies(mode),
                flow=version,
                trial=fingerprint([words, version, order]),
            )
