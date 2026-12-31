"""Per-user admission for Team model processes. No prompts, paths or grants here."""
from contextlib import contextmanager
from collections import Counter
import hashlib
import secrets
import os
import sqlite3
import time

from fs_sync import config_dir

LIMIT = 3
PER_TOOL = 1
PER_MINUTE = 12
WINDOW = 60.0
NAMES = {"claude": "Claude Code", "agy": "Antigravity", "codex": "Codex"}


def alive(pid):
    if not pid:
        return False
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True


@contextmanager
def database():
    root = config_dir() / "teams"
    root.mkdir(mode=0o700, parents=True, exist_ok=True)
    db = sqlite3.connect(root / "resources.sqlite3", timeout=5)
    db.row_factory = sqlite3.Row
    try:
        with db:
            db.execute("""CREATE TABLE IF NOT EXISTS queue(
                id INTEGER PRIMARY KEY AUTOINCREMENT, owner INTEGER, tool TEXT,
                label TEXT, started REAL, child INTEGER)""")
            db.execute("CREATE TABLE IF NOT EXISTS starts(at REAL)")
            db.execute("""CREATE TABLE IF NOT EXISTS gates(
                scope TEXT PRIMARY KEY, category TEXT, failures INTEGER, until REAL)""")
            db.execute("CREATE TABLE IF NOT EXISTS projects(owner INTEGER PRIMARY KEY, project TEXT)")
            db.execute("CREATE TABLE IF NOT EXISTS priority(project TEXT PRIMARY KEY)")
            db.execute("CREATE TABLE IF NOT EXISTS bypass(ticket INTEGER PRIMARY KEY, n INTEGER)")
            db.execute("CREATE TABLE IF NOT EXISTS pool(id INTEGER PRIMARY KEY, host TEXT)")
            db.execute("""CREATE TABLE IF NOT EXISTS usage(
                project TEXT PRIMARY KEY, starts INTEGER DEFAULT 0, completed INTEGER DEFAULT 0,
                failed INTEGER DEFAULT 0, elapsed REAL DEFAULT 0, rate INTEGER)""")
        yield db
    finally:
        db.close()


def cooldown(category, consecutive):
    if category == "login":
        return None
    schedule = {"throttled": (60, 120, 300), "temporary": (0, 15, 60)}.get(category)
    return schedule[min(2, max(0, consecutive - 1))] if schedule else 0


def register_project(root):
    # Each Mac project has a dedicated host process. Keep a stable local key on restart.
    with database() as db, db:
        db.execute("INSERT OR IGNORE INTO pool VALUES(1,?)", (secrets.token_hex(16),))
        db.execute("INSERT OR REPLACE INTO projects VALUES(?,?)",
                   (os.getpid(), hashlib.sha256(os.fsencode(root)).hexdigest()))
        for row in db.execute("SELECT owner FROM projects").fetchall():
            if not alive(row["owner"]):
                db.execute("DELETE FROM projects WHERE owner=?", (row["owner"],))


def project_key(db):
    row = db.execute("SELECT project FROM projects WHERE owner=?", (os.getpid(),)).fetchone()
    return row[0] if row else str(os.getpid())


def price(cents):
    if cents is not None and (type(cents) is not int or not 0 <= cents <= 1000000):
        raise ValueError("单次费用须在 0 至 10000 元之间")
    with database() as db, db:
        db.execute("""INSERT INTO usage(project,rate) VALUES(?,?)
                      ON CONFLICT(project) DO UPDATE SET rate=excluded.rate""", (project_key(db), cents))


def portfolio(remote=False):
    with database() as db:
        db.execute("BEGIN")
        key = project_key(db)
        host = db.execute("SELECT host FROM pool WHERE id=1").fetchone()
        if host is None:
            return None
        _, busy, _, positions, _ = inspect(db, time.time())
        record = db.execute("SELECT * FROM usage WHERE project=?", (key,)).fetchone()
        stats = dict(host=host[0], busy=sum(busy.values()), limit=LIMIT, waiting=len(positions),
                     starts=0, completed=0, failed=0, duration=0)
        if record:
            stats.update(starts=record["starts"], completed=record["completed"],
                         failed=record["failed"], duration=round(record["elapsed"]))
            if not remote and record["rate"] is not None:
                stats["estimate"] = record["rate"] * record["starts"] / 100
        return stats


