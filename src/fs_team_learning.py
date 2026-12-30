# fs_team_learning.py
import fs_team_knowledge as kb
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
           ROW_NUMBER() OVER (PARTITION BY l.role, l.status, COALESCE(m.kind, 'practice')
             ORDER BY COALESCE(s.pinned, 0) DESC, MIN(COALESCE(s.mentions, 1), 5) DESC,
                      COALESCE(s.last_seen, l.created) DESC, l.rowid DESC) AS priority
    FROM team_learning l LEFT JOIN team_learning_signals s ON s.id=l.id LEFT JOIN team_memory_meta m ON m.id=l.id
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

    db.execute("CREATE TABLE IF NOT EXISTS team_memory_meta("
               "id TEXT PRIMARY KEY,kind TEXT NOT NULL,replaced TEXT)")
    db.execute("CREATE TABLE IF NOT EXISTS team_memory_conflicts("
               "proposal TEXT,previous TEXT,PRIMARY KEY(proposal,previous))")


def _key(text):
    # Don't fold identifiers, remove negation or merge similar but different rules.
    return kb.canonical(" ".join(text.split()).rstrip(" 。!."))


def _safe(text):
    text = unicodedata.normalize("NFKC", text)
    return not _BAD.search(text) and not any(
        unicodedata.category(c) in ("Cf", "Cc") and c not in "\r\n\t" for c in text
    )


def _add(db, role, text, source, cue, member="", kind="practice", manual=False, conflicts=()):
    if not all(isinstance(x, str) for x in (role, text, source)):
        return None
    if not _ID.fullmatch(role) or not (source == "@team" or _ID.fullmatch(source)):
        return None
    if not isinstance(kind, str) or kind not in kb.LIMITS or not isinstance(member, str):
        return None
    if (kind == "personal") != bool(member):
        return None
    if member:
        if not member.startswith(role + ".") or not _ID.fullmatch(member[len(role)+1:]):
            return None
        role = member
    t = unicodedata.normalize("NFKC", text)
    if len(t) > 2000 or not _safe(t):
        return None
    cs = [" ".join(c.split()).strip(" ,.:、") for c in re.findall(r"[^。!\n;?]+\??", t)]
    cs = [c for c in cs if c]
    if cue:
        cs = [c for c in cs if _CUE.search(c) and not _Q.search(c)][:1]
    else:
        cs = [t.strip().strip("。")] if t.strip().strip("。") else []
    if len(cs) != 1 or (kind == "practice" and _Q.search(cs[0])) or not 4 <= len(cs[0]) <= kb.LIMITS[kind]:
        return None
    _init(db)
    rows = db.execute("SELECT l.id,l.text,m.replaced FROM team_learning l LEFT JOIN team_memory_meta m ON l.id=m.id WHERE role=?", (role,)).fetchall()
    key = _key(cs[0])
    if not key:
        return None
    for existing, original, replaced in rows:
        if _key(original) != key:
            continue
        # Only user corrections reinforce a rule. Model drafts must not reinforce themselves.
        if replaced:
            return None
        if cue or manual:
            db.execute(
                "INSERT INTO team_learning_signals(id,mentions,last_source,last_seen)"
                " VALUES(?,2,?,?) ON CONFLICT(id) DO UPDATE SET mentions=mentions+1,"
                " last_source=excluded.last_source,last_seen=excluded.last_seen",
                (existing, source, int(time.time())),
            )
        return existing if manual else None
    if len(rows) >= MAX_PER_ROLE:
        return None
    i = uuid.uuid4().hex
    db.execute(
        "INSERT INTO team_learning(id, role, text, source, created) VALUES(?,?,?,?,?)",
        (i, role, cs[0], source, int(time.time())),
    )
    db.execute("INSERT INTO team_memory_meta(id,kind) VALUES(?,?)", (i, kind))
    for previous in conflicts:
        db.execute("INSERT OR IGNORE INTO team_memory_conflicts VALUES(?,?)", (i, previous))
    return i


def observe(db, role, text, source, member=""):
    return _add(db, role, text, source, True, member, "personal" if member else "practice")


def suggest(db, role, text, source, **opts):
    return _add(db, role, text, source, False, **opts)


