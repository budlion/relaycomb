"""Dedicated local team workbench. No route in the viewer accepts work commands."""

import argparse
import contextlib
import fcntl
import hashlib
import http.server
import json
import os
from pathlib import Path
import secrets
import threading
import time
import uuid
import webbrowser
from fs_team_verify import Checks
from fs_team_release import Releases
from fs_team_control import Control, SPECIAL, remote_allowed

from fs_sync import config_dir
from fs_team_resources import snapshot, register_project, portfolio, price, set_priority, control as resource_control
from fs_team_store import Store, clean, encode, require, report_stamp
from fs_team_worker import Transport, ToolFailure, TOOLS, git, head, tool_message
from fs_team_scope import catalog
from fs_team_worker import MODEL_TIMEOUT, RETRY_DELAY, transient_failure
from fs_team_redaction import redact
from fs_team_skills import suggest
from fs_team_roles import preview as preview_role
import fs_team_plugins as plugins
from fs_team_profiles import workflows

UI = Path(__file__).resolve().parents[1] / "ui" / "team"
ASSETS = {
    "/plugins.js": ("plugins.js", "text/javascript"),
    "/plugins.css": ("plugins.css", "text/css"),
    "/release.js": ("release.js", "text/javascript"),
    "/relaycomb-release.yml": ("relaycomb-release.yml", "text/plain"),
    # Synthetic examples only. HTML is text until rendered in a sandboxed frame.
    "/examples/requirement.md": ("examples/requirement.md", "text/plain"),
    "/examples/review.pdf": ("examples/review.pdf", "application/pdf"),
    "/examples/shelf.png": ("examples/shelf.png", "image/png"),
    "/examples/page.html": ("examples/page.html", "text/plain"),
    "/examples/report.html": ("examples/report.html", "text/plain"),
    "/lanes.js": ("lanes.js", "text/javascript"),
    "/workspace.js": ("workspace.js", "text/javascript"),
    "/review-insights.js": ("review-insights.js", "text/javascript"),
    "/workspace.css": ("workspace.css", "text/css"),
    "/viewer.js": ("viewer.js", "text/javascript"),
    "/viewer.css": ("viewer.css", "text/css"),
    "/preferences.js": ("preferences.js", "text/javascript"),
    "/preferences.css": ("preferences.css", "text/css"),
    "/delivery.js": ("delivery.js", "text/javascript"),
    "/delivery.css": ("delivery.css", "text/css"),
    "/marked.esm.js": ("marked.esm.js", "text/javascript"),
    "/Marked-LICENSE.txt": ("Marked-LICENSE.txt", "text/plain"),
    "/ask.css": ("ask.css", "text/css"),
    "/ask.js": ("ask.js", "text/javascript"),
    "/ask-data.js": ("ask-data.js", "text/javascript"),
    "/setup.css": ("setup.css", "text/css"),
    "/setup.js": ("setup.js", "text/javascript"),
    "/learning.css": ("learning.css", "text/css"),
    "/learning.js": ("learning.js", "text/javascript"),
    "/command.css": ("command.css", "text/css"),
    "/drafts.js": ("drafts.js", "text/javascript"),
    "/command.js": ("command.js", "text/javascript"),
    "/": ("page.html", "text/html"),
    "/directory.js": ("directory.js", "text/javascript"),
    "/client.js": ("client.js", "text/javascript"),
    "/graph.js": ("graph.js", "text/javascript"),
    "/graph.css": ("graph.css", "text/css"),
    "/app.css": ("app.css", "text/css"),
    "/studio.css": ("studio.css", "text/css"),
    "/brief.css": ("brief.css", "text/css"),
    "/brief.js": ("brief.js", "text/javascript"),
}


