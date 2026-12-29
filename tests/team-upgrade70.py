"""Offline 6.3 -> working tree -> restored 6.3 acceptance. Run with python3 tests/team-upgrade70.py."""
import hashlib
from http.client import HTTPConnection
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import threading

BASE = "238795f40a922c2a5a10f91043242fa247bcbcbd"
ROOT = Path(__file__).resolve().parents[1]
CREATE = dict(op="create", request="v63-request", flow=1, goal="继续阅读")
DRAFTS = [["main", "T-1", "草稿"], ["review", "T-1:r1", "核对阅读位置"]]


def stage(label, source):
    sys.path.insert(0, str(source / "src"))
    from fs_team import Host, project_store, serve
    with project_store(Path("repo")) as store:
        host = Host(store)
        host.preview = "project"
        with serve(host) as server:
            host.start()
            thread = threading.Thread(target=server.serve_forever, args=(0.02,))
            thread.start()

            def request(path, payload=None, status=200, viewer=False):
                connection = HTTPConnection(server.authority, timeout=5)
                try:
                    headers = {"Authorization": "Bearer " + (server.viewer if viewer else server.owner),
                               "Origin": "http://" + server.authority, "Content-Type": "application/json"}
                    connection.request("POST" if payload else "GET", path,
                                       json.dumps(payload) if payload else None, headers)
                    response = connection.getresponse()
                    body = json.loads(response.read())
                    assert response.status == status, (label, path, response.status, body)
                    return body
                finally:
                    connection.close()

            try:
                assert server.server_address[0] == "127.0.0.1" and not host.control.invitations
                if label == "seed":
                    assert request("/command", CREATE) == {"id": "T-1"}
                    request("/drafts", dict(version=0, entries=DRAFTS))
                    task = store.get("T-1")
                    # Synthetic output uses the normal journal and handoff without invoking a provider.
                    store.change(dict(op="run", id=task["id"], request="fixture", step="pm",
                                      seq=task["seq"], rev=task["rev"]), True)
                    run = store.reserve()
                    store.started(run["id"], 1234)
                    assert store.finish(run["id"], "# 阅读\n恢复最后位置") == "returned"
                upgraded = label in {"upgrade", "restart"}
                assert bool(request("/summary").get("dispatchProject")) == upgraded
                request("/drafts", viewer=True, status=403)
                before = request("/state")
                assert not before["remote"] and not before["execute"]
                assert "草稿" not in json.dumps(before, ensure_ascii=False)
                assert request("/command", CREATE) == {"id": "T-1"}
                request("/command", dict(CREATE, goal="变更内容"), status=400)
                history = request("/flow-log/T-1/0/0")
                assert history["items"] and "恢复最后位置" in str(history)
                snapshot = Path("legacy.json")
                rows = dict(flow=history)
                for table in ("tasks", "events", "runs", "requests", "request_payloads"):
                    rows[table] = [list(row) for row in store.db.execute(
                        f"SELECT * FROM {table} ORDER BY rowid")]
                if label == "seed":
                    snapshot.write_text(json.dumps(rows))
                expected = json.loads(snapshot.read_text())
                if label == "restart":
                    for name in ("tasks", "events", "requests", "request_payloads"):
                        assert len(rows[name]) == len(expected[name]) + 1
                        rows[name].pop()
                assert rows == expected
                if label != "restart":
                    assert request("/drafts") == dict(version=1, entries=DRAFTS)
                new = dict(CREATE, request="v70-request", goal="增加搜索")
                extended = DRAFTS + [["delegation", "sample", "receipt-only"]]
                if upgraded:
                    if label == "upgrade":
                        request("/drafts", dict(version=1, entries=extended))
                        Path("identity").write_text(before["dispatchProject"])
                    assert Path("identity").read_text() == before["dispatchProject"]
                    assert request("/command", new) == {"id": "T-2"}
                    assert request("/drafts") == dict(version=2, entries=extended)
                    assert store.summary()["total"] == 2
                else:
                    assert store.summary()["total"] == 1
                    assert not store.db.execute("SELECT 1 FROM sqlite_master WHERE name='delegation_identity'").fetchone()
                assert store.db.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
                print(f"PASS {label}: localhost, drafts, history, receipt replay, integrity", flush=True)
            finally:
                server.shutdown()
                thread.join()
                host.close()


def main(folder):
    home = folder / "home"
    home.mkdir()
    config = folder / "config"
    repo = folder / "repo"
    env = dict(HOME=str(home), PATH=os.environ["PATH"], GIT_CONFIG_NOSYSTEM="1",
               RELAYCOMB_CONFIG_DIR=str(config), CODEX_HOME=str(home / "codex"),
               CLAUDE_CONFIG_DIR=str(home / "claude"))
    old = folder / "old"
    old.mkdir()
    archive = subprocess.check_output(["git", "archive", BASE, "src", "docs/Godot"], cwd=ROOT)
    subprocess.run(["tar", "-xf", "-"], cwd=old, input=archive, check=True)
    code = hashlib.sha256()
    for path in sorted((ROOT / "src").glob("fs_team*.py")):
        code.update(path.name.encode() + b"\0" + path.read_bytes())
    print(f"6.3 {BASE} -> working tree fs_team*.py SHA256 {code.hexdigest()}", flush=True)

    def run(*cmd):
        subprocess.run(cmd, cwd=folder, env=env, check=True, timeout=40)

    def check(label, source):
        run(sys.executable, "-IB", str(Path(__file__).resolve()), label, str(source))

    run("git", "init", "--template=", "-q", str(repo))
    (repo / "search.py").write_text("query = ''\n")
    run("git", "-C", str(repo), "add", ".")
    run("git", "-C", str(repo), "-c", "user.name=Fixture", "-c", "user.email=test@example.invalid",
        "commit", "-qm", "base")
    check("seed", old)
    # Each service process exits before copying all files, including any WAL companions.
    shutil.copytree(config, folder / "backup")
    check("upgrade", ROOT)
    check("restart", ROOT)
    config.rename(folder / "saved-newer")
    shutil.copytree(folder / "backup", config)
    check("rollback", old)
    assert not subprocess.check_output(["git", "-C", str(repo), "status", "--porcelain"], env=env)
    print("PASS original checkout unchanged, restored pre-upgrade snapshot, no remote connections")


if __name__ == "__main__":
    if not __debug__:
        raise SystemExit("Run without -O to enable assertions")
    if len(sys.argv) == 1:
        with tempfile.TemporaryDirectory() as tmp:
            main(Path(tmp).resolve())
    elif (len(sys.argv) == 3 and sys.argv[1] in {"seed", "upgrade", "restart", "rollback"}
          and os.environ.get("RELAYCOMB_CONFIG_DIR") == str(Path.cwd() / "config")
          and os.environ.get("HOME") == str(Path.cwd() / "home")):
        stage(sys.argv[1], Path(sys.argv[2]))
    else:
        raise SystemExit("Run without arguments to create an isolated project")
