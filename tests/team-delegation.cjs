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
        {id:'host',name:'Mini',base:'abcdef12',project:'x',ready:true},
        {id:'host2',name:'<img src=x>',base:'abcdef12',project:'y',ready:true},
      ]};
      if (req.op === 'send') {
        assert(entries.some(([group])=>group==='delegation'));
        if (req.goal === 'preflight') return {notSent:true};
        if (req.goal === 'test') throw Error('lost');
        return {id:'T-3'};
      }
      if (req.op === 'open') return {ok:true};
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
        window.command = createCommand({getData:()=>data,getTask:()=>null,ic:()=>'',esc:String,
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
    assert.equal(await page.locator('select option').count(),2);
    assert.equal(await page.locator('img').count(),0);
    assert.deepEqual(calls.map(c=>c.op),['list']);
    await page.locator('select').selectOption('1');
    await ok.click();
    await page.getByText('刷新状态').waitFor();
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
