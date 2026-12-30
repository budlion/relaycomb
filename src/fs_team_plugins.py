"""Versioned, data-only workflow templates for a single project database."""

import hashlib
import json
from pathlib import Path
import re

import fs_team_profiles as profiles
import fs_team_modes as modes
from functools import lru_cache


def _version(value):
    return tuple(map(int, value.split(".")))


def _slug(value):
    if (not isinstance(value, str) or len(value) > 48 or value == "default"
            or not re.fullmatch(r"[a-z][a-z0-9]*(?:-[a-z0-9]+)*", value)):
        raise ValueError("请使用小写字母开头的模板 ID，可含数字和短横线，最长 48 位")
    return value


def _validate(data):
    fields = {"schemaVersion", "id", "version", "name", "scope", "nodes"}
    if not isinstance(data, dict) or set(data) - {"review"} != fields:
        raise ValueError("工作流模板字段不完整或含有不支持的字段")
    if type(data["schemaVersion"]) is not int or data["schemaVersion"] != 1:
        raise ValueError("仅支持工作流协议版本 1")
    _slug(data["id"])
    if not isinstance(data["version"], str) or not re.fullmatch(
            r"(?:0|[1-9][0-9]{0,8})(?:\.(?:0|[1-9][0-9]{0,8})){2}", data["version"]):
        raise ValueError("模板版本需为三段数字，例如 1.0.0")
    name = data["name"]
    if not isinstance(name, str) or not name.strip() or len(name) > 36 or not name.isprintable():
        raise ValueError("请使用 1–36 字的单行模板名")
    review = data.get("review", "project")
    if data["scope"] not in ("auto", "godot") or review not in ("project", "parallel", "serial"):
        raise ValueError("不支持的开发范围或复核顺序")
    nodes = data["nodes"]
    if not isinstance(nodes, dict) or not nodes or not set(nodes) <= profiles.GUIDES.keys():
        raise ValueError("请提供至少一个已支持的工作流节点")
    normalized = {}
    for key, node in nodes.items():
        if (not isinstance(node, dict) or set(node) - {"skill"} != {"kind", "target", "name", "instructions"}
                or node["target"] != ""):
            raise ValueError("节点只接受模板字段，发布目标需在项目内单独选择")
        normalized[key] = profiles.template_values(key, node)
        if not normalized[key]["name"].isprintable():
            raise ValueError("节点名需为单行可见文字")
    manifest = dict(data, nodes=normalized, name=name.strip(), review=review)
    if len(_encode(manifest).encode("utf-8")) > 48 * 1024:
        raise ValueError("工作流模板不可超过 48 KiB")
    return manifest


