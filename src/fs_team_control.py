"""Project-local setup, capability checks and coordinator proposals."""

import secrets
import shutil
import threading
import uuid
import time

import fs_team_github as github
import fs_team_intent as intent
import fs_team_learning as learning
import fs_team_knowledge as knowledge
import fs_team_profiles as prof
import fs_team_skills as skills
from fs_team_store import allowed, clean, encode, fingerprint, require
from fs_team_worker import PROVIDERS, Transport, head, tool_message

SPECIAL = {
    "detectTools",
    "learnEngine",
    "intent",
    "initialize",
    "actionsCheck",
    "actionsEnable",
    "learnModel",
    "mobileApprovalGrant",
    "mobileApprovalRevoke",
    "shareStart",
    "shareAdd",
    "shareDrop",
    "shareStop",
}
REMOTE = {
    "intent",
    "initialize",
    "rolePreview",
    "ask",
    "auto",
    "run",
    "create",
    "stop",
    "choose",
    "retry",
    "agents",
    "assign",
    "template",
    "workflows",
    "trial",
    "resume",
}


def remote_allowed(p, allow_run=False):
    if not isinstance(p, dict) or p.get("op") not in REMOTE or p.get("picks") or p.get("autoOnEnable"):
        return False
    if not allow_run and (
        p.get("auto") or p["op"] not in {"create", "intent", "initialize", "trial", "workflows"}
    ):
        return False
    if p["op"] == "create":
        return "goal" in p and not ({"core", "ui"} & set(p))
    if p["op"] in ("intent", "rolePreview"):
        return not p.get("tool")
    if p["op"] in ("assign", "template", "agents"):
        return bool(p.get("id"))
    return True


