// node tests/team-recovery.cjs /path/to/chrome — temporary local projects, calls disabled.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const { once } = require('node:events');
const { createInterface } = require('node:readline');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

async function main() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'TeamRecovery-'));
  const env = {PATH:process.env.PATH, HOME:home, GIT_CONFIG_NOSYSTEM:'1', TMPDIR:home};
  const browser = await chromium.launch({executablePath:process.argv[2]});
  const errors = [];
  const projects = ['a', 'b'].map(id => {
    const dir = path.join(home,id);
    fs.mkdirSync(dir);
    const git = (...args) => execFileSync('git', args, {cwd:dir,env});
    git('init','-q');
    git('-c','user.name=Test','-c','user.email=test@example.invalid','commit','--allow-empty','-qm','test');
    return dir;
  });

  async function visit(project, run) {
    const server = spawn('python3',['-ISB','src/fs_team_preview.py',project,'0'],{env,stdio:['pipe','pipe','inherit']});
    const lines = createInterface({input:server.stdout});
    const ready = Promise.race([once(lines,'line'),once(server,'exit').then(()=>[]) ]);
    const page = await browser.newPage({reducedMotion:'reduce'});
    page.setDefaultTimeout(5000);
    page.on('pageerror',e=>errors.push(e.message));
    try {
      const [url] = await ready;
      assert(url.startsWith('http://127.0.0.1:'));
      await page.goto(url);
      const compose = page.locator('#dock textarea');
      await compose.waitFor();
      await run(page,compose);
    } finally {
      await page.close();
      lines.close();
      const exited = server.exitCode == null ? once(server,'exit') : null;
      server.stdin.end();
      await exited;
    }
  }
  try {
    await visit(projects[0],async(page,compose)=>{
      await compose.fill('保留输入，不能自动发送');
      await page.click('#top [data-act=ask-panel]');
      await page.fill('#team-ask textarea','随手问的草稿');
      await page.keyboard.press('Escape');
      await page.click('#top [data-act=new]');
      await page.fill('[name=goal]','未登记需求');
      await page.keyboard.press('Escape');
      assert.equal(await page.evaluate(()=>window.relayCombFlushDrafts()),true);
      await page.route('**/drafts',route=>route.abort());
      await compose.fill('保存失败时留在当前窗口');
      assert.equal(await page.evaluate(()=>window.relayCombFlushDrafts()),false);
      assert.equal(await compose.inputValue(),'保存失败时留在当前窗口');
    });
    await visit(projects[1], async(page,compose)=>{
      assert.equal(await compose.inputValue(),'');
    });
    await visit(projects[0],async(page,compose)=>{
      assert.equal(await compose.inputValue(),'保留输入，不能自动发送');
      await page.click('#top [data-act=ask-panel]');
      assert.equal(await page.inputValue('#team-ask textarea'),'随手问的草稿');
      await page.keyboard.press('Escape');
      await page.click('#top [data-act=new]');
      assert.equal(await page.inputValue('[name=goal]'),'未登记需求');
      await page.keyboard.press('Escape');
      assert.equal(await page.locator('#rail .ticket').count(),0);
      await compose.fill('');
      assert.equal(await page.evaluate(()=>window.relayCombFlushDrafts()),true);
      const state = await page.evaluate(async()=>{
        const url = performance.getEntriesByType('resource').find(e=>e.name.endsWith('/viewer.js')).name;
        const { createViewer } = await import(url);
        const tabs = document.createElement('div'),view = document.createElement('div');
        document.body.append(tabs,view);
        const v = createViewer({tabs,view});
        const scope = (id,r)=>JSON.stringify(['demo',id,r]);
        const a = scope('A',1), a2 = scope('A',2), b = scope('B',1);
        v.switchScope(a,a,new Set([a,b]));
        v.open({id:'draft',title:'说明.md',text:'旧版内容'});
        v.switchScope(a,b,new Set([a,b]));
        const isolated = !tabs.querySelector('.viewer-tab');
        v.switchScope(b,a2,new Set([a2,b]));
        const old = tabs.querySelector('.viewer-tab-label');
        const graph = view.hidden;
        old.click();
        return [isolated, graph, old.textContent, view.querySelector('.viewer-title').textContent];
      });
      assert.deepEqual(state,[true,true,'旧版 r1 · 说明.md','旧版 r1 · 说明.md']);
      await page.evaluate(()=>{ File.prototype.text = async()=>{throw new Error('permission lost')}; });
      await page.locator('#tabs .viewer-input').setInputFiles({name:'denied.md',mimeType:'text/plain',buffer:Buffer.from('x')});
      await page.locator('#tabs .viewer-note button').waitFor();
    });
    await visit(projects[0],async(page,compose)=>assert.equal(await compose.inputValue(),''));
    assert.deepEqual(errors,[]);
    console.log('PASS local host restart, owner draft restoration and isolation, failed save, revision tabs and reselect');
  } finally {
    await browser.close();
    fs.rmSync(home,{recursive:true,force:true});
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
