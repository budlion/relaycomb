"""Offline Store upgrade and backup restore against the pre-dispatch baseline."""
from pathlib import Path
import os
import sqlite3
import subprocess
import sys
import tempfile

baseline = 'c8e25d2'
root = Path(__file__).resolve().parents[1]
with tempfile.TemporaryDirectory() as folder:
    home = Path(folder)
    old = home / 'old'
    old.mkdir()
    for name in subprocess.check_output(['git','ls-tree','--name-only',baseline+':src'],cwd=root,text=True).splitlines():
        if name.endswith('.py'):
            (old/name).write_bytes(subprocess.check_output(['git','show',baseline+':src/'+name],cwd=root))
    env = dict(os.environ, RELAYCOMB_CONFIG_DIR=str(home/'config'))
    project = home/'fixture'
    project.mkdir()
    for args in (['init','-q'],['-c','user.name=Demo','-c','user.email=demo@example.invalid','commit','--allow-empty','-qm','first']):
        subprocess.run(['git',*args],cwd=project,check=True)
    def run(src, action):
        subprocess.run([sys.executable,'-IB','-c',"""
from pathlib import Path
import sys
sys.path.insert(0,sys.argv[1])
from fs_team_store import Store
store=Store(Path('fixture'),Path('db'))
draft=[['review','T-1','synthetic draft']]
if sys.argv[2]=='seed':
    store.change(dict(op='create',request='one',flow=1,title='upgrade',items=['A'],core=['a.py'],ui=['b.html']),False)
    store.private_drafts(dict(version=0,entries=draft),write=True)
    with store.tx():
        t=store.get('T-1')
        store.accept(t,'pm',1,dict(text='# Prior review'))
        store.log(t,'prior review')
assert store.private_drafts()['entries']==draft
assert store.get('T-1')['done']['pm']['text']=='# Prior review'
assert store.db.execute('PRAGMA integrity_check').fetchone()[0]=='ok'
assert bool(store.db.execute("SELECT 1 FROM sqlite_master WHERE name='dispatch_attempts'").fetchone())==(sys.argv[2]=='upgrade')
store.db.close()
""",str(src),action],cwd=home,env=env,check=True)
    run(old,'seed')
    def copy(source,dest):
        a=sqlite3.connect(source)
        b=sqlite3.connect(dest)
        try:
            a.backup(b)
        finally:
            b.close()
            a.close()
    db=home/'db'/'team.sqlite3'
    copy(db,home/'backup')
    run(root/'src','upgrade')
    copy(home/'backup',db)
    run(old,'restore')
    print('PASS prior project, review, draft, SQLite integrity, upgrade and rollback')
