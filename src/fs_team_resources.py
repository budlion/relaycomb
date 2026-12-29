"""Per-user admission for Team model processes. No prompts, paths or grants here."""
from contextlib import contextmanager
from collections import Counter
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
        yield db
    finally:
        db.close()


def inspect(db, now):
    rows = list(db.execute("SELECT * FROM queue ORDER BY id"))
    rows = [r for r in rows if alive(r["owner"]) or alive(r["child"])]
    busy = Counter(r["tool"] for r in rows if r["started"] is not None)
    recent = db.execute("SELECT count(*) FROM starts WHERE at>?", (now-WINDOW,)).fetchone()[0]
    positions = {}
    first = None
    for r in rows:
        if r["started"] is not None:
            continue
        if recent >= PER_MINUTE:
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
        return dict(limit=LIMIT, perTool=PER_TOOL, perMinute=PER_MINUTE, running=sum(busy.values()),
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
            def register(pid):
                with db:
                    db.execute("UPDATE queue SET child=? WHERE id=?", (pid, ticket))
            yield register
        finally:
            with db:
                db.execute("DELETE FROM queue WHERE id=?", (ticket,))
                for row in db.execute("SELECT id, owner, child FROM queue").fetchall():
                    if not alive(row["owner"]) and not alive(row["child"]):
                        db.execute("DELETE FROM queue WHERE id=?", (row["id"],))