def set_priority(enabled):
    if type(enabled) is not bool:
        raise ValueError("无效的优先级")
    with database() as db, db:
        sql = "INSERT OR IGNORE INTO priority VALUES(?)" if enabled else "DELETE FROM priority WHERE project=?"
        db.execute(sql, (project_key(db),))


def control(scope, pause):
    if type(pause) is not bool or scope not in ("all", "project", *NAMES):
        raise ValueError("无效的调度操作")
    with database() as db, db:
        if scope == "project":
            scope = project_key(db)
        if pause:
            db.execute("INSERT OR REPLACE INTO gates VALUES(?, 'manual', 0, NULL)", (scope,))
        else:
            db.execute("DELETE FROM gates WHERE scope=?", (scope,))


def outcome(tool, category):
    with database() as db, db:
        db.execute("BEGIN IMMEDIATE")
        previous = db.execute("SELECT * FROM gates WHERE scope=?", (tool,)).fetchone()
        if previous and previous["category"] == "manual":
            return
        if not category:
            db.execute("DELETE FROM gates WHERE scope=?", (tool,))
            return
        count = previous["failures"] + 1 if previous and previous["category"] == category else 1
        delay = cooldown(category, count)
        db.execute("INSERT OR REPLACE INTO gates VALUES(?,?,?,?)",
                   (tool, category, count, None if delay is None else time.time() + delay))


def gates(db, now):
    return {row["scope"]: row for row in db.execute(
        "SELECT * FROM gates WHERE until IS NULL OR until>?", (now,))}


def reason_for(gate):
    return {"login": "登录失效，请重新登录后恢复", "throttled": "服务限流，等待恢复",
            "temporary": "服务异常，等待恢复", "manual": "已暂停派发"}[gate["category"]]


def inspect(db, now):
    rows = list(db.execute("SELECT * FROM queue ORDER BY id"))
    rows = [r for r in rows if alive(r["owner"]) or alive(r["child"])]
    busy = Counter(r["tool"] for r in rows if r["started"] is not None)
    recent = db.execute("SELECT count(*) FROM starts WHERE at>?", (now-WINDOW,)).fetchone()[0]
    blocked = gates(db, now)
    projects = dict(db.execute("SELECT owner, project FROM projects"))
    preferred = {row[0] for row in db.execute("SELECT project FROM priority")}
    skipped = dict(db.execute("SELECT ticket,n FROM bypass")) if preferred else {}
    def rank(row):
        if not preferred or skipped.get(row["id"], 0) >= 3:
            return 0
        return 1 if projects.get(row["owner"]) in preferred else 2
    rows.sort(key=rank)
    positions = {}
    first = None
    for r in rows:
        if r["started"] is not None:
            continue
        if "all" in blocked:
            reason = "主机已暂停派发"
        elif projects.get(r["owner"], str(r["owner"])) in blocked:
            reason = "项目已暂停派发"
        elif r["tool"] in blocked:
            reason = NAMES[r["tool"]] + " · " + reason_for(blocked[r["tool"]])
        elif recent >= PER_MINUTE:
            reason = "等待启动频率恢复"
        elif sum(busy.values()) >= LIMIT:
            reason = "全部资源占用中"
        elif busy[r["tool"]] >= PER_TOOL:
            reason = NAMES[r["tool"]] + " 忙"
        else:
            reason = "等待调度"
            if first is None:
                first = r["id"]
        positions[r["id"]] = (len(positions)+1, reason)
    return rows, busy, recent, positions, first