class Host:
    """Concurrency-limited scheduler. Holds one project lock until all owned processes have stopped."""

    def __init__(self, store, transport=None):
        self.store = store
        self.checks = Checks(store)
        self.releases = Releases(store)
        self.control = Control(self)
        self.transport = transport
        if isinstance(transport, Transport):
            register_project(store.root)
        if hasattr(transport, "bins"):
            store.available = {tool for tool, binary in transport.bins.items() if binary}
        self.events = {}
        self.activity = {}
        self.waiting = {}
        self.planning = threading.Lock()
        self.closed = threading.Event()
        self.wake = threading.Event()
        self.thread = threading.Thread(target=self.loop, daemon=True)

    def start(self):
        self.store.recover(execute=bool(self.transport))
        if getattr(self, "preview", "") == "project":
            self.releases.watch()
        if self.transport:
            self.thread.start()

    def close(self):
        self.closed.set()
        self.releases.close()
        self.checks.close()
        if self.control.worker:
            self.control.worker.join()
        self.wake.set()
        if self.thread.is_alive():
            self.thread.join()
        for stop, thread in list(self.events.values()):
            stop.set()
            thread.join()

    def peer_reply(self, run, target, question, stop):
        try:
            child = self.store.consult(run, target, question)
        except ValueError:
            raise ToolFailure("补问对象不可用或任务已变化，请检查节点成员后重试。") from None
        self.wake.set()
        end = time.monotonic() + MODEL_TIMEOUT + 60
        while not self.closed.is_set() and not stop.wait(.15) and time.monotonic() < end:
            with self.store.lock:
                row = self.store.db.execute("SELECT status,result FROM runs WHERE id=?", (child,)).fetchone()
                if row["status"] == "returned":
                    if not self.store.current_call(self.store.get(run["task"]), run):
                        raise ToolFailure("任务已变化，未继续使用旧答复。")
                    return child, json.loads(row["result"])["text"]
                if row["status"] not in ("running", "queued", "reserved"):
                    raise ToolFailure("节点补问未完成，请查看沟通记录后重试。")
        with self.store.lock:
            if any(r["id"] == child and r["status"] in ("queued", "reserved", "running")
                   for r in self.store.live(run["task"], "chat")):
                t = self.store.get(run["task"])
                self.store.change(dict(op="stop", id=t["id"], rev=t["rev"], seq=t["seq"],
                                       run=child, request=uuid.uuid4().hex), True)
        self.wake.set()
        raise ToolFailure("补问已停止或超时，可重试该节点。")

    def process(self, run, stop):
        key = run["id"]
        try:
            if run["stage"] != "chat" and not self.store.on_baseline(run["base"]):
                self.store.finish(key, error="Git 基线变化，未调用工具。请恢复原提交或建立新需求。")
                return
            if stop.is_set():
                if self.closed.is_set() and self.store.interrupt(key):
                    return
                self.store.finish(key, error="已停止")
                return
            def progress(label):
                # Ephemeral progress must not invalidate optimistic task revisions.
                with self.store.lock:
                    if label.startswith("资源排队"):
                        self.waiting[key] = label
                    trail = self.activity.setdefault(key, [])
                    if not trail or trail[-1] != label:
                        self.activity[key] = (trail + [label])[-4:]
                        self.store.version = secrets.token_hex(16)

            ctx = json.loads(run["input"])
            stage = run["stage"]
            side = stage == "chat" and ctx.get("side_task")
            if (side or stage in TOOLS or stage.startswith("role_")) and "peer_reply" not in ctx:
                with self.store.lock:
                    t = self.store.get(run["task"])
                    origin = ctx["role"] if side else stage
                    targets = t.get("agents", {}) if side else TOOLS
                    ctx["peer_roles"] = [k for k in targets if k != origin and (side or k not in ("art", "impact"))]
                    for x in t.get("extra", []):
                        if x["id"] != origin and x["id"] not in ctx["peer_roles"]:
                            ctx["peer_roles"].append(x["id"])
            attempt = run.get("attempt")
            def before_start():
                with self.store.lock:
                    waited = self.waiting.pop(key, None)
                    row = self.store.db.execute("SELECT status FROM runs WHERE id=?", (key,)).fetchone()
                    if not row or row[0] not in ("reserved", "running") or self.closed.is_set():
                        raise ToolFailure("任务已停止，未调用工具。")
                    if attempt:
                        try:
                            self.store.authorize_attempt(run, attempt)
                        except ValueError:
                            raise ToolFailure("排队期间任务、工具或 Git 基线变化，未调用工具。") from None
                    elif stage != "chat" and not self.store.on_baseline(run["base"]):
                        raise ToolFailure("排队期间 Git 基线变化，未调用工具。")
                if waited:
                    progress("已获得执行资源")

            retried = run.get("retried", False)

            def invoke(token, started):
                nonlocal retried, attempt
                def call(identifier, register):
                    return self.transport.call(run["tool"], stage, ctx, identifier, register, stop,
                        **({"progress": progress, "before_start": before_start} if isinstance(self.transport, Transport) else {}))
                try:
                    return call(token, started)
                except ToolFailure as error:
                    if str(error).startswith(("执行超过 ", "服务响应超时", "服务暂不可用", "无法连接服务")):
                        raise ToolFailure(str(error).split("，")[0] + "，结果未知。请先核实，重试可能重复计费。") from error
                    if stage == "chat" or retried or not attempt or token != key or not transient_failure(error):
                        raise
                    attempt = self.store.retry_unlaunched(key, attempt)
                    retried = True
                    reason = "系统繁忙，工具未启动"
                    progress(f"{reason}，{RETRY_DELAY} 秒后自动重试")
                    if stop.wait(RETRY_DELAY) or self.closed.is_set():
                        raise ToolFailure("已停止执行。")
                    progress("正在自动重试 · 1/1")
                    return call(uuid.uuid4().hex, started)

            text, session = invoke(key, lambda pid: self.store.started(key, pid))
            if ctx.get("peer_roles") and isinstance(text, str) and len(text) <= 1200:
                try:
                    ask = json.loads(text)
                except (ValueError, RecursionError):
                    ask = None
                if isinstance(ask, dict) and "ask_role" in ask:
                    target, question = ask["ask_role"], ask.get("question")
                    if (set(ask) != {"ask_role", "question"} or target not in ctx["peer_roles"]
                            or not isinstance(question, str) or not question.strip() or len(question) > 360
                            or redact(question) != question or "```" in question):
                        raise ToolFailure("补问格式无效，请指定其他节点并简要描述问题。")
                    progress("等待节点答复")
                    child, reply = self.peer_reply(run, target, question, stop)
                    ctx = ctx.copy()
                    ctx.pop("peer_roles")
                    ctx["peer_reply"] = dict(role=target, question=question, answer=reply)
                    progress("已收到答复，继续执行")
                    attempt = None  # Continuation of a started task must never be replayed as a wait.
                    text, session = invoke(uuid.uuid4().hex, lambda pid: self.store.continue_call(run, child, pid))
                    if isinstance(text, str) and text.lstrip().startswith("{") and '"ask_role"' in text[:100]:
                        raise ToolFailure("本轮已补问一次，仍需更多信息，请补充任务要求后重试。")
            self.store.finish(key, text, session)
        except Exception as err:
            if self.closed.is_set() and self.store.interrupt(key):
                return
            self.store.finish(key, error=tool_message(run["tool"], err))
        finally:
            with self.store.lock:
                self.activity.pop(key, None)
                self.waiting.pop(key, None)
            self.wake.set()

    def loop(self):
        while not self.closed.is_set():
            self.wake.clear()
            if self.closed.is_set():
                break
            for key, (stop, thread) in list(self.events.items()):
                if not thread.is_alive():
                    del self.events[key]
                    continue
                with self.store.lock:
                    if (
                        self.store.db.execute("SELECT status FROM runs WHERE id=?", (key,)).fetchone()[0]
                        in ("stopping", "cancelled")
                    ):
                        stop.set()
            while not self.closed.is_set():
                with self.store.lock:
                    run = self.store.reserve(resource_wait=isinstance(self.transport, Transport))
                    if not run:
                        break
                stop = threading.Event()
                thread = threading.Thread(target=self.process, args=(run, stop), daemon=True)
                self.events[run["id"]] = (stop, thread)
                thread.start()
            self.wake.wait(1)

    def dispatch_info(self, remote):
        if getattr(self, "preview", "") != "project":
            return {}
        if remote and (not self.control.allow_run or self.control.mobile_session):
            return {}
        try:
            base = head(self.store.root)
        except (ValueError, OSError):
            base = ""
        with self.store.lock:
            defaults = self.store.defaults()
            tools = defaults.get("pm", [])
            ready = bool(base and self.transport and tools and set(tools) <= self.store.available
                         and not self.closed.is_set())
            return dict(dispatchBase=base, dispatchProject=self.store.dispatch_project(), dispatchReady=ready,
                        dispatchSplit=ready and set(defaults["ui"]) <= self.store.available,
                        dispatchUI=", ".join(defaults["ui"]), dispatchCore=", ".join(defaults["core"]))

    def dispatch_progress(self, request):
        with self.store.lock:
            status = self.store.dispatch_status(request)
            if status["state"] == "running":
                for run in self.store.live(status["id"]):
                    if run["id"] in self.waiting:
                        status["reason"] = self.waiting[run["id"]]
                        break
            return status

    def delegate(self, p):
        # HTTP handler holds the invitation guard through the receipt transaction.
        info = self.dispatch_info(True)
        require(info and p.get("project") == info["dispatchProject"], "项目或主机授权已变化")
        key = p.get("key")
        require(isinstance(key, str) and len(key) == 36 and str(uuid.UUID(key)) == key,
                "无效的委派标识")
        request = "delegate:" + key
        if p["op"] == "delegateDelivery":
            report = self.store.dispatch_delivery(request)
            return dict(report, stamp=report_stamp(report))
        if p["op"] == "delegateStatus":
            return self.dispatch_progress(request)
        require(info["dispatchReady"], "请先在目标主机开启调用")
        command = dict(op="create", goal=clean(p.get("goal")), base=p.get("base"),
                       request=request, auto=True)
        if p.get("split") == "ui":
            require(info["dispatchSplit"], "目标界面开发工具不可用")
            command.update(ownedLane="ui", partner=info["dispatchProject"])
        task = self.store.change(command, True, delegated=True)
        self.wake.set()
        return dict(id=task)

    def local_lane(self, p):
        info = self.dispatch_info(False)
        key, project = p.get("key"), p.get("project")
        require(info and isinstance(key, str) and str(uuid.UUID(key)) == key and
                isinstance(project, str) and len(project) == 32 and project != info["dispatchProject"],
                "请核对分工与目标项目")
        request = "delegate:" + key
        if p["op"] == "coreStatus":
            return self.dispatch_progress(request)
        require(info["dispatchReady"], "请在本机开启调用")
        if p["op"] == "coreStart":
            with self.store.lock:
                require(set(self.store.defaults()["core"]) <= self.store.available, "本机核心工具不可用")
            command = dict(op="create", goal=clean(p.get("goal")), base=p.get("base"),
                           auto=True, request=request, partner=project, ownedLane="core")
            result = dict(id=self.store.change(command, True, delegated=True))
        else:
            report = p.get("report")
            require(isinstance(report, dict) and report.get("stamp") == report_stamp(
                {k:v for k,v in report.items() if k != "stamp"}), "请重新查看交付物")
            with self.store.tx():
                t = self.store.combine(dict(request=request, partner=project, report=report))
                result = dict(id=t["id"], candidate=t["candidate"])
        self.wake.set()
        return result

    def command(self, p, remote=False):
        require(isinstance(p,dict) and isinstance(p.get("op"),str))
        if p["op"] == "splitScope":
            require(not remote and getattr(self, "preview", "") == "project" and self.transport,
                    "请在本机项目开启调用")
            request = "delegate:" + str(uuid.UUID(p["key"]))
            base = head(self.store.root)
            return dict(base=base, paths=self.store.split_scope(base, request, clean(p.get("goal"))))
        if p["op"] in ("coreStart", "coreStatus", "coreCombine"):
            require(not remote, "仅限本机确认分工")
            return self.local_lane(p)
        if p["op"] in ("delegate", "delegateStatus", "delegateDelivery"):
            require(remote, "委派仅适用于已授权的远程连接")
            return self.delegate(p)
        if remote:
            require(remote_allowed(p, self.control.allow_run),"请在项目主机执行这项操作")
            require(p.get("developmentTemplate", "default") == "default", "请在项目主机选择模板")
        if p["op"] in ("pluginPreview", "pluginInstall", "pluginRemove", "pluginExport", "pluginDefault", "pluginHistory", "pluginRollback"):
            require(not remote and not self.closed.is_set(), "请在项目主机管理模板")
            return plugins.command(self.store, p)
        if p["op"] in ("releasePlan", "releaseStart", "releaseStatus", "releaseBundle"):
            require(not remote and getattr(self, "preview", "") == "project" and not self.closed.is_set(),
                    "仅本机项目负责人可执行")
            return self.releases.command(p)
        if p["op"] in ("planCheck", "startCheck", "stopCheck"):
            require(not remote and self.transport and getattr(self, "preview", "") != "sample"
                    and not self.closed.is_set(), "仅限本机项目开启调用后使用")
            return self.checks.command(p)
        if p["op"] in SPECIAL:
            return self.control.command(p,remote)
        if p.get("op") in ("catalog", "workflows"):
            root = self.store.root
            base = head(root)
            if p["op"] == "workflows":
                return dict(base=base, workflows=workflows(root, base))
            return dict(files=catalog(root, base, p.get("query", "")), base=base)
        if p.get("op") == "rolePreview":
            clean(p.get("text"), 1200)
            tool = p.get("tool")
            if not tool:
                role=preview_role(p.get("text"), None, None)
                return dict(role=role,suggested=suggest(role["title"]))
            require(self.planning.acquire(blocking=False), "已有角色解析进行中")
            try:
                with self.store.lock:
                    require(self.transport and tool in self.store.available
                            and getattr(self, "preview", "") != "sample", "请开启调用或使用本地提取")
                    self.store.version = secrets.token_hex(16)
                role=preview_role(p.get("text"), tool, self.transport, self.closed)
                return dict(role=role,suggested=suggest(role["title"]))
            finally:
                self.planning.release()
        assessment = None
        if p["op"] == "memorySearch" or (p["op"] == "learn" and p.get("tool","local") != "local"):
            require(not remote, "请在项目主机管理记忆")
            assessment = self.control.memory(p)
            if p["op"] == "memorySearch":
                return assessment
        if p.get("op") == "trial":
            return self.store.trial(p.get("text"))
        with self.store.lock:
            observe = not remote and self.control.engines and p["op"] in ("ask", "reject")
            if observe:
                from fs_team_learning import items
                known = {x["id"] for x in items(self.store.db)}
            result = self.store.change(p, self.transport is not None, remote=remote, assessment=assessment)
            if p["op"] == "stop":
                active = self.events.get(p["run"])
                if active:
                    active[0].set()
            if observe:
                self.control.inspect_new(known)
        self.wake.set()
        return dict(id=result)


