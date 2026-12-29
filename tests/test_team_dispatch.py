"""Synthetic cross-tool isolation, no live providers."""
import os
from pathlib import Path
import sys
import tempfile
import threading
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
import fs_team_resources as queue
from fs_team_worker import Transport, ToolFailure


class Dispatch(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        env = patch.dict(os.environ, RELAYCOMB_CONFIG_DIR=tmp.name)
        env.start()
        self.addCleanup(env.stop)
        self.stop = threading.Event()
        queue.register_project('synthetic')

    def test_local_pause(self):
        queue.control('project', True)
        queue.register_project('other')
        self.assertFalse(queue.snapshot()['projectPaused'])
        queue.register_project('synthetic')
        self.assertTrue(queue.snapshot()['projectPaused'])
        self.blocked('项目已暂停')
        queue.control('project', False)
        queue.control('all', True)
        self.blocked('主机已暂停')
        queue.control('all', False)
        with queue.slot('claude', self.stop):
            self.assertEqual(queue.snapshot()['running'], 1)

    def blocked(self, reason):
        messages = []
        def receive(text):
            messages.append(text)
            self.stop.set()
        with self.assertRaisesRegex(ValueError, '停止排队'):
            with queue.slot('claude', self.stop, progress=receive):
                self.fail('paused process started')
        self.stop.clear()
        self.assertIn(reason, messages[0])

    def test_provider_pause(self):
        transport = Transport()
        transport.bins['claude'] = '/synthetic'
        with patch.object(transport, '_invoke', side_effect=ToolFailure('登录失效或凭据无效')):
            with self.assertRaises(ToolFailure):
                transport.call('claude', 'pm', {}, 'test', None, self.stop)
        self.blocked('登录失效')
        with queue.slot('codex', self.stop):
            self.assertEqual(queue.snapshot()['providers']['codex']['busy'], 1)
        queue.control('claude', False)
        with queue.slot('claude', self.stop):
            self.assertFalse(queue.snapshot()['providers']['claude']['reason'])

    def test_backoff(self):
        for category, expected in [('login',[None]*4), ('temporary',[0,15,60,60]), ('throttled',[60,120,300,300])]:
            self.assertEqual([queue.cooldown(category, i) for i in range(1,5)], expected)
        with patch('fs_team_resources.time.time',return_value=2000):
            queue.outcome('claude', 'throttled')
            self.assertEqual(queue.snapshot()['providers']['claude']['until'],2060)
        with patch('fs_team_resources.time.time',return_value=2061):
            self.assertFalse(queue.snapshot()['providers']['claude']['reason'])
            queue.outcome('claude', 'throttled')
            self.assertEqual(queue.snapshot()['providers']['claude']['until'],2181)
            queue.outcome('claude', None)
            self.assertFalse(queue.snapshot()['providers']['claude']['reason'])

    def test_three_bypasses_then_oldest_first(self):
        import subprocess
        worker = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(30)"])
        self.addCleanup(worker.wait)
        self.addCleanup(worker.terminate)
        queue.set_priority(True)
        with queue.database() as db, db:
            db.execute("INSERT INTO queue(owner,tool,label) VALUES(?, 'agy','older')", (worker.pid,))
        for n in range(3):
            with queue.slot('agy',self.stop):
                self.assertEqual(queue.snapshot()['running'],1)
        self.blocked('等待调度')
        self.assertTrue(queue.snapshot()['priority'])
        queue.set_priority(False)
        self.assertFalse(queue.snapshot()['priority'])

    def test_portfolio_totals_and_cost_isolation(self):
        before = queue.portfolio()
        self.assertNotIn('estimate', before)
        for invalid in [True, -1, 1000001, 1.23]:
            with self.assertRaises(ValueError):
                queue.price(invalid)
        queue.price(125)
        with queue.slot('agy', self.stop) as register:
            register(os.getpid())
            register(os.getpid())
            self.assertEqual(queue.portfolio()['busy'],1)
            self.assertEqual(queue.portfolio()['starts'],1)
        with self.assertRaisesRegex(RuntimeError,'test'), queue.slot('codex', self.stop) as register:
            register(os.getpid())
            raise RuntimeError('test')
        with queue.slot('codex', self.stop) as register:
            register(os.getpid())
            register.failed = True
        with queue.slot('claude', self.stop):
            pass  # never launched
        stats = queue.portfolio()
        self.assertEqual([stats[k] for k in ('starts','completed','failed','estimate')],[3,1,2,3.75])
        self.assertNotIn('estimate',queue.portfolio(remote=True))
        queue.register_project('other')
        self.assertEqual(queue.portfolio()['host'],before['host'])
        self.assertEqual(queue.portfolio()['starts'],0)
        self.assertNotIn('estimate',queue.portfolio())
        queue.register_project('synthetic')
        self.assertEqual(queue.portfolio()['starts'],3)
        queue.price(None)
        self.assertNotIn('estimate',queue.portfolio())
