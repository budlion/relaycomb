"""Loopback transport acceptance. Run with Python 3.11+ and asyncssh in a disposable venv.

Uses OpenSSH and openssl on PATH. No configured accounts, model calls, or external hosts.
A second local listener substitutes for the guest's separate port namespace.
"""

import asyncio
from contextlib import AsyncExitStack, asynccontextmanager
from http.client import HTTPConnection
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import threading
import uuid

import asyncssh

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
import fs_team_tunnel as tunnel
from fs_team import Host, Store, serve, Transport
from fs_team_resources import price

IP = "127.0.0.1"


def port():
    with socket.socket() as sock:
        sock.bind((IP, 0))
        return sock.getsockname()[1]


async def stop(proc):
    if proc.returncode is None:
        proc.terminate()
        try:
            await asyncio.wait_for(proc.wait(), 3)
        except TimeoutError:
            proc.kill()
            await proc.wait()


async def spawn(stack, *args):
    proc = await asyncio.create_subprocess_exec(
        *args, stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE
    )
    stack.push_async_callback(stop, proc)
    return proc


@asynccontextmanager
async def tls(folder, project, token, endpoint):
    cmd = [sys.executable, "-ISB", tunnel.__file__]
    addr = f"{IP}:{endpoint}"
    async with AsyncExitStack() as stack:
        relay = await spawn(stack, *cmd, "serve", "--listen", addr,
                            "--cert", folder / "cert", "--key", folder / "key")
        assert await asyncio.wait_for(relay.stdout.readline(), 5) == b"READY\n"
        host = await spawn(stack, *cmd, "host", addr, str(project))
        host.stdin.write(token.encode() + b"\n")
        assert await asyncio.wait_for(host.stdout.readline(), 5) == b"READY\n"
        link = await tunnel.connect("join", addr, project, token.encode())
        stack.push_async_callback(link.close)
        reader = asyncio.create_task(link.receive())
        async with await asyncio.start_server(link.browser, IP, 0) as listener:
            try:
                yield listener.sockets[0].getsockname()[1]
            finally:
                await stop(relay)
                await asyncio.wait_for(asyncio.gather(reader, host.wait(), return_exceptions=True), 5)


@asynccontextmanager
async def ssh(folder, project, _token, endpoint):
    key = asyncssh.read_private_key(folder / "host")
    user = asyncssh.read_private_key(folder / "id")
    jump = port()
    connections = []

    class Jump(asyncssh.SSHServer):
        def connection_made(self, conn):
            connections.append(conn)

        def public_key_auth_supported(self):
            return True

        def validate_public_key(self, username, public):
            return username == "synthetic" and public == user.convert_to_public()

        def server_requested(self, host, number):
            return host == IP and number == jump

        def connection_requested(self, host, number, *args):
            return host == IP and number == jump

    async with await asyncssh.create_server(Jump, IP, endpoint, server_host_keys=[key]) as service:
        (folder / "hosts").write_bytes(
            f"[{IP}]:{service.get_port()} ".encode() + key.export_public_key()
        )
        config = folder / "ssh_config"
        config.write_text(f"""Host fixture
 HostName {IP}
 User synthetic
 Port {service.get_port()}
 UserKnownHostsFile {folder}/hosts
 GlobalKnownHostsFile /dev/null
 IdentityAgent none
 IdentitiesOnly yes
 IdentityFile {folder}/id
 UpdateHostKeys no
""")
        guest = port()
        async with AsyncExitStack() as stack:
            masters = []
            for side, listen, dest in [("-R", jump, project), ("-L", guest, jump)]:
                ctl = folder / (side + uuid.uuid4().hex[:5])
                args = ["ssh", "-NT", "-S", ctl, "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes",
                        "-o", "PasswordAuthentication=no", "-o", "KbdInteractiveAuthentication=no",
                        "-o", "ForwardAgent=no", "-o", "ForwardX11=no", "-o", "ExitOnForwardFailure=yes",
                        "-o", "PermitLocalCommand=no", "-o", "ConnectTimeout=10", "-o", "ServerAliveInterval=10",
                        "-o", "ServerAliveCountMax=2", "-o", "GatewayPorts=no"]
                proc = await spawn(stack, *args, "-F", config, "-o", "ControlMaster=yes",
                                   "-o", "ControlPersist=no", "-o", "ClearAllForwardings=yes", "--", "fixture")
                masters.append(proc)
                async with asyncio.timeout(6):
                    while not ctl.exists():
                        assert proc.returncode is None, "SSH master exited before forwarding"
                        await asyncio.sleep(0.02)
                forward = await spawn(stack, *args, "-F", "/dev/null", "-O", "forward", side,
                                      f"{IP}:{listen}:{IP}:{dest}", "--", "fixture")
                assert await asyncio.wait_for(forward.wait(), 5) == 0
            yield guest
            for conn in connections:
                conn.abort()
            await asyncio.wait_for(asyncio.gather(*(p.wait() for p in masters)), 5)


