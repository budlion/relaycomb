// Standalone synthetic member form. No providers, accounts, application state or file writes.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');

async function main() {
  const browser = await chromium.launch({executablePath:process.argv[2]});
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    const script = readFileSync(join(__dirname, '../ui/team/setup.js'), 'utf8');
    await page.evaluate(async source => {
      const {createSetup} = await import('data:text/javascript;charset=utf-8,' + encodeURIComponent(source));
      window.data = {
        defaults:{core:['claude']}, templates:{core:{skill:'core'}}, skills:{core:{name:'核心逻辑'}},
        available:['claude','agy','codex'], writable:true, remote:false, resources:{providers:{}},
        learning:[
          ...Array.from({length:6}, (_,i) => ({role:'core',status:'approved',text:'准则'+i,created:i})),
          {role:'core',status:'approved',text:'<img id="injected">',created:6},
          {role:'core',status:'pending',text:'不应暴露',created:7},
          {role:'design',status:'approved',text:'其他角色',created:8},
        ],
      };
      window.task = null;
      document.body.innerHTML = '<div class="pickers">' + data.available.map(id =>
        '<input type="checkbox" name="agents" value="'+id+'" '+(id==='codex'?'':'checked')+'>').join('') + '</div>';
      const esc = s => String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
      const setup = createSetup({getData:()=>data,esc,api:()=>{throw Error('unexpected mutation')}});
      window.redraw = setup.bindMemberRecommendation(document.body,'core',()=>task);
    }, script);
    const selected = () => page.locator(':checked').evaluateAll(items => items.map(i => i.value));
    const apply = page.locator('[data-recommend]');
    assert.equal(await apply.textContent(),'仅选 Codex');
    assert.deepEqual(await selected(),['claude','agy']);
    assert.deepEqual(await page.locator('li').allTextContents(),['<img id="injected">','准则5','准则4','准则3','准则2']);
    assert.equal(await page.locator('#injected').count(),0);
    await page.evaluate(()=>{data.learning[0].rank=1;data.learning[0].active=true;
      data.learning.slice(1).forEach((item,i)=>{item.rank=i+2;item.active=i<4});redraw()});
    assert.deepEqual(await page.locator('li').allTextContents(),['准则0','准则1','准则2','准则3','准则4']);
    await page.evaluate(()=>{data.resources.providers.codex = {reason:'登录失败'};});
    await apply.click();
    assert.deepEqual(await selected(),['claude','agy']);
    assert.equal(await apply.textContent(),'仅选 Claude Code');
    await apply.click();
    assert.deepEqual(await selected(),['claude']);
    assert.deepEqual(await page.evaluate(()=>data.defaults.core),['claude']);
    await page.evaluate(()=>{window.task={templates:{core:{skill:'apple'}}};redraw()});
    assert.equal(await apply.textContent(),'仅选 Antigravity');
    await page.evaluate(()=>{data.resources.providers.agy={busy:1};redraw()});
    assert.equal(await apply.textContent(),'仅选 Claude Code');
    await page.evaluate(()=>{data.available=['agy'];redraw()});
    assert.match(await page.locator('.info').innerText(),/需排队/);
    await page.evaluate(()=>{data.remote=true;data.allowRun=false;redraw()});
    assert.equal(await page.locator('li').count(),0);
    await apply.click();
    assert.deepEqual(await selected(),['claude']);
    await page.evaluate(()=>{data.available=[];redraw()});
    assert.equal(await apply.count(),0);
    assert.deepEqual(errors,[]);
    console.log('PASS skill-aware member picks, readiness, stale confirmation, no write, approved hints, remote privacy');
  } finally { await browser.close(); }
}
main().catch(e=>{console.error(e);process.exitCode=1});