def items(db):
    _init(db)
    meta = {i: (kind, replaced) for i, kind, replaced in db.execute("SELECT * FROM team_memory_meta")}
    flagged = set(map(tuple, db.execute("SELECT * FROM team_memory_conflicts")))
    result = []
    for row in db.execute(_RANKED + " ORDER BY l.created, l.rowid"):
        item = dict(zip(_COLS, row))
        kind, replaced = meta.get(item["id"], ("practice", None))
        scope = item["role"]
        item.update(role=scope.split(".")[0], member=scope if "." in scope else "",
                    kind=kind, replacedBy=replaced, conflicts=[])
        if replaced:
            item["status"] = "archived"
        item["active"] = item["status"] == "approved" and item["rank"] <= TOP and _safe(item["text"])
        if item["status"] == "pending":
            item["rank"] = None
        result.append(item)
    for x in result:
        if x["status"] == "pending":
            x["conflicts"] = [dict(id=y["id"], text=y["text"]) for y in result
                              if y["status"] == "approved" and x["role"] == y["role"]
                              and x["member"] == y["member"]
                              and ((x["id"], y["id"]) in flagged or kb.conflict(x["text"], y["text"]))]
    return result


def decide(db, id, action, previous=None):
    if action not in ("approve", "delete", "pause", "pin", "unpin", "replace", "restore") or not isinstance(id, str):
        return False
    _init(db)
    row = db.execute("SELECT status,role,text FROM team_learning WHERE id=?", (id,)).fetchone()
    if not row:
        return False
    status, role, text = row
    entry = next(x for x in items(db) if x["id"] == id)
    if action == "delete":
        db.execute("DELETE FROM team_memory_conflicts WHERE proposal=? OR previous=?", (id,id))
        db.execute("DELETE FROM team_memory_meta WHERE id=?", (id,))
        db.execute("DELETE FROM team_learning_signals WHERE id=?", (id,))
        db.execute("DELETE FROM team_learning WHERE id=?", (id,))
    elif action == "restore":
        if not entry["replacedBy"]:
            return False
        db.execute("UPDATE team_memory_meta SET replaced=NULL WHERE id=?", (id,))
    elif action in ("approve", "replace"):
        if entry["status"] != "pending" or not _safe(text):
            return False
        current = sorted(x["id"] for x in entry["conflicts"])
        if action == "replace":
            if (not current or not isinstance(previous,list)
                    or not all(isinstance(k,str) for k in previous) or sorted(previous) != current):
                return False
            for key in current:
                db.execute("UPDATE team_learning SET status='pending' WHERE id=?", (key,))
                db.execute("UPDATE team_learning_signals SET pinned=0 WHERE id=?", (key,))
                db.execute("INSERT INTO team_memory_meta VALUES(?,'practice',?) "
                           "ON CONFLICT(id) DO UPDATE SET replaced=excluded.replaced", (key,id))
                db.execute("INSERT OR IGNORE INTO team_memory_conflicts VALUES(?,?)", (key,id))
        elif current:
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
        "SELECT text FROM (" + _RANKED + " WHERE l.role=? AND l.status='approved' AND COALESCE(m.kind,'practice')='practice')"
        " ORDER BY priority LIMIT ?", (role, TOP)
    )
    return [text for (text,) in rows if _safe(text)]


def approved(db, role, member=""):
    return [x for x in items(db) if x["role"] == role and x["member"] == member
            and x["status"] == "approved" and _safe(x["text"])]


def recall(db, role, member, query):
    """One immutable task snapshot. The assigned Agent filters by meaning in its existing call."""
    rows = [x for x in items(db) if x["role"] == role and x["status"] == "approved"
            and _safe(x["text"]) and (not x["member"] or x["member"] == member)]
    scores = kb.local_scores(query, rows)
    ordered = sorted(zip(rows, scores), key=lambda pair: (
        -pair[0]["pinned"], -pair[1], pair[0]["rank"]))
    result = {}
    for kind, field in (("practice", "reviewed_practices"), ("personal", "personal_memory"),
                        ("knowledge", "role_knowledge")):
        selected = [x["text"] for x, score in ordered if x["kind"] == kind
                    and (kind != "practice" or x["active"] or score >= .4)]
        if selected:
            result[field] = selected[:TOP]
    return result