def _encode(manifest):
    return json.dumps(manifest, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def _digest(manifest):
    return hashlib.sha256(_encode(manifest).encode("utf-8")).hexdigest()


def _bundled():
    path = Path(__file__).resolve().parents[1] / "docs/Godot/templates.zh.json"
    try:
        nodes = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise ValueError("Godot 模板不可用，请检查工作台安装包") from exc
    manifest = _validate(dict(schemaVersion=1, id="godot", version="1.0.0",
                              name="Godot 游戏开发", scope="godot", nodes=nodes))
    if set(nodes) != set(profiles.GUIDES) or nodes["release"]["kind"] != "local":
        raise ValueError("Godot 模板节点不完整或发布方式异常")
    return manifest


def _installed(db, key):
    row = db.execute("SELECT manifest FROM workflow_plugins WHERE id=?", (_slug(key),)).fetchone()
    if key == "godot":
        # A tombstone survives restarts and app upgrades. No row means bundled default.
        return None if row else _bundled()
    return _validate(json.loads(row[0])) if row else None


def catalog(db):
    rows = dict(db.execute("SELECT id, manifest FROM workflow_plugins ORDER BY id"))
    result = []
    for manifest in [_bundled(), *(_validate(json.loads(v)) for v in rows.values() if v)]:
        key = manifest["id"]
        result.append(dict(id=key, name=manifest["name"], version=manifest["version"],
                           scope=manifest["scope"], review=manifest["review"], count=len(manifest["nodes"]),
                           builtin=key == "godot", installed=key != "godot" or key not in rows,
                           digest=_digest(manifest)))
    return result


@lru_cache(maxsize=1)
def _modes():
    return {"mode:" + m["id"]: _validate(m) for m in modes.modes()}


def mode_catalog():
    examples = modes.examples()
    return [dict(id=k, name=m["name"], installed=True, version=m["version"], count=len(m["nodes"]),
                 review=m["review"], digest=_digest(m), example=examples[m["id"]],
                 roles=[n["name"] for n in m["nodes"].values()])
            for k, m in _modes().items()]


def default_mode(db):
    row = db.execute("SELECT id, review FROM workflow_default WHERE singleton=1").fetchone()
    key, review = row or ("default", "project")
    digest = None if key == "default" else _digest(resolve(db, key, None))
    return dict(id=key, review=review, digest=digest)


def _remember(db, key, manifest):
    if not manifest or key == "godot":
        return
    db.execute("INSERT OR REPLACE INTO workflow_history(plugin,digest,manifest) VALUES(?,?,?)",
               (key, _digest(manifest), _encode(manifest)))
    db.execute("DELETE FROM workflow_history WHERE plugin=? AND seq NOT IN "
               "(SELECT seq FROM workflow_history WHERE plugin=? ORDER BY seq DESC LIMIT 5)", (key, key))


def history(db):
    rows = db.execute("SELECT plugin,digest,manifest FROM workflow_history ORDER BY seq DESC")
    return [dict(id=k, digest=d, name=m["name"], version=m["version"])
            for k,d,s in rows for m in [json.loads(s)]]


def _historical(db, key, digest):
    row = db.execute("SELECT manifest FROM workflow_history WHERE plugin=? AND digest=?", (_slug(key), digest)).fetchone()
    if row:
        manifest = _validate(json.loads(row[0]))
        if manifest["id"] == key and _digest(manifest) == digest:
            return manifest
    raise ValueError("历史版本已变化，请重新选择")


def resolve(db, key, digest):
    manifest = _modes()[key] if isinstance(key, str) and key in _modes() else _installed(db, key)
    if not manifest:
        raise ValueError("该工作流模板未安装，请重新选择")
    if digest is not None and digest != _digest(manifest):
        raise ValueError("工作流模板已更新，请重新核对后创建")
    return manifest


def apply(task, manifest):
    # Only the task snapshot changes. Scheduling, staff, gates and permissions stay host-owned.
    task["templates"].update(manifest["nodes"])
    task.update(developmentTemplate=manifest["id"], workflowName=manifest["name"],
                workflowVersion=manifest["version"], templateDigest=_digest(manifest))
    if manifest["review"] != "project":
        task["mode"] = manifest["review"]


def _preview(p):
    if "manifest" in p:
        manifest = _validate(p["manifest"])
        if manifest["id"] == "godot" and manifest != _bundled():
            raise ValueError("内置 Godot 模板不可覆盖，请更换模板 ID")
        if "pluginId" in p and p["pluginId"] != manifest["id"]:
            raise ValueError("工作流模板 ID 不一致")
        return manifest
    if p.get("pluginId") == "godot":
        return _bundled()
    raise ValueError("请提供模板内容")


def command(store, p):
    op = p.get("op")
    if op == "pluginPreview":
        manifest = _preview(p)
        return dict(manifest=manifest, digest=_digest(manifest))
    if op == "pluginExport":
        with store.lock:
            return dict(manifest=resolve(store.db, p.get("pluginId"), None))
    if op == "pluginHistory":
        with store.lock:
            return dict(manifest=_historical(store.db, p.get("pluginId"), p.get("digest")))
    if op not in ("pluginInstall", "pluginRemove", "pluginDefault", "pluginRollback") or p.get("confirmed") is not True or "previous" not in p:
        raise ValueError("请先预览并确认工作流模板变更")
    if op == "pluginDefault":
        key, review = p.get("pluginId"), p.get("review")
        with store.tx():
            db = store.db
            if p["previous"] != default_mode(db) or review not in ("project", "serial", "parallel"):
                raise ValueError("项目配置已变化，请重新确认复核顺序")
            if key != "default" and not p.get("digest"):
                raise ValueError("请先核对模板版本")
            if key != "default":
                resolve(db, key, p["digest"])
            db.execute("INSERT OR REPLACE INTO workflow_default VALUES(1,?,?)", (key, review))
            return default_mode(db)
    if op == "pluginInstall":
        manifest = _preview(p)
        key = manifest["id"]
        if p.get("digest") != _digest(manifest):
            raise ValueError("模板内容已变化，请重新预览")
    else:
        key = _slug(p.get("pluginId"))
    with store.tx():
        db = store.db
        old = _installed(db, key)
        if p["previous"] != (_digest(old) if old else None):
            raise ValueError("已安装的模板已变化，请重新核对")
        if op == "pluginRollback":
            manifest = _historical(db, key, p.get("digest"))
            db.execute("DELETE FROM workflow_history WHERE plugin=? AND digest=?", (key,p["digest"]))
        _remember(db, key, old)
        db.execute("DELETE FROM workflow_default WHERE id=?", (key,))
        if op == "pluginRemove":
            if not old:
                raise ValueError("模板未安装")
            if key == "godot":
                db.execute("INSERT INTO workflow_plugins VALUES('godot', NULL)")
            else:
                db.execute("DELETE FROM workflow_plugins WHERE id=?", (key,))
        elif op != "pluginRollback" and old and _version(manifest["version"]) <= _version(old["version"]):
            raise ValueError("更新模板请使用更高版本")
        elif key == "godot":
            db.execute("DELETE FROM workflow_plugins WHERE id='godot'")
        else:
            db.execute("INSERT OR REPLACE INTO workflow_plugins VALUES(?,?)", (key, _encode(manifest)))
    return dict(pluginId=key)
