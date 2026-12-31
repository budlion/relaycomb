"""Exercise the real Team scheduler with an isolated synthetic executable."""
import http.client
import json
import os
import threading
import time
import unittest
from unittest.mock import patch

import test_team as fixture
import fs_team
from fs_team_resources import slot, snapshot


class HostQueue(unittest.TestCase):
    def setUp(self):
        self.team = fixture.Team()
        self.team.setUp()
        self.addCleanup(self.team.doCleanups)
        root = self.team.root.parent
        env = patch.dict(os.environ, RELAYCOMB_CONFIG_DIR=str(root/'user'))
        env.start()
        self.addCleanup(env.stop)
        self.cli = root/'fake'
        self.cli.write_text("""#!/bin/sh
echo started >> "$0.log"
echo '{"result":"approved synthetic output"}'
""")
        self.cli.chmod(0o700)
        transport = fs_team.Transport(timeout=3)
        transport.bins['claude'] = str(self.cli)
        self.host = fs_team.Host(self.team.store, transport)
        self.host.start()
        self.addCleanup(self.host.close)
        self.server = fs_team.serve(self.host)
        self.addCleanup(self.server.server_close)
        threading.Thread(target=self.server.serve_forever, args=(.02,), daemon=True).start()
        self.addCleanup(self.server.shutdown)

    def get(self, path='/state', version='', viewer=False, invitation=None):
        conn = http.client.HTTPConnection(self.server.authority, timeout=3)
        try:
            token = invitation or (self.server.viewer if viewer else self.server.owner)
            conn.request('GET', path, headers={'Authorization':'Bearer '+token, 'If-None-Match':version})
            response = conn.getresponse()
            self.assertEqual(response.status, 200)
            return json.loads(response.read())
        finally:
            conn.close()

    def test_portfolio_requires_separate_opt_in(self):
        from fs_team_resources import price
        price(300)
        self.host.preview = "project"
        self.assertIn("estimate", self.get("/summary")["portfolio"])
        self.assertNotIn("portfolio", self.get("/summary", viewer=True))
        for extra, allowed in [({}, False), ({"sharePool":True}, True),
                               ({"mobile":True, "sharePool":True}, False), ({},False)]:
            invite = self.host.command(dict(op="shareStart",allowRun=True,**extra))["token"]
            summary = self.get("/summary", invitation=invite)
            self.assertEqual("portfolio" in summary, allowed)
            if allowed:
                self.assertNotIn("estimate",summary["portfolio"])
                self.assertNotIn("rate",summary["portfolio"])

    def wait(self, predicate):
        for _ in range(100):
            if predicate():
                return
            time.sleep(.05)
        self.fail('expected transition missing')

    def test_count_wait_cancel_then_admit(self):
        old = self.get()
        with slot('claude', threading.Event()):
            self.assertEqual(self.get(version=old['version'])['resources']['running'], 1)
            self.team.send('run',step='pm')
            self.host.wake.set()
            self.wait(lambda: self.host.waiting)
            state = self.get()
            self.assertNotIn('resources',self.get(viewer=True))
            self.assertEqual(state['queued'],1)
            self.assertEqual(self.get('/summary')['queued'],1)
            run = next(r for r in state['runs'] if r.get('resourceWait'))
            self.assertIn('Claude Code',run['resourceWait'])
            self.team.send('stop',run=run['id'])
            self.host.wake.set()
            self.wait(lambda: not self.host.waiting)
            self.assertEqual(snapshot()['recent'],1)
            self.assertFalse(self.cli.with_suffix('.log').exists())
            self.team.send('run',step='pm')
            self.host.wake.set()
            self.wait(lambda: self.host.waiting)
        self.wait(lambda: 'pm' in self.team.t()['done'])
        self.assertEqual(self.cli.with_suffix('.log').read_text(),'started\n')
        self.assertEqual(snapshot()['running'],0)