class Control:
    def __init__(self, host):
        self.host = host
        self.store = host.store
        self.github = github.Actions(self.store.root)
        self.invitations = {}
        self.mobile_session = None
        self.approval = None
        self.share_pool = False
        self.allow_run = False
        self.expires = 0
        self.engines = {}
        self.worker = None
        self.guard = threading.RLock()
        self.git_lock = threading.Lock()
        self.pending = None

    def remote(self, token):
        with self.guard:
            if time.monotonic() >= self.expires:
                self.invitations.clear()
                self.approval = self.mobile_session = None
                self.allow_run = False
            return any(secrets.compare_digest(token, "Bearer " + value) for value in self.invitations.values())

    def _mobile_active(self):
        return (self.mobile_session and self.allow_run and len(self.invitations) == 1
                and not self.host.closed.is_set() and time.monotonic() < self.expires)

    def approval_view(self, remote):
        # Caller holds guard, then store.lock. Nonces never enter the event log.
        if not self._mobile_active():
            return {}
        info = {} if remote else dict(mobileApprovalAvailable=True, mobileApprovalSession=self.mobile_session)
        if self.approval:
            ticket, deadline = self.approval
            task = self.store.get(ticket["id"])
            if (time.monotonic() >= deadline or time.time() >= ticket["until"]
                    or task["seq"] != ticket["seq"] or task["rev"] != ticket["rev"]):
                self.approval = None
            else:
                info["mobileApproval"] = dict(ticket)
        return info

    def _approval_task(self, payload):
        task = self.store.get(clean(payload.get("id"), 30))
        require(payload.get("confirmed") is True and all(type(payload.get(k)) is int and
                payload[k] == task[k] for k in ("rev", "seq")) and "approve" in allowed(task)
                and self.store.on_baseline(task["base"]), "请重新核对当前方案和 Git 版本")
        return task

    def _manage_approval(self, payload):
        with self.guard, self.store.lock:
            require(self._mobile_active(), "请先连接一台已获执行权限的移动设备")
            if payload["op"] == "mobileApprovalRevoke":
                require(self.approval and self.approval[0]["nonce"] == payload.get("nonce"),
                        "授权已变化，请刷新")
                self.approval = None
                return {}
            require(payload.get("session") == self.mobile_session, "移动连接已变化，请重新确认")
            task = self._approval_task(payload)
            now = time.monotonic()
            deadline = min(self.expires, now + 300)
            require(deadline > now, "移动连接授权已过期")
            ticket = dict(id=task["id"], rev=task["rev"], seq=task["seq"],
                          until=int(time.time() + deadline - now), nonce=secrets.token_urlsafe(24))
            self.approval = (ticket, deadline)
            self.mobile_session = secrets.token_urlsafe(24)  # no replay of the grant request
            return dict(mobileApproval=ticket.copy())

    def approve_mobile(self, payload, token):
        # A separate command, never an expansion of the normal remote allowlist.
        with self.guard, self.store.lock:
            require(self.remote(token) and self._mobile_active() and self.approval,
                    "请在主机重新授权本次方案评审")
            ticket, deadline = self.approval
            require(all(ticket[k] == payload.get(k) for k in ("id", "rev", "seq", "nonce")),
                    "方案或授权已变化，请刷新")
            request = clean(payload.get("request"), 80)
            s = self.store
            with s.tx():
                t = self._approval_task(payload)
                require(not s.db.execute("SELECT 1 FROM requests WHERE id=?", (request,)).fetchone(),
                        "该请求已处理，请核对记录")
                require(self._mobile_active() and time.monotonic() < deadline and time.time() < ticket["until"],
                        "方案授权已过期，请在主机重新授权")
                # Reuse the local approval transition with a fixed command, never forward user fields.
                execute = self.host.transport is not None
                s.edit(t, {"op": "approve"}, execute)
                if execute:
                    s.schedule(t)
                s.log(t, "移动端一次性批准方案，未授权发布", dict(rev=t["rev"], seq=ticket["seq"]))
                s.db.execute("INSERT INTO requests VALUES(?,?)", (request, encode(t["id"])))
                s.db.execute("INSERT INTO request_payloads VALUES(?,?)", (request, fingerprint(payload)))
            self.approval = None
            self.host.wake.set()
            return dict(id=t["id"])

    def release(self):
        with self.store.lock:
            return prof.config(self.store.db)["templates"]["release"]

    def initialize(self, remote):
        s = self.store
        sample = getattr(self.host, "preview", None) == "sample"
        with s.lock:
            cfg = prof.config(s.db)
            defaults = s.defaults()
            spec = cfg["templates"]["release"]
        online = not remote and not sample and spec.get("kind") == "git"
        repo = github.local_repo(s.root) if online else ""
        base = head(s.root)
        flows = prof.workflows(s.root, base) if online else []
        checks = [dict(name="Git", status="ready", message="本机提交 " + base[:8])]
        labels = PROVIDERS
        found = {k for k in labels if sample or shutil.which(k)}
        roster = []
        for role, t in cfg["templates"].items():
            skill = skills.for_role(role, t)
            roster.append(
                dict(
                    role=prof.GUIDES[role][0] if role in prof.GUIDES else t["name"],
                    skill=skills.SKILLS[skill]["name"],
                    workers="、".join(labels[x] for x in defaults[role]),
                )
            )
        missing = [labels[x] for x in labels if x not in found and any(x in v for v in defaults.values())]
        checks.append(
            dict(
                name="执行成员",
                status="blocked" if missing else "ready",
                message="未找到 " + "、".join(missing)
                if missing
                else "离线模拟"
                if sample
                else "本机已安装所选工具，登录状态在执行时验证",
            )
        )
        checks.append(
            dict(
                name="调用",
                status="ready" if self.host.transport else "skipped",
                message="离线模拟，不调用模型" if sample else "已开启" if self.host.transport else "已关闭，可先登记需求",
            )
        )
        if online:
            msg = (
                "未找到有效的 GitHub origin"
                if not repo
                else (
                    "请先安装 GitHub CLI"
                    if not shutil.which("gh")
                    else "未发现已提交的工作流"
                    if not flows
                    else "缺少选定工作流"
                    if spec.get("target") and spec["target"] not in flows
                    else ""
                )
            )
            checks.append(
                dict(
                    name="GitHub Actions",
                    status="blocked" if msg else "ready",
                    message=msg or f"本地发现 {len(flows)} 个工作流，可检查线上状态",
                )
            )
        else:
            checks.append(
                dict(
                    name="GitHub Actions",
                    status="skipped",
                    message="仅在主机检查" if remote else "离线示例或非 Git 发布",
                )
            )
        return dict(
            project=s.root.name,
            checks=checks,
            git=online,
            repo=repo,
            target=spec.get("target", ""),
            workflows=flows,
            skills=roster,
        )

    def infer(self, p, ctx):
        tool = p.get("tool")
        h = self.host
        require(h.planning.acquire(blocking=False), "已有提炼任务，请稍后再试")
        try:
            with self.store.lock:
                require(
                    h.transport
                    and tool in self.store.available
                    and getattr(h, "preview", "") != "sample",
                    "请先开启可用工具或选择本地模式",
                )
                self.store.version = secrets.token_hex(16)
            try:
                text, _ = h.transport.call(tool, "chat", ctx, uuid.uuid4().hex, lambda _: None, h.closed)
            except Exception as err:
                raise ValueError(tool_message(tool, err)) from None
            require(isinstance(text, str) and len(text) <= 4000, "模型返回无效")
            return text.strip()
        finally:
            h.planning.release()

    def memory(self, p):
        check = p["op"] == "learn"
        role, member = clean(p.get("role"),50), p.get("member","")
        tool = p.get("tool","local")
        query = clean(p.get("text"),1200) if check else clean(p.get("query"),320)
        require(learning._safe(query), "请移除敏感信息、链接和命令")
        with self.store.lock:
            if check and self.store.db.execute("SELECT 1 FROM requests WHERE id=?",
                                               (clean(p.get("request"),80),)).fetchone():
                return None
            require(isinstance(member,str) and (not member or
                    member in prof.config(self.store.db)["people"] and member.startswith(role+".")))
            rows = learning.approved(self.store.db, role, member)
            if tool != "local":
                require(isinstance(tool,str) and tool in self.store.available and self.host.transport
                        and (not member or member == role+"."+tool), "请开启对应成员的调用")
        if tool != "local":
            try:
                ids = knowledge.judge(self.infer, tool, query, rows, check)
            except ValueError as exc:
                raise ValueError("Agent 检索未完成，请重试或选择仅本机") from exc
            if check:
                return {x["id"] for x in rows}, ids
            hits = [dict(id=i) for i in ids]
        else:
            scores = knowledge.local_scores(query, rows)
            hits = [dict(id=x["id"],score=score) for x,score in zip(rows,scores) if score >= .4]
            hits.sort(key=lambda x: -x["score"])
        return dict(hits=hits,engine=tool)

    def inspect_new(self, known):
        # Serialize optional background extraction. Never feed in a chat history or other projects.
        with self.store.lock:
            if self.worker and self.worker.is_alive():
                return
            for item in reversed(learning.items(self.store.db)):
                role = item["role"]
                if item["kind"] != "practice" or item["id"] in known or item["status"] != "pending" or not self.engines.get(role):
                    continue
                tool = self.engines[role]

                def run():
                    try:
                        reply = self.command(dict(op="learnModel", key=item["id"], tool=tool))
                    except ValueError:
                        return  # Keep the locally extracted proposal on failure.
                    with self.store.tx():
                        if (
                            self.host.closed.is_set()
                            or self.engines.get(role) != tool
                            or not any(x["id"] == item["id"] and x["status"] == "pending"
                                       for x in learning.items(self.store.db))
                        ):
                            return
                        learning.suggest(self.store.db, role, reply["text"], item["source"])

                self.worker = threading.Thread(target=run, daemon=True)
                self.worker.start()
                return

    def command(self, p, remote=False):
        op = p["op"]
        h = self.host
        if remote:
            require(remote_allowed(p, self.allow_run), "仅限本机项目负责人")
        if op in ("mobileApprovalGrant", "mobileApprovalRevoke"):
            require(not remote and getattr(h, "preview", "") == "project", "仅允许本机项目负责人操作")
            return self._manage_approval(p)
        if op == "detectTools":
            require(not remote and getattr(h, "preview", "") == "project", "仅限本机项目检测工具")
            bins = Transport().bins
            with self.store.lock:
                if isinstance(h.transport, Transport):
                    h.transport.bins = bins
                self.store.available = {k for k, path in bins.items() if path}
                self.store.version = uuid.uuid4().hex
                return dict(available=sorted(self.store.available))
        if op in ("shareStart", "shareStop", "shareAdd", "shareDrop"):
            require(getattr(h, "preview", "") == "project", "仅允许托管本机项目")
            with self.guard:
                if op == "shareStop":
                    self.mobile_session = self.approval = None
                    self.invitations.clear()
                    self.allow_run = False
                    self.expires = 0
                    return {}
                # Secondary invitations inherit scope and absolute expiry. Only
                # a fresh hosting grant can change either and revokes the group.
                key = p.get("grantID", uuid.uuid4().hex if op == "shareStart" else "")
                require(isinstance(key, str) and 1 <= len(key) <= 64, "邀请标识无效")
                if op == "shareDrop":
                    if key in self.invitations:
                        self.mobile_session = self.approval = None
                    self.invitations.pop(key, None)
                    if not self.invitations:
                        self.allow_run = False
                        self.expires = 0
                    return {}
                if op == "shareStart":
                    self.invitations.clear()
                    self.share_pool = p.get("sharePool") is True and not p.get("mobile")
                    self.allow_run = p.get("allowRun") is True
                    self.expires = time.monotonic() + 8 * 3600
                else:
                    require(self.invitations and time.monotonic() < self.expires, "请先重新授权托管")
                    require("allowRun" not in p, "追加邀请不能修改权限")
                    require(key not in self.invitations and len(self.invitations) < 8, "请先撤销不再使用的邀请")
                self.approval = None
                self.mobile_session = (secrets.token_urlsafe(24) if op == "shareStart" and p.get("mobile") is True
                                       and self.allow_run else None)
                self.invitations[key] = secrets.token_urlsafe(32)
                return dict(token=self.invitations[key])
        if op == "initialize":
            return self.initialize(remote)
        if op == "intent":
            return intent.draft(
                self.store,
                p,
                bool(h.transport and (not remote or self.allow_run)),
                (lambda ctx: self.infer(p, ctx)) if p.get("tool") else None,
                remote=remote,
                sample=getattr(h, "preview", "") == "sample",
            )
        if op == "learnEngine":
            role, tool = p.get("role"), p.get("tool")
            with self.store.tx():
                require(isinstance(role, str) and role in prof.config(self.store.db)["templates"])
                require(
                    tool == ""
                    or (
                        tool in self.store.available
                        and h.transport
                        and getattr(h, "preview", "") != "sample"
                    ),
                    "当前执行工具不可用",
                )
                if tool:
                    self.engines[role] = tool
                else:
                    self.engines.pop(role, None)
            return {}
        if op == "learnModel":
            with self.store.lock:
                item = next(
                    (
                        x
                        for x in learning.items(self.store.db)
                        if x["kind"] == "practice" and x["id"] == p.get("key") and x["status"] == "pending"
                    ),
                    None,
                )
            require(item, "请从待确认经验选择")
            result = self.infer(
                p,
                dict(
                    role="实践提炼",
                    description=item["text"],
                    question="保留否定和适用条件，提炼一条可验证做法。只返回一句中文，最多160字。",
                ),
            )
            require(0 < len(result) <= 160, "提炼结果过长，试试本地编辑")
            return dict(text=result)
        require(getattr(h, "preview", "") != "sample", "离线示例不连接 GitHub")
        with self.git_lock:
            spec = self.release()
            require(spec.get("kind") == "git", "当前项目没有选用 Git CI/CD")
            if op == "actionsCheck":
                self.pending = spec
                return self.github.check(spec["target"])
            require(op == "actionsEnable" and self.pending == spec, "发布配置已变，请重新核对")
            return self.github.enable(p.get("token"))