class Handler(http.server.BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def setup(self):
        super().setup()
        self.connection.settimeout(10)

    def answer(self, status, data, mime="application/json"):
        body = encode(data).encode() if mime == "application/json" else data
        self.send_response(status)
        self.send_header("Cache-Control", "no-store")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header(
            "Content-Security-Policy",
            "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; object-src 'none'; frame-src 'self' blob:; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
        )
        self.send_header("Content-Type", mime + "; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def handle_request(self, write):
        s = self.server
        try:
            if self.headers.get_all("Host") != [s.authority]:
                return self.answer(403, {})
            if not write and self.path in ASSETS:
                name, mime = ASSETS[self.path]
                content = (UI / name).read_bytes()
                if self.path == "/":
                    content = content.replace(b"<!--symbols-->", (UI / "marks.svg").read_bytes())
                return self.answer(200, content, mime)
            token = self.headers.get("Authorization", "")
            if not token.isascii():
                return self.answer(403, {})
            remote = s.host.control.remote(token)
            owner = remote or secrets.compare_digest(token, "Bearer " + s.owner)
            if not owner and not secrets.compare_digest(token, "Bearer " + s.viewer):
                return self.answer(403, {})
            host = s.host
            private_drafts = owner and not remote and getattr(host, "preview", "") == "project"
            draft_route = self.path == "/drafts"
            if draft_route and not private_drafts:
                return self.answer(403, {})
            if write:
                if (
                    not owner
                    or (self.path != "/command" and not draft_route)
                    or self.headers.get_all("Origin") != ["http://" + s.authority]
                ):
                    return self.answer(403, {})
                if self.headers.get_content_type() != "application/json" or self.headers.get(
                    "Transfer-Encoding"
                ):
                    return self.answer(415, {})
                size = int(self.headers.get("Content-Length", "0"))
                if not 0 < size <= (2 * 1024 * 1024 if private_drafts else 65536):
                    return self.answer(413, {})
                payload = json.loads(self.rfile.read(size))
                if draft_route:
                    return self.answer(200, host.store.private_drafts(payload, write=True))
                if size > 65536 and (not isinstance(payload, dict) or payload.get("op") != "coreCombine"):
                    return self.answer(413, {})
                if isinstance(payload, dict) and payload.get("op") in ("dispatchGate", "dispatchPriority", "setRate"):
                    if remote or not isinstance(host.transport, Transport):
                        return self.answer(403, {})
                    if payload["op"] == "setRate":
                        require("rate" in payload)
                        price(payload["rate"])
                    elif payload["op"] == "dispatchPriority":
                        set_priority(payload.get("enabled"))
                    else:
                        resource_control(payload.get("scope"), payload.get("pause"))
                    return self.answer(200, {"ok": True})
                if remote:
                    with host.control.guard:
                        if not host.control.remote(token):
                            return self.answer(403, {})
                        if isinstance(payload, dict) and payload.get("op") == "mobileApprove":
                            result = host.control.approve_mobile(payload, token)
                        else:
                            result = host.command(payload, remote=True)
                    return self.answer(200, result)
                return self.answer(200, host.command(payload))
            if self.path.startswith("/verified/"):
                if not owner or remote:
                    return self.answer(403, {})
                from fs_team_parallel import bundle
                with host.store.lock:
                    record = host.checks.latest()
                require(record and self.path == "/verified/" + record["token"], "验证记录已变化")
                return self.answer(200, bundle(host.store.root, record), "application/zip")
            if self.path.startswith("/flow-log/"):
                if not owner or remote:
                    return self.answer(403, {})
                _, _, task, rev, before = self.path.split("/")
                return self.answer(200, host.store.flow_page(task, int(rev), int(before)))
            if self.path.startswith("/archive/"):
                if remote:
                    return self.answer(403, {})
                seq = int(self.path[len("/archive/") :])
                return self.answer(200, host.store.archived_documents(seq))
            if draft_route:
                return self.answer(200, host.store.private_drafts())
            if self.path == "/call-preview":
                if remote or not owner or getattr(host, "preview", "") != "project":
                    return self.answer(403, {})
                return self.answer(200, host.store.call_plan(bool(host.transport)))
            if self.path == "/summary":
                with host.store.lock:
                    summary = host.store.summary()
                    waiting = min(len(host.waiting), summary["running"])
                    summary["queued"] += waiting
                    summary["running"] -= waiting
                if owner and isinstance(host.transport, Transport):
                    with host.control.guard:
                        if remote and not host.control.remote(token):
                            return self.answer(403, {})
                        if not remote or host.control.share_pool:
                            summary["portfolio"] = portfolio(remote=remote)
                if owner:
                    with host.control.guard:
                        if remote and not host.control.remote(token):
                            return self.answer(403, {})
                        summary.update(host.dispatch_info(remote))
                return self.answer(200, summary)
            if self.path == "/state":
                resources = snapshot() if owner and not remote and isinstance(host.transport, Transport) else None
                with host.control.guard, host.store.lock:
                    if remote and not host.control.remote(token):
                        return self.answer(403, {})
                    approval = host.control.approval_view(remote) if owner else {}
                    version = host.store.version
                    if approval:
                        version += "-" + hashlib.sha256(encode(approval).encode()).hexdigest()[:16]
                    if resources:
                        version += "-" + hashlib.sha256(encode(resources).encode()).hexdigest()[:16]
                    if self.headers.get("If-None-Match") == version:
                        self.send_response(304)
                        self.end_headers()
                        return
                    result = host.store.view(local_files=owner and not remote)
                    result["version"] = version
                    result.update(approval)
                    if private_drafts:
                        result["dispatchProject"] = host.store.dispatch_project()
                    if resources:
                        result["resources"] = resources
                    for run in result["runs"]:
                        if run["id"] in host.waiting:
                            run["resourceWait"] = host.waiting[run["id"]]
                        if run["status"] == "running" and run["id"] in host.activity:
                            run["activity"] = host.activity[run["id"]]
                    if hasattr(host, "preview"):
                        result["preview"] = host.preview
                    if private_drafts:
                        result["draftStore"] = True
                    if owner and not remote:
                        result["workflowPlugins"] = plugins.catalog(host.store.db)
                        result["projectModes"] = plugins.mode_catalog()
                        result["projectMode"] = plugins.default_mode(host.store.db)
                        result["workflowHistory"] = plugins.history(host.store.db)
                        if result.get("preview") == "project" and not host.transport:
                            result["pendingCalls"] = host.store.call_plan(False, reversed(result["tasks"]))["count"]
                        result["engines"]=dict(host.control.engines)
                        result["localCheck"] = host.checks.latest()
                        if result["localCheck"]:
                            result["localCheck"].pop("parts", None)
                    if remote or not owner:
                        result.pop("learning",None)
                        result.pop("duties", None)
                    allow_run = owner and (not remote or host.control.allow_run)
                    result.update(writable=owner, remote=remote, allowRun=allow_run,
                                  execute=bool(host.transport and allow_run),
                                  queued=len(host.waiting) + host.store.db.execute("SELECT COUNT(*) FROM runs WHERE status='queued'").fetchone()[0])
                return self.answer(200, result)
            return self.answer(404, {})
        except (ValueError, TypeError, KeyError, RecursionError) as exc:
            self.answer(400, {"error": str(exc)[:200] if type(exc) is ValueError else "无效请求"})
        except (BrokenPipeError, ConnectionResetError):
            # A closing WebView can abandon an in-flight response.
            return
        except (OSError, RuntimeError):
            self.answer(500, {"error": "无法完成本地操作"})

    def do_GET(self):
        self.handle_request(False)

    def do_POST(self):
        self.handle_request(True)


def serve(host, port=0):
    server = http.server.ThreadingHTTPServer(("127.0.0.1", port), Handler)
    server.host = host
    server.authority = "127.0.0.1:" + str(server.server_port)
    server.owner = secrets.token_urlsafe(32)
    server.viewer = secrets.token_urlsafe(32)
    return server


@contextlib.contextmanager
def project_store(root):
    root = root.resolve()
    require(
        Path(os.fsdecode(git(root, "rev-parse", "--show-toplevel").rstrip(b"\n"))).resolve() == root,
        "请选择 Git 仓库根目录",
    )
    directory = config_dir() / "teams" / hashlib.sha256(os.fsencode(root)).hexdigest()
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    require(not directory.is_symlink())
    with os.fdopen(
        os.open(directory / "host.lock", os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600), "r+"
    ) as f:
        try:
            fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise ValueError("该项目已有工作台运行") from None
        store = Store(root, directory)
        try:
            yield store
        finally:
            store.db.close()


def main(args):
    parser = argparse.ArgumentParser(
        prog="relaycomb team", description="Local team workbench for a trusted Git project"
    )
    parser.add_argument("--project", type=Path, required=True)
    parser.add_argument(
        "--execute",
        action="store_true",
        help="Allow resource-queued calls to Claude Code, Codex and Antigravity, plus separately confirmed local checks with selected briefs and files. Charges may apply.",
    )
    parser.add_argument("--port", type=int, default=0)
    parser.add_argument(
        "--no-open", action="store_true", help="Print private local access URL instead of opening it"
    )
    parser.add_argument(
        "--viewer-url",
        action="store_true",
        help="Also print a separate private read-only URL for this machine",
    )
    opts = parser.parse_args(args)
    if not 0 <= opts.port <= 65535:
        parser.error("Invalid port")
    with project_store(opts.project) as store:
        host = Host(store, Transport() if opts.execute else None)
        with serve(host, opts.port) as server:
            host.start()
            try:
                url = "http://" + server.authority + "/#"
                if opts.no_open or not webbrowser.open(url + server.owner):
                    print("Private operator URL:", url + server.owner, flush=True)
                if opts.viewer_url:
                    print("Private viewer URL:", url + server.viewer, flush=True)
                print("Team workbench · press Ctrl+C to stop", flush=True)
                server.serve_forever()
            finally:
                host.close()
    return 0