def snapshot():
    with database() as db:
        db.execute("BEGIN")
        rows, busy, recent, positions, _ = inspect(db, time.time())
        local = []
        for r in rows:
            if r["owner"] == os.getpid():
                pos, reason = positions.get(r["id"], (0, ""))
                local.append(dict(tool=r["tool"], label=r["label"], position=pos, reason=reason))
        now = time.time()
        blocked = gates(db, now)
        providers = {}
        for tool in NAMES:
            gate = blocked.get(tool)
            providers[tool] = dict(busy=busy[tool], reason=reason_for(gate) if gate else "",
                                   until=gate["until"] if gate else None)
        reset = None
        if recent >= PER_MINUTE:
            oldest = db.execute("SELECT min(at) FROM starts WHERE at>?", (now-WINDOW,)).fetchone()[0]
            if oldest is not None:
                reset = oldest + WINDOW
        priority = bool(db.execute("SELECT 1 FROM priority WHERE project=?", (project_key(db),)).fetchone())
        rate = db.execute("SELECT rate FROM usage WHERE project=?", (project_key(db),)).fetchone()
        return dict(rate=rate[0] if rate else None, priority=priority, providers=providers, paused="all" in blocked, projectPaused=project_key(db) in blocked,
                    reset=reset, limit=LIMIT, perTool=PER_TOOL, perMinute=PER_MINUTE, running=sum(busy.values()),
                    waiting=len(positions), recent=recent, local=local)


@contextmanager
def slot(tool, stop, label="节点调用", progress=None):
    """Oldest eligible waiter wins. Never hold a transaction while waiting or calling."""
    if tool not in NAMES:
        raise ValueError("未知执行工具")
    with database() as db:
        with db:
            ticket = db.execute("INSERT INTO queue(owner,tool,label) VALUES(?,?,?)",
                                (os.getpid(), tool, label)).lastrowid
        last = None
        try:
            while not stop.is_set():
                with db:
                    db.execute("BEGIN IMMEDIATE")
                    now = time.time()
                    rows, _, _, positions, first = inspect(db, now)
                    if stop.is_set():
                        raise ValueError("已停止排队")
                    if ticket == first:
                        for earlier, (_, reason) in positions.items():
                            if earlier < ticket and reason == "等待调度":
                                db.execute("INSERT INTO bypass VALUES(?,1) ON CONFLICT(ticket) DO UPDATE SET n=n+1",
                                           (earlier,))
                        db.execute("UPDATE queue SET started=? WHERE id=?", (now, ticket))
                        db.execute("DELETE FROM starts WHERE at<=?", (now-WINDOW,))
                        db.execute("INSERT INTO starts VALUES(?)", (now,))
                        break
                pos, reason = positions[ticket]
                note = f"资源排队 · 第 {pos} 位 · {reason}"
                if progress and note != last:
                    progress(note)
                    last = note
                stop.wait(.25)
            if stop.is_set():
                raise ValueError("已停止排队")
            launched = None
            key = project_key(db)
            def register(pid):
                nonlocal launched
                with db:
                    db.execute("UPDATE queue SET child=? WHERE id=?", (pid, ticket))
                    if launched is None:
                        db.execute("""INSERT INTO usage(project,starts) VALUES(?,1)
                                      ON CONFLICT(project) DO UPDATE SET starts=starts+1""", (key,))
                        launched = time.monotonic()
            register.failed = False
            completed = False
            try:
                yield register
                completed = not register.failed
            finally:
                if launched is not None:
                    with db:
                        db.execute("""UPDATE usage SET completed=completed+?, failed=failed+?,
                                      elapsed=elapsed+? WHERE project=?""",
                                   (int(completed), int(not completed), time.monotonic()-launched, key))
        finally:
            with db:
                db.execute("DELETE FROM queue WHERE id=?", (ticket,))
                db.execute("DELETE FROM bypass WHERE ticket NOT IN (SELECT id FROM queue)")
                for row in db.execute("SELECT id, owner, child FROM queue").fetchall():
                    if not alive(row["owner"]) and not alive(row["child"]):
                        db.execute("DELETE FROM queue WHERE id=?", (row["id"],))
