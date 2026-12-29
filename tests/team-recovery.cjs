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
      // A keepalive flush on pagehide can outlive Playwright's route. Keep the
      // simulated outage in the document through its final save attempt.
      await page.evaluate(() => {
        const request = window.fetch.bind(window);
        window.fetch = (url, options) => url === '/drafts' && options?.method === 'POST'
          ? Promise.reject(new TypeError('offline')) : request(url, options);
      });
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
      // Escape schedules a native dialog close event. Wait through focus restoration
      // before selecting the composer text for deletion.
      await page.evaluate(() => {
        window.closedReview = new Promise(resolve =>
          document.querySelector('#modal').addEventListener('close', () => resolve(true), {once:true}));
      });
      await page.keyboard.press('Escape');
      await page.evaluate(() => window.closedReview);
      assert.equal(await page.locator('#rail .ticket').count(),0);
      await compose.fill('');
      assert.equal(await compose.inputValue(),'');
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
    // Seed a real owner-only SQLite project. Restart both browser and host for each phase.
    execFileSync('python3',['-ISB','-c',`
import sys
from pathlib import Path
sys.path.insert(0,'src')
from fs_team import project_store
with project_store(Path(sys.argv[1])) as store:
    ticket = store.change(dict(op="create", request="review", flow=1, title="review",
                          items=["review"],core=["a.txt"],ui=["b.txt"]),False)
    with store.tx():
        t=store.get(ticket)
        store.accept(t,"pm",1,dict(text="## Specification"+("\\n\\nRead this paragraph."*100)))
        store.accept(t,"design",1,dict(text="# Design"))
        store.log(t,"Synthetic review material")
`,projects[1]],{env});
    const attachment = {name:'proof.md',mimeType:'text/markdown',buffer:Buffer.from('# PRIVATE FILE BYTES')};
    await visit(projects[1],async(page,compose)=>{
      await page.click('.desk-review [data-desk=snooze]');
      await page.locator('#tabs .viewer-input').setInputFiles(attachment);
      await page.waitForSelector('#viewer .viewer-md');
      await page.click('#conversation [data-desk="doc:0"]');
      await page.click('#viewer .viewer-toggle');
      await page.locator('#viewer .viewer-body:not([hidden])').evaluate(el=>el.scrollTop=500);
      await compose.fill('评审草稿保留');
      assert.equal(await page.evaluate(()=>window.relayCombFlushDrafts()),true);
      const journal = await page.evaluate(async()=>{
        const res = await fetch('/drafts',{headers:{Authorization:'Bearer '+location.hash.slice(1)}});
        return res.text();
      });
      assert(journal.includes('proof.md'));
      assert(!journal.includes('PRIVATE FILE BYTES') && !journal.includes('Read this paragraph.'));
      // Hide before the debounce timer runs. This last offset must still be persisted.
      const saved = page.waitForResponse(r => r.url().endsWith('/drafts') &&
        r.request().method() === 'POST' && r.request().postData().includes('550'));
      await page.evaluate(() => {
        document.querySelector('#viewer .viewer-body:not([hidden])').scrollTop = 550;
        dispatchEvent(new PageTransitionEvent('pagehide'));
      });
      assert((await saved).ok());
    });
    await visit(projects[1],async(page,compose)=>{
      assert.equal(await compose.inputValue(),'评审草稿保留');
      assert.match(await page.locator('.desk-review').innerText(), /恢复提醒/);
      await page.click('.desk-review [data-desk=snooze]');
      assert.match(await page.locator('.desk-review').textContent(), /需开启调用/);
      assert.equal(await page.locator('#tabs .viewer-tab').count(),2);
      await page.waitForSelector('#viewer .viewer-source');
      assert.equal(await page.locator('#viewer .viewer-body:not([hidden])').evaluate(el=>el.scrollTop),550);
      await page.click('#tabs [data-local]');
      const retry = page.locator('#viewer .viewer-empty button');
      await retry.waitFor();
      await retry.click();
      await page.locator('#tabs .viewer-input').setInputFiles({...attachment,buffer:Buffer.from('wrong file')});
      await page.getByText('文件名或内容已变化',{exact:false}).waitFor();
      await retry.click();
      await page.locator('#tabs .viewer-input').setInputFiles(attachment);
      await page.locator('#viewer .viewer-md').filter({hasText:'PRIVATE FILE BYTES'}).waitFor();
      await page.click('.viewer-tab.viewer-on .viewer-tab-close');
      assert.equal(await page.evaluate(()=>window.relayCombFlushDrafts()),true);
    });
    await visit(projects[1],async(page)=>{
      assert.equal(await page.locator('#tabs .viewer-tab').count(),1);
      assert.equal(await page.locator('#tabs [data-local]').count(),0);
    });
    execFileSync('python3',['-ISB','-c',`
import sys
from pathlib import Path
sys.path.insert(0,'src')
from fs_team import project_store
with project_store(Path(sys.argv[1])) as store:
    with store.tx():
        t=store.get("T-1")
        store.log(t,"Superseded",dict(done=t["done"]))
        t.update(rev=2,done={})
        store.accept(t,"pm",2,dict(text="## Latest"))
        store.log(t,"New revision")
`,projects[1]],{env});
    await visit(projects[1],async(page,compose)=>{
      assert.equal(await compose.inputValue(),'');
      assert.equal(await page.locator('#viewer').isVisible(),false);
      await page.locator('#tabs .viewer-tab-label').filter({hasText:'旧版 r1'}).click();
      await page.locator('#viewer .viewer-source').filter({hasText:'Specification'}).waitFor();
      await page.click('#conversation [data-desk="doc:0"]');
      await page.locator('#viewer .viewer-md').filter({hasText:'Latest'}).waitFor();
      assert.equal(await page.locator('#tabs .viewer-tab').count(),2);
    });
    assert.deepEqual(errors,[]);
    console.log('PASS local host restart, owner draft restoration and isolation, failed save, versioned document tabs, archived review, source mode, scroll and attachment reselect');
  } finally {
    await browser.close();
    fs.rmSync(home,{recursive:true,force:true});
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