async def verify(folder, server, transport):
    async def request(local, token, path="/state", *, op=None, status=200, **fields):
        def exchange():
            client = HTTPConnection(IP, local, timeout=5)
            try:
                headers = {"Host": server.authority, "Origin": "http://" + server.authority,
                           "Authorization": "Bearer " + token, "Content-Type": "application/json"}
                if op:
                    data = {"op": op, "request": uuid.uuid4().hex, **fields}
                    client.request("POST", "/command", json.dumps(data), headers)
                else:
                    client.request("GET", path, headers=headers)
                reply = client.getresponse()
                body = reply.read()
                assert reply.status == status, (transport.__name__, op or path, reply.status, status)
                if status == 200:
                    return body if path.endswith(".js") else json.loads(body)
            finally:
                client.close()

        return await asyncio.to_thread(exchange)

    project = server.server_port
    endpoint = port()
    if transport == ssh:
        for name in ("host", "id"):
            asyncssh.generate_private_key("ssh-ed25519").write_private_key(folder / name)
            (folder / name).chmod(0o600)
    token = (await request(project, server.owner, op="shareStart", sharePool=True))["token"]
    original = await request(project, server.owner)
    command = dict(op="create", goal=f"合成测试 {transport.__name__}", flow=1, request=uuid.uuid4().hex)
    async with transport(folder, project, token, endpoint) as local:
        state = await request(local, token)
        assert state["remote"] and not state["allowRun"] and not state["execute"]
        metrics = (await request(local, token, "/summary"))["portfolio"]
        assert metrics["limit"] == 3 and "estimate" not in metrics
        assert (await request(project, server.owner, "/summary"))["portfolio"]["host"] == metrics["host"]
        await request(local, token, op="setRate", rate=1, status=403)
        await request(local, token, op="approve", status=400)
        task = (await request(local, token, **command))["id"]
        assert task in {t["id"] for t in (await request(local, token))["tasks"]}
    # The transport dropped. Rejoin with the original authorization and replay a lost receipt.
    async with transport(folder, project, token, endpoint) as local:
        assert (await request(local, token, **command))["id"] == task
        state = await request(local, token)
        assert len(state["tasks"]) == 1 + len(original["tasks"])
        assert state["remote"] and not state["allowRun"] and not state["execute"]
        history = "/flow-log/T-1/0/0"
        assert (await request(project, server.owner, history))["task"] == "T-1"
        await request(local, token, history, status=502 if transport == tls else 403)
        await request(local, token, "/drafts", status=502 if transport == tls else 403)
        assert await request(local, token, "/review-insights.js")
        await request(project, server.owner, op="shareStop")
        await request(local, token, status=403)
    # Use a fresh execution grant. No worker thread is started in this fixture.
    token = (await request(project, server.owner, op="shareStart", allowRun=True))["token"]
    async with transport(folder, project, token, endpoint) as local:
        info = await request(local, token, "/summary")
        assert info["dispatchReady"]
        receipt = dict(key=str(uuid.uuid4()), project=info["dispatchProject"])
        send = dict(op="delegate", base=info["dispatchBase"], goal="合成委派", **receipt)
        delegated = await request(local, token, **send)
    async with transport(folder, project, token, endpoint) as local:
        result = await request(local, token, op="delegateStatus", **receipt)
        assert result["id"] == delegated["id"] and result["state"] == "running"
        assert await request(local, token, **send) == delegated
        await request(local, token, op="coreStart", **receipt, status=400)
        # Exercise the actual tunnel with synthetic outputs, never a model.
        from test_team import demo_transport
        store = server.host.store
        def drain():
            while run := store.reserve():
                store.started(run["id"], 1234)
                text = demo_transport(run["stage"], json.loads(run["input"]))
                assert store.finish(run["id"], text) == "returned"
        drain()
        t = store.get(delegated["id"])
        await request(project, server.owner, op="approve", id=t["id"], rev=t["rev"], seq=t["seq"])
        drain()
        t = store.get(t["id"])
        await request(project, server.owner, op="integrate", id=t["id"], rev=t["rev"], seq=t["seq"])
        report = await request(local, token, op="delegateDelivery", **receipt)
        assert report["id"] == t["id"] and report["patch"] and report["docs"]["design"]
        assert report["check"] is None and report["stamp"]
        subprocess.run(["git", "apply", "--check", "-"], input=report["patch"].encode(),
                       cwd=store.root, check=True)
        assert not subprocess.check_output(["git","status","--porcelain"], cwd=store.root)
        print("PASS", transport.__name__, "returned design, applicable diff, no fabricated check")
        await request(project, server.owner, op="shareStop")
        await request(local, token, **send, status=403)
    print(f"PASS {transport.__name__}: delegation, reconnect, replay, revoke")
    print(f"PASS {transport.__name__}: {task}, disconnect/rejoin, replay once, private history denied, JS, revoke")


async def main(folder):
    os.environ.clear()
    os.environ.update(HOME=str(folder), PATH="/usr/bin:/bin:/opt/homebrew/bin",
                      SSL_CERT_FILE=str(folder / "cert"), GIT_CONFIG_NOSYSTEM="1")
    subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
                    "-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1",
                    "-keyout", folder / "key", "-out", folder / "cert"], check=True, stderr=subprocess.PIPE)
    source = folder / "repo"
    source.mkdir()
    subprocess.run(["git", "init", "-q", "--template="], cwd=source, check=True)
    subprocess.run(["git", "-c", "user.name=Fixture", "-c", "user.email=test@example.invalid",
                    "commit", "--allow-empty", "-qm", "Base"], cwd=source, check=True)
    store = Store(source, folder / "private")
    class Synthetic(Transport):
        def call(self,*args,**kwargs):
            raise AssertionError("No provider calls allowed")
    os.environ["RELAYCOMB_CONFIG_DIR"] = str(folder / "isolated")
    host = Host(store, Synthetic())
    store.available = {"claude"}  # Synthetic seats only.
    price(25)
    host.preview = "project"
    host.store.recover(execute=True)
    server = serve(host)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        for transport in (tls, ssh):
            await verify(folder, server, transport)
    finally:
        server.shutdown()
        server.server_close()
        host.close()
        store.db.close()


if __name__ == "__main__":
    if not __debug__:
        raise SystemExit("Run without -O for acceptance assertions")
    with tempfile.TemporaryDirectory(dir="/tmp") as tmp:
        asyncio.run(main(Path(tmp)))
