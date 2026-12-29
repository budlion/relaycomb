"""Run with Python 3.11+, AsyncSSH, Go 1.26+, and optionally Playwright.
Uses the real mobile server with a test-only loopback listener and a temporary owner.
No LAN listener, saved secrets, user projects, or model calls.
"""
import asyncio
import base64
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import secrets
import subprocess
import tempfile
import asyncssh

here = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("fixture", here/"team-remote-acceptance.py")
fixture = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fixture)
env = dict(os.environ)


async def mobile(folder, server):
    url = "http://" + server.authority

    async def request(port, token, *, body=None, expected=200):
        def exchange():
            client = fixture.HTTPConnection(fixture.IP, port, timeout=8)
            try:
                headers = {"Host":server.authority, "Origin":url, "Content-Type":"application/json",
                           "Authorization":"Bearer "+token}
                if body:
                    client.request("POST","/command",json.dumps(body),headers)
                else:
                    client.request("GET","/state",headers=headers)
                reply = client.getresponse()
                assert reply.status == expected, (reply.status,expected)
                return json.loads(reply.read())
            finally:
                client.close()
        return await asyncio.to_thread(exchange)

    project = server.server_port
    token = (await request(project, server.owner, body=dict(op="shareStart")))["token"]
    proc = await asyncio.create_subprocess_exec(
        str(folder/"fixture"), "-test.run=^TestLoopbackFixture$", env={"TEAM_SSH_FIXTURE":"1"},
        stdin=asyncio.subprocess.PIPE,stdout=asyncio.subprocess.PIPE)
    def send(**kwargs):
        proc.stdin.write(json.dumps(kwargs).encode()+b"\n")
    async def event(name):
        data = json.loads(await asyncio.wait_for(proc.stdout.readline(),8))
        assert data["event"]==name
        return data

    try:
        send(port=project,token=token)
        qr=(await event("ready"))["qr"]
        prefix,version,host,ssh_port,dest,pin,code=qr.split(":")
        assert (prefix,version,host,dest)==("relaycomb-mobile","1",fixture.IP,str(project))
        assert token not in qr
        class Client(asyncssh.SSHClient):
            def validate_host_public_key(self, host, addr, port, key):
                digest=hashlib.sha256(key.public_data).digest()
                return base64.urlsafe_b64encode(digest).decode().rstrip("=")==pin

        async def connect(password):
            return await asyncssh.connect(host,int(ssh_port),username="team",password=password,
                    client_factory=Client,known_hosts=(),config=None,client_keys=[],agent_path=None,
                    preferred_auth="password",login_timeout=10)
        device=secrets.token_urlsafe(32)
        joining=asyncio.create_task(connect("pair:"+code+":"+device))
        await event("request")
        assert not joining.done()
        send(approve=True)
        command=dict(op="create",goal="移动端阅读进度",flow=1,request=secrets.token_hex(16))
        for initial in (True,False):
            conn=await joining if initial else await connect("resume:"+device)
            async with conn:
                await event("connected")
                reader,writer=await conn.open_connection(fixture.IP,1)
                assert await reader.readline()==token.encode()+b"\n"
                writer.close()
                async with await conn.forward_local_port(fixture.IP,0,fixture.IP,project) as tunnel:
                    local=tunnel.get_port()
                    state=await request(local,token)
                    assert state["remote"] and not state["allowRun"]
                    await request(local,token,body={"op":"approve"},expected=400)
                    task=(await request(local,token,body=command))["id"]
                    if initial:
                        first=task
                        if env.get("TEAM_MOBILE_BROWSER"):
                            # Seed review evidence without making model calls.
                            store = server.host.store
                            with store.tx():
                                item = store.get(task)
                                store.accept(item, "pm", 1, dict(text="## Specification" + "\n\nRead this paragraph." * 100))
                                store.accept(item, "design", 1, dict(text="# Design"))
                                store.log(item, "Synthetic mobile review")
                            # Make the requirement under review distinct from the default newest one.
                            await request(project,server.owner,body=dict(op="create",goal="另一条需求",
                                          flow=1,request=secrets.token_hex(16)))
                            # A single machine simulates two devices. Match the synthetic
                            # HTTP origin to the guest port for the duration of the UI pass.
                            original=server.authority
                            server.authority=f"127.0.0.1:{local}"
                            try:
                                test=await asyncio.create_subprocess_exec("node",str(here/"team-mobile.cjs"),
                                    env=dict(env,LOCAL_TEAM="http://"+server.authority+"/#"+token))
                                assert await test.wait()==0
                            finally:
                                server.authority=original
                    else:
                        assert task==first
                        await request(project,server.owner,body={"op":"shareStop"})
                        await request(local,token,expected=403)
            await event("disconnected")
        print("PASS mobile: manual approval, pinned SSH, bearer retrieval, project, resume, replay, revoke")
    finally:
        proc.stdin.close()
        await asyncio.wait_for(proc.wait(),8)


async def run(folder):
    subprocess.run(["go","test","-c","-o",str(folder/"fixture"),"."],cwd=here.parent/"macOS/TeamSSH",check=True)
    async def verify(folder,server,transport):
        if transport==fixture.ssh:
            await mobile(folder,server)
    fixture.verify=verify
    await fixture.main(folder)

if __name__=="__main__":
    if not __debug__:
        raise SystemExit("Run without -O")
    with tempfile.TemporaryDirectory(dir="/tmp") as tmp:
        asyncio.run(run(Path(tmp)))
