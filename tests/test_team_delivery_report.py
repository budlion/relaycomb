"""Owner-only report evidence must survive unrelated verification and restart."""
import json
import os
import unittest
from unittest.mock import patch
import test_team as fixture
from fs_team_store import Store
from fs_team_verify import Checks


class DeliveryEvidence(unittest.TestCase):
    def test_persisted_check_is_bound_to_owner_task_revision_base_and_candidate(self):
        team = fixture.Team()
        team.setUp()
        self.addCleanup(team.doCleanups)
        team.build()
        t = team.t()
        store = team.store
        self.assertNotIn('candidateCheck', store.view(local_files=True)['tasks'][0])
        Checks(store)

        def insert(token, **changes):
            record = dict(task=t['id'], rev=t['rev'], base=t['base'], candidate=t['candidate'],
                          status='passed', sourceSha256='abc', commands=[['node','--test']],
                          token=token, patch='secret', log='secret', goal='secret', parts={'a':'secret'})
            with store.db:
                store.db.execute('INSERT INTO local_checks VALUES(?, ?)', (token, json.dumps(dict(record, **changes))))

        def report(owner=True):
            return store.view(local_files=owner)['tasks'][0].get('candidateCheck')

        insert('old', status='failed')
        self.assertEqual(report()['status'], 'failed')
        insert('new', status='running')
        self.assertEqual(report()['status'], 'running')
        with store.db:
            store.db.execute("UPDATE local_checks SET data=replace(data,'running','passed') WHERE token='new'")
        self.assertEqual(report()['status'], 'passed')
        for key, other in [('task','T-2'),('rev',5),('candidate','other'),('base','another')]:
            insert(key, status='failed', **{key:other})
        for reopen in (False, True):
            if reopen:
                store = Store(store.root, store.path.parent)
                self.addCleanup(store.db.close)
            result = report()
            self.assertEqual(result['status'], 'passed')
            self.assertEqual(result['sourceSha256'], 'abc')
            self.assertEqual(result['commands'], [['node','--test']])
            self.assertFalse({'patch','goal','log','parts','token'} & result.keys())
            self.assertIsNone(report(False))

    @unittest.skipUnless(os.getenv('RELAY_VERIFY_MAC'), 'macOS process sandbox')
    def test_real_node_and_python_candidate_evidence(self):
        cases = {
            'js': ('module.exports = 1;\n', 'accept.test.js',
                   "const test = require('node:test');const assert = require('node:assert/strict');\n"
                   "test('sum', () => assert.equal(require('./a') + require('./b'), 2));\n"),
            'py': ('value = 1\n', 'test_sum.py',
                   "import a,b,unittest\nclass Sum(unittest.TestCase):\n"
                   "    def test_sum(self): self.assertEqual(a.value + b.value, 2)\n"),
        }
        for suffix, (updated, test, source) in cases.items():
            with self.subTest(language=suffix):
                team = fixture.Team()
                team.setUp()
                self.addCleanup(team.doCleanups)
                files = ['a.' + suffix, 'b.' + suffix]
                for name in files:
                    (team.root / name).write_text(updated.replace('1','0'))
                (team.root / test).write_text(source)
                if suffix == 'js':
                    (team.root / 'package.json').write_text('{}')
                fixture.git(team.root, 'add', '.')
                fixture.git(team.root, 'commit', '-m', 'failing integration check')
                team.id = team.create(core=files[:1], ui=files[1:])
                real = fixture.demo_transport

                def edit(stage, ctx):
                    if stage in ('core','ui'):
                        return json.dumps(dict(summary='updated', files={name:updated for name in ctx['files']}))
                    return real(stage, ctx)

                with patch.object(fixture, 'demo_transport', side_effect=edit):
                    team.build()
                checks = Checks(team.store)
                task = team.t()
                plan = checks.command(dict(op='planCheck', id=team.id, rev=task['rev'],
                                           goal='check sum', candidate=task['candidate']))
                checks.command(dict(op='startCheck',token=plan['token']))
                checks.worker.join(30)
                self.assertFalse(checks.worker.is_alive())
                row = next(t for t in team.store.view(local_files=True)['tasks'] if t['id']==team.id)
                check = row['candidateCheck']
                self.assertEqual(check['status'],'passed',checks.latest().get('message'))
                self.assertEqual(check['exitCode'],0)
                self.assertEqual(check['candidate'],task['candidate'])
                self.assertEqual((team.root / files[0]).read_text(),updated.replace('1','0'))
