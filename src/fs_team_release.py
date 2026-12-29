"""Owner-only release commands. Persist the attempt before any irreversible request."""
import base64
import hashlib
import io
import json
from datetime import datetime
import re
import secrets
import threading
import time
import zipfile
from urllib.parse import quote

import fs_team_github as github
from fs_team_profiles import workflows
from fs_team_store import DEVELOPMENT, encode, require
from fs_team_worker import git, source


def _files(task):
    return {name: text for lane in DEVELOPMENT for name, text in task["done"][lane]["files"].items()}


def _bundle(task, version):
    out = io.BytesIO()
    entries = {"handoff.json": encode(task["done"]["release"]["handoff"]),
               "candidate.patch": task["done"]["integrate"]["patch"], "VERSION": version}
    entries.update({"files/" + name: text for name, text in _files(task).items()})
    with zipfile.ZipFile(out, "w") as archive:
        for name, value in entries.items():
            archive.writestr(zipfile.ZipInfo(name), value.encode())
    return out.getvalue()


def _check_tag(root, plan):
    repo, version = plan["repo"], plan["version"]
    require(github.local_repo(root) == repo, "项目远端已更改")
    ref = github._api(f"repos/{repo}/git/ref/tags/{version}")
    require(ref.get("ref") == "refs/tags/" + version, "远程版本标签不符")
    obj = ref.get("object")
    if isinstance(obj, dict) and obj.get("type") == "tag":
        # Annotated tags point to a tag object rather than directly to the commit.
        oid = obj.get("sha")
        require(isinstance(oid, str) and re.fullmatch("[0-9a-f]{40}", oid))
        obj = github._api(f"repos/{repo}/git/tags/{oid}").get("object")
    require(isinstance(obj, dict) and obj.get("type") == "commit" and obj.get("sha") == plan["sha"],
            "远程版本标签与本地核准提交不一致")


def _target(root, task, p):
    release = task["done"]["release"]
    spec = release["handoff"]["template"]
    version = p.get("version")
    require(isinstance(version, str) and re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,79}", version)
            and ".." not in version and not version.endswith((".", ".lock")), "请填写有效版本，例如 v1.0.0")
    plan = dict(version=version, channel=spec["kind"], candidate=task["candidate"],
                id=task["id"], rev=task["rev"], seq=task["seq"])
    if spec["kind"] == "local":
        return plan
    require(spec["kind"] == "git", "自定义渠道请按交接单操作")
    repo = github.local_repo(root)
    require(repo, "请先配置 GitHub origin")
    paths = workflows(root, task["base"])
    workflow = spec["target"] or (paths[0] if len(paths) == 1 else p.get("workflow"))
    require(workflow in paths, "请填写已提交的发布工作流文件名")
    try:
        sha = git(root, "rev-parse", "--verify", "refs/tags/" + version + "^{commit}").decode().strip()
    except ValueError:
        raise ValueError("请在核准候选提交上创建并推送同名版本标签") from None
    # Only accept an exact tree match, including file modes and no unrelated workflow edits.
    files = _files(task)
    changes = {k: v for k, v in files.items() if task["before"][k] != v}
    raw = git(root, "diff-tree", "--no-renames", "--no-commit-id", "-r", "--raw", "-z", task["base"], sha)
    fields = raw.rstrip(b"\0").split(b"\0")
    require(set(fields[1::2]) == {k.encode() for k in changes} and
            all(row[1:7] == row[8:14] or row.startswith(b":000000 100644") for row in fields[::2])
            and source(root, sha, list(changes)) == changes, "版本标签内容与核准候选不一致")
    plan.update(repo=repo, sha=sha, workflow=workflow)
    _check_tag(root, plan)
    # Dispatch accepts both branch and tag names. Never run an ambiguous ref,
    # or dispatch again if a previous run published before a later step failed.
    for path, message in (
        (f"git/ref/heads/{version}", "同名远端分支会与标签冲突，请使用独立版本标签"),
        (f"releases/tags/{version}", "该版本已有发布记录，请先核对，勿重复发布"),
    ):
        try:
            github._api(f"repos/{repo}/{path}")
        except github._Problem as exc:
            if exc.status != "missing":
                raise
        else:
            raise ValueError(message)
    info = github._api(f"repos/{repo}/actions/workflows/{quote(workflow)}")
    require(info.get("state") == "active" and info.get("path") == ".github/workflows/" + workflow,
            "发布工作流未启用或路径不符")
    plan["workflowId"] = github._identifier(info)
    return plan


