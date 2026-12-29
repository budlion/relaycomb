"""Run from a trusted RelayComb Team checkout. No persistent database."""
import json, sqlite3, sys, tempfile
from pathlib import Path
here = Path(__file__).resolve().parent
repo = Path(sys.argv[1]).resolve() if len(sys.argv)>1 else here.parents[1]
sys.path.insert(0,str(repo/'src'))
import fs_team_profiles as profiles
from fs_team_model import validate_paths

def require(ok):
    if not ok:
        raise ValueError('Unexpected template or evidence result')

def rejects(fn):
    try:
        fn()
    except ValueError:
        return
    raise ValueError('Invalid input accepted')

def check(lang,root):
    db=sqlite3.connect(':memory:')
    data=json.loads((here/f'templates.{lang}.json').read_text())
    original=profiles.config(db)
    require(set(data)==set(profiles.GUIDES))
    task=dict(templates=profiles.config(db)['templates'], done=[], opinions={}, choices={})
    def put(task,key,val):
        profiles.patch_template(db,task,key,val,root,'0'*40)
    for k,v in data.items():
        require(v['kind']==('local' if k=='release' else 'role') and v['target']=='')
        put(task,k,v)
        require(profiles.instructions(task,k,'claude')[k]==v['instructions'])
    require(task['templates']==data and profiles.config(db)==original)
    task['done'].append('qa')
    rejects(lambda:put(task,'qa',data['qa']))
    rejects(lambda:put(None,'core',dict(data['core'],kind='git')))
    rejects(lambda:put(None,'ui',dict(data['ui'],instructions='x'*1201)))
    for k,v in data.items():
        put(None,k,v)
    require(profiles.config(db)['templates']==data)
    db.close()
    print(lang,len(data),'nodes, role instructions, request isolation, defaults, rejection checks PASS')

with tempfile.TemporaryDirectory() as root:
    for lang in ('zh','en'):
        check(lang,Path(root))
    validate_paths(['game/core/turn.gd'],['game/ui/hud.gd'])
    rejects(lambda:validate_paths(['game/core/turn.gd'],['game/core/turn.gd']))
    print('disjoint and conflicting script ownership PASS')
