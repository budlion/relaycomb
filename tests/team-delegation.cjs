// Offline synthetic Mac bridge. No agents, repository writes or network requests.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');

async function main() {
  const browser = await chromium.launch({executablePath:process.argv[2]});
  try {
    const page = await browser.newPage();
    const errors = [], calls = [];
    let entries = [];
    page.setDefaultTimeout(3000);
    page.on('pageerror', e => { errors.push(e.message); console.error(e.message); });
    await page.route('**/*', route => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/') return route.fulfill({contentType:'text/html',body:'<div class="workbench"><div id="dock"></div></div>'});
      if (path === '/drafts') {
        const body = route.request().postDataJSON();
        if (body) entries = body.entries;
        return route.fulfill({json:{version:1, entries}});
      }
      if (!['/command.js','/directory.js','/drafts.js'].includes(path)) return route.abort();
      return route.fulfill({contentType:'text/javascript', body:readFileSync(join(__dirname,'../ui/team',path),'utf8')});
    });
    await page.exposeFunction('bridge', req => {
      calls.push(req);
      if (req.op === 'list') return {hosts:[
        {id:'unavailable',name:'Busy',base:'abcd',project:'w',ready:false},
        {id:'host',name:'Mini',base:'abcdef12',project:'x',ready:true,split:true,core:'claude',ui:'codex'},
        {id:'host2',name:'<img src=x>',base:'abcdef12',project:'y',ready:true},
      ]};
      if (req.op === 'send') {
        assert(entries.some(([group])=>group==='delegation'));
        if (req.goal === 'preflight') return {notSent:true};
        if (req.goal === 'test') throw Error('lost');
        if (req.goal === 'partial') return {localId:'T-7'};
        if (req.split) return {id:'T-4',localId:'T-5'};
        return {id:'T-3'};
      }
      if (req.op === 'open') return {ok:true};
      if (req.op === 'delivery') return {
        id:req.task, base:'abcdef12', rev:1, stamp:'current',
        docs:{pm:'# Example',design:'<svg></svg>',tech:'tech'},
        files:{'app.js':'ui'},patch:'diff --git app.js',check:{status:'passed'}
      };
      if (req.op === 'combine') {
        assert.equal(req.stamp,'current');
        return {id:'T-5',candidate:'c1'};
      }
      if (req.split) return {id:'T-4',localId:'T-5',state:'review',localState:'running',localReason:'正在开发'};
      if (calls.filter(item=>item.op==='status').length===2) return {id:req.task,state:'running',reason:'执行中'};
      return {id:req.key === calls[1].key ? 'T-1' : 'T-3',state:'review',reason:'可评审'};
    });
    async function start() {
      await page.goto('http://127.0.0.1/');
      await page.evaluate(async () => {
        const {createCommand} = await import('/command.js');
        const {loadDrafts} = await import('/drafts.js');
        window.webkit = {messageHandlers:{teamDispatch:{postMessage:window.bridge}}};
        window.data = {dispatchProject:'a',preview:'project',project:'book',writable:true,defaults:{},people:{},runs:[]};
        window.opened=[];
        window.command = createCommand({api: async () => ({base:'abcdef12',paths:{core:['Core.py'],ui:['View.py']}}),
          openDispatchDoc:doc=>opened.push(doc),openLocalDispatch:key=>opened.push(key),
          getData:()=>data,getTask:()=>null,ic:()=>'',esc:String,
          onContacts:()=>{},titles:{},getSelected:()=>null});
        await loadDrafts('example',()=>{});
        command.syncCommand();
      });
    }
    await start();
    const entry = page.locator('textarea');
    const preview = async goal => { await entry.fill('/委派 ' + goal); await entry.press('Enter'); };
    const ok = page.locator('[data-command=apply]');
    await preview('test');
    await ok.waitFor();
    const split = page.getByRole('checkbox',{name:'本机核心 · 远端界面'});
    assert.equal(await split.count(),0);
    assert.equal(await page.locator('select option').count(),2);
    assert.equal(await page.locator('img').count(),0);
    assert.deepEqual(calls.map(c=>c.op),['list']);
    await page.locator('select').selectOption('1');
    await ok.click();
    await page.getByText('刷新状态',{exact:true}).waitFor();
    assert.equal(await entry.inputValue(),'/委派 test');
    assert.equal(calls[1].project,'y');
    assert(!JSON.stringify(entries.filter(([group])=>group==='delegation')).includes('test'));
    await start();
    assert.equal(await entry.inputValue(),'/委派 test');
    await entry.press('Enter');
    await page.getByText('待评审').waitFor();
    await page.locator('.dispatch-summary summary').click();
    await page.getByText(/可评审/).waitFor();
    assert.equal(await page.locator('img').count(),0);
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.dispatch-summary[open]').count(),0);
    await page.getByText('查看任务').click();
    assert.deepEqual(calls.map(c=>c.op),['list','send','status','open']);
    assert.equal(calls[2].key,calls[1].key);
    assert.equal(calls[3].task,'T-1');
    await entry.fill('交给远程主机：other');
    await entry.press('Enter');
    await ok.click();
    await page.getByText('查看任务').waitFor();
    assert.equal(await entry.inputValue(),'');
    await page.getByText('进行中',{exact:true}).waitFor();
    await page.locator('.dispatch-summary summary').click();
    await page.getByText('待评审').waitFor({timeout:8000});
    assert.equal(await page.locator('.dispatch-summary[open]').count(),1);
    await page.getByText('查看交付').click();
    await page.getByText('查看差异').click();
    assert.equal(await page.getByText('合并为候选').count(),0);
    const enable = () => page.evaluate(()=>{data.execute=true;command.syncCommand()});
    await enable();
    await preview('split');
    await split.check();
    await page.getByText(/Mini · codex · View.py/).waitFor();
    await page.getByText(/两端分别规划/).waitFor();
    await page.locator('select').selectOption('1');
    assert.equal(await split.count(),0);
    await page.locator('select').selectOption('0');
    assert(!await split.isChecked());
    await split.check();
    await page.getByText(/Mini · codex · View.py/).waitFor();
    await ok.click();
    await page.getByText('本机任务').waitFor();
    const send=calls.find(item=>item.goal==='split');
    assert(send.split && calls.at(-1).split);
    await start();
    await enable();
    await preview('split');
    await page.getByText('远端任务').waitFor();
    assert.equal(calls.filter(item=>item.goal==='split').length,1);
    assert.equal(calls.at(-1).key,send.key);
    assert.equal(await page.locator('.dispatch-summary').count(),2);
    await page.getByText('查看交付').click();
    await page.getByText('设计稿',{exact:true}).click();
    await page.getByText('验证记录',{exact:true}).click();
    assert.equal(await page.getByText('合并为候选').count(),0);
    await page.getByText('查看差异').click();
    await page.getByText('合并为候选').click();
    await page.waitForFunction(()=>opened.includes('T-5'));
    const opened=await page.evaluate(()=>window.opened);
    assert.equal(opened[0].text,'<svg></svg>');
    assert.equal(opened[0].kind,'md');
    assert.equal(opened[1].kind,'text');
    assert.equal(opened[2].text,'diff --git app.js');
    assert.equal(calls.at(-1).key,send.key);
    assert.equal(calls.at(-1).op,'combine');
    assert(!JSON.stringify(entries).includes('diff --git'));
    await preview('partial');
    await split.check();
    await page.getByText(/Mini · codex · View.py/).waitFor();
    await ok.click();
    await page.getByText('本机任务').click();
    assert.equal(await page.evaluate(()=>opened.at(-1)),'T-7');
    assert.equal(await entry.inputValue(),'/委派 partial');
    console.log('PASS explicit split, reload status, document tabs, preview before combine, local-only partial receipt');
    await preview('preflight');
    await ok.click();
    await page.getByText(/本次未发送/).waitFor();
    assert.equal(await entry.inputValue(),'/委派 preflight');
    await preview('preflight');
    await ok.waitFor();
    await page.evaluate(()=>{data.remote=true;command.syncCommand()});
    assert.equal(await page.locator('[data-skill=delegate]').count(),0);
    assert.deepEqual(errors,[]);
    console.log('PASS explicit delegation, scoped journal, lost response, status-only recovery, task focus and remote visibility');
  } finally { await browser.close(); }
}
main().catch(e=>{console.error(e);process.exitCode=1});
