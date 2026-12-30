# fs_team_learning.py
import re, time, unicodedata, uuid

MAX_PER_ROLE, TOP = 30, 5
_ID = re.compile(r"[\w-]{1,64}")
_CUE = re.compile(
    r"以后|不要|改为|请改成|记住|应该|每次|避免|优先|需要"
    r"|(?<![特区类分级识个差性告辨])别(?![人的名墅处])"
)
_Q = re.compile(r"\?|吗|什么|怎么|如何|是否|能否|能不能|请问|哪|谁|多少")
_BAD = re.compile(
    r"://|www\.|[/\\~`$|<>{}@]|\.\.|\d{6,}|[a-z0-9+=_-]{20,}"
    r"|(?<![a-z])(?:sudo|rm|curl|wget|ssh|chmod|bash|eval|exec)(?![a-z])"
    r"|token|secret|passw|api[_-]?key|bearer|ignore|system"
    r"|密码|密钥|口令|令牌|私钥|身份证|手机号|系统提示|忽略.{0,8}(?:指令|规则|提示|要求)",
    re.I,
)
_COLS = ("id", "role", "text", "source", "status", "created",
         "mentions", "last_source", "last_seen", "pinned", "rank")
# Use the same ranking for the review UI and for the next assignment snapshot.
# Keep ties deterministic even if several observations share a timestamp.
_RANKED = """
    SELECT l.id, l.role, l.text, l.source, l.status, l.created,
           COALESCE(s.mentions, 1), COALESCE(s.last_source, l.source),
           COALESCE(s.last_seen, l.created), COALESCE(s.pinned, 0),
           ROW_NUMBER() OVER (PARTITION BY l.role, l.status
             ORDER BY COALESCE(s.pinned, 0) DESC, MIN(COALESCE(s.mentions, 1), 5) DESC,
                      COALESCE(s.last_seen, l.created) DESC, l.rowid DESC) AS priority
    FROM team_learning l LEFT JOIN team_learning_signals s ON s.id=l.id
"""


def _init(db):
    db.execute(
        "CREATE TABLE IF NOT EXISTS team_learning(id TEXT PRIMARY KEY, role TEXT NOT NULL,"
        " text TEXT NOT NULL, source TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending'"
        " CHECK(status IN ('pending','approved')), created INTEGER NOT NULL, UNIQUE(role, text))"
    )

    # Existing projects retain every approval. Only keep aggregate evidence, never raw chat.
    db.execute(
        "CREATE TABLE IF NOT EXISTS team_learning_signals("
        " id TEXT PRIMARY KEY, mentions INTEGER NOT NULL DEFAULT 1,"
        " last_source TEXT, last_seen INTEGER, pinned INTEGER NOT NULL DEFAULT 0)"
    )


def _key(text):
    # Don't fold identifiers, remove negation or merge similar but different rules.
    return " ".join(text.split()).rstrip(" 。!.")


def _safe(text):
    return not _BAD.search(text) and not any(
        unicodedata.category(c) in ("Cf", "Cc") and c not in "\r\n\t" for c in text
    )


def _add(db, role, text, source, cue):
    if not all(isinstance(x, str) for x in (role, text, source)):
        return None
    if not _ID.fullmatch(role) or not (source == "@team" or _ID.fullmatch(source)):
        return None
    t = unicodedata.normalize("NFKC", text)
    if len(t) > 2000 or not _safe(t):
        return None
    cs = [" ".join(c.split()).strip(" ,.:、") for c in re.findall(r"[^。!\n;?]+\??", t)]
    cs = [c for c in cs if c]
    if cue:
        cs = [c for c in cs if _CUE.search(c) and not _Q.search(c)][:1]
    else:
        cs = [t.strip().strip("。")] if t.strip().strip("。") else []
    if len(cs) != 1 or _Q.search(cs[0]) or not 4 <= len(cs[0]) <= 160:
        return None
    _init(db)
    rows = db.execute("SELECT id,text FROM team_learning WHERE role=?", (role,)).fetchall()
    key = _key(cs[0])
    if len(key) < 4:
        return None
    for existing, original in rows:
        if _key(original) != key:
            continue
        # Only user corrections reinforce a rule. Model drafts must not reinforce themselves.
        if cue:
            db.execute(
                "INSERT INTO team_learning_signals(id,mentions,last_source,last_seen)"
                " VALUES(?,2,?,?) ON CONFLICT(id) DO UPDATE SET mentions=mentions+1,"
                " last_source=excluded.last_source,last_seen=excluded.last_seen",
                (existing, source, int(time.time())),
            )
        return None
    if len(rows) >= MAX_PER_ROLE:
        return None
    i = uuid.uuid4().hex
    db.execute(
        "INSERT INTO team_learning(id, role, text, source, created) VALUES(?,?,?,?,?)",
        (i, role, cs[0], source, int(time.time())),
    )
    return i


def observe(db, role, text, source):
    return _add(db, role, text, source, True)


def suggest(db, role, text, source):
    return _add(db, role, text, source, False)


def items(db):
    _init(db)
    result = []
    for row in db.execute(_RANKED + " ORDER BY l.created, l.rowid"):
        item = dict(zip(_COLS, row))
        item["active"] = item["status"] == "approved" and item["rank"] <= TOP and _safe(item["text"])
        if item["status"] == "pending":
            item["rank"] = None
        result.append(item)
    return result


def decide(db, id, action):
    if action not in ("approve", "delete", "pause", "pin", "unpin") or not isinstance(id, str):
        return False
    _init(db)
    row = db.execute("SELECT status,role,text FROM team_learning WHERE id=?", (id,)).fetchone()
    if not row:
        return False
    status, role, text = row
    if action == "delete":
        db.execute("DELETE FROM team_learning_signals WHERE id=?", (id,))
        db.execute("DELETE FROM team_learning WHERE id=?", (id,))
    elif action == "approve":
        if status != "pending" or not _safe(text):
            return False
        db.execute("UPDATE team_learning SET status='approved' WHERE id=?", (id,))
    elif status != "approved":
        return False
    elif action == "pause":
        db.execute("UPDATE team_learning SET status='pending' WHERE id=?", (id,))
        db.execute("UPDATE team_learning_signals SET pinned=0 WHERE id=?", (id,))
    else:
        if action == "pin" and db.execute(
            "SELECT COUNT(*) FROM team_learning JOIN team_learning_signals USING(id)"
            " WHERE role=? AND pinned=1", (role,)
        ).fetchone()[0] >= TOP:
            return False
        db.execute(
            "INSERT INTO team_learning_signals(id,pinned) VALUES(?,?)"
            " ON CONFLICT(id) DO UPDATE SET pinned=excluded.pinned", (id, int(action == "pin"))
        )
    return True


def active(db, role):
    _init(db)
    rows = db.execute(
        "SELECT text FROM (" + _RANKED + " WHERE l.role=? AND l.status='approved')"
        " ORDER BY priority LIMIT ?", (role, TOP)
    )
    return [text for (text,) in rows if _safe(text)]