def _timestamp(value):
    try:
        stamp = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
        require(stamp.tzinfo is not None)
        return stamp.timestamp()
    except (ValueError, OverflowError):
        raise ValueError("回执时间无效") from None


def _progress(data):
    # Accept named jobs or named steps. Never infer test success from overall CI success.
    jobs = data.get("jobs")
    require(isinstance(jobs, list), "无法读取 CI 阶段")
    stages = {}
    names = {"build": "build", "test": "test", "publish": "publish",
             "构建": "build", "测试": "test", "发布": "publish"}
    require(data.get("total_count", len(jobs)) == len(jobs), "工作流任务过多，无法完整核验")
    for job in jobs:
        require(isinstance(job, dict) and isinstance(job.get("steps", []), list))
        for item in [job, *job.get("steps", [])]:
            require(isinstance(item, dict))
            stage = names.get(str(item.get("name")).strip().lower())
            if not stage:
                continue
            state = item.get("conclusion") or item.get("status")
            if stage not in stages or stages[stage] == "success":
                stages[stage] = state if state in ("success", "queued", "in_progress", "skipped") else "failure"
    return stages


class Releases:
    def __init__(self, store):
        self.store = store
        self.lock = threading.Lock()
        self.pending = None

        self.changed = threading.Event()
        self.stop = threading.Event()
        self.worker = None
        self.interval = 20

    def watch(self):
        self.worker = threading.Thread(target=self._watch, daemon=True)
        self.worker.start()

    def close(self):
        self.stop.set()
        self.changed.set()
        if self.worker:
            self.worker.join()

    def _watch(self):
        # A restart resumes only receipt reads explicitly approved at dispatch.
        # A lost POST must be reconciled by run ID, never automatically replayed.
        seen = None
        records = []
        due = {}
        while not self.stop.is_set():
            self.changed.clear()
            with self.store.lock:
                if seen != self.store.version:
                    seen = self.store.version
                    records = []
                    for row in self.store.db.execute("SELECT data FROM tasks"):
                        t = json.loads(row[0])
                        r = t.get("done", {}).get("release", {}).get("receipt")
                        if r and r.get("watch") and r.get("run") and r["state"] in ("waiting", "checking"):
                            records.append(r)
                    due = {r["attempt"]: due.get(r["attempt"], (0, 0)) for r in records}
            for r in records:
                if self.stop.is_set():
                    return
                key = r["attempt"]
                when, errors = due[key]
                if when > time.monotonic():
                    continue
                try:
                    self._status(r, None)
                    errors = 0
                except (ValueError, github._Problem, OSError):
                    errors = min(errors + 1, 5)
                    if not self.stop.is_set() and not r.get("delayed"):
                        try:
                            self._save(dict(r, delayed=True), "回执核验中断，将自动重试", r)
                        except ValueError:
                            pass  # A simultaneous manual refresh won the comparison.
                due[key] = (time.monotonic() + self.interval * 2**errors, errors)
            self.changed.wait(min(self.interval, 5))

    def _read(self, p):
        t = self.store.get(p["id"])
        require(t["rev"] == p["rev"] and t["seq"] == p["seq"] and
                t["done"].get("release", {}).get("handoff"), "需求已变化，请核对最新发布决定")
        return t

    def _save(self, record, message, previous):
        with self.store.tx():
            t = self.store.get(record["id"])
            release = t["done"]["release"]
            require(t["candidate"] == record["candidate"] and release.get("receipt") == previous)
            if previous is None or record["attempt"] != previous["attempt"]:
                require(t["seq"] == record["seq"])
            record["updated"] = int(time.time())
            release["receipt"] = record
            self.store.log(t, message + " · " + record["version"], record)
        self.changed.set()
        return record

    def command(self, p):
        require(self.lock.acquire(blocking=False), "正在核对发布，请稍后重试")
        try:
            return self._command(p)
        except github._Problem as exc:
            raise ValueError(exc.message) from None
        finally:
            self.lock.release()

    def _command(self, p):
        with self.store.lock:
            t = self._read(p)
        op = p["op"]
        old = t["done"]["release"].get("receipt")
        if op == "releaseBundle":
            require(old and old["state"] == "packed")
            data = _bundle(t, old["version"])
            require(hashlib.sha256(data).hexdigest() == old["digest"])
            return dict(zip=base64.b64encode(data).decode())
        if op == "releaseStatus":
            require(old and old["channel"] == "git" and old["state"] in ("waiting", "unknown", "checking", "unverified"))
            return self._status(old, p.get("run"))
        require(not old or old["state"] == "failed", "已有发布记录，请先核验回执")
        if op == "releasePlan":
            plan = _target(self.store.root, t, p)
            token = secrets.token_hex(24)
            self.pending = (token, time.monotonic() + 120, plan)
            return dict(plan=plan, token=token)
        require(op == "releaseStart" and self.pending and p.get("token") == self.pending[0]
                and p.get("confirm") is True, "请先确认发布范围")
        token, expiry, plan = self.pending
        self.pending = None
        require(time.monotonic() <= expiry and _target(self.store.root, t, plan) == plan,
                "发布目标已变化，请重新核对")
        record = dict(plan, attempt=secrets.token_hex(12), started=int(time.time()))
        if plan["channel"] == "local":
            data = _bundle(t, plan["version"])
            record.update(state="packed", digest=hashlib.sha256(data).hexdigest())
            return self._save(record, "候选交付包已生成", old)
        record.update(state="unknown", watch=True)
        self._save(record, "提交工作流，等待回执", old)
        path = f"repos/{plan['repo']}/actions/workflows/{plan['workflowId']}/dispatches"
        try:
            response = github._api(path, dispatch=plan["version"])
            run = response.get("workflow_run_id")
            require(type(run) is int and run > 0)
        except (github._Problem, ValueError) as exc:
            if isinstance(exc, github._Problem) and exc.status in ("rejected", "missing"):
                return self._save(dict(record, state="failed", reason=exc.message), "工作流未提交", record)
            # A lost POST response may already have started the workflow.
            return record
        return self._save(dict(record, state="waiting", run=run), "等待外部执行", record)

    def _status(self, old, supplied):
        run = old.get("run") or supplied
        require(type(run) is int and run > 0, "请从 GitHub Actions 填写运行编号")
        _check_tag(self.store.root, old)
        require(not self.stop.is_set())
        path = "repos/" + old["repo"]
        info = github._api(f"{path}/actions/runs/{run}")
        require(info.get("id") == run and info.get("workflow_id") == old["workflowId"]
                and info.get("head_sha") == old["sha"] and info.get("event") == "workflow_dispatch"
                and info.get("head_branch") == old["version"], "工作流回执与项目、版本或候选不符")
        if not old.get("run"):
            require(_timestamp(info.get("created_at")) >= old["started"] - 5, "该运行早于发布确认")
        record = dict(old, run=run, state="waiting", watch=True)
        record.pop("delayed", None)
        record.pop("reason", None)
        require(not self.stop.is_set())
        stages = _progress(github._api(f"{path}/actions/runs/{run}/jobs?per_page=100"))
        record["stages"] = stages
        message = "等待外部执行"
        for step, label in (("build", "构建"), ("test", "自动化测试"), ("publish", "发布")):
            if stages.get(step) == "in_progress":
                message = label + "中"
        if info.get("status") == "completed":
            if info.get("conclusion") != "success":
                record.update(state="failed", reason=str(info.get("conclusion"))[:40])
                message = "工作流失败"
            elif not all(stages.get(k) == "success" for k in ("build", "test", "publish")):
                message = "缺少构建、测试或发布成功的记录，请核对工作流"
                record.update(state="unverified", reason=message)
            else:
                require(not self.stop.is_set())
                record.update(state="checking")
                message = "工作流完成，等待发布回执"
                try:
                    release = github._api(f"{path}/releases/tags/{old['version']}")
                except github._Problem as exc:
                    if exc.status != "missing":
                        raise
                else:
                    require(release.get("tag_name") == old["version"])
                    if release.get("draft") is False and release.get("published_at"):
                        require(_timestamp(release["published_at"]) >= old["started"] - 5, "发布记录早于本次确认")
                        record.update(state="published", releaseId=github._identifier(release),
                                      publishedAt=release["published_at"])
                        message = "已发布"
        return self._save(record, message, old) if record != old else old
