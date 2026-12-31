// From the repo root: node tests/team-chat-state.cjs [chrome-path]. Synthetic preview only.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const { once } = require('node:events');

async function main() {
  const browser = await chromium.launch({ executablePath: process.argv[2] });
  const service = spawn('python3', ['-IB', 'src/fs_team_preview.py'], { stdio: ['pipe', 'pipe', 'inherit'] });
  const lines = createInterface({ input: service.stdout });
  try {
    const [url] = await Promise.race([
      once(lines, 'line'),
      once(service, 'exit').then(() => {
        throw Error('preview stopped');
      }),
    ]);
    assert(/^http:\/\/127\.0\.0\.1:\d+\/#[-\w]+$/.test(url));
    const page = await browser.newPage({ reducedMotion: 'reduce', viewport: {width:1440,height:860} });
    page.setDefaultTimeout(7500);
    let status = 'queued';
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.route('**/state', async route => {
      const response = await route.fetch({ headers: { ...route.request().headers(), 'if-none-match':'synthetic' } });
      const data = await response.json();
      for (const t of data.tasks) {
        const id = 'synthetic-' + t.id;
        const msg = {id,group:id,question:'@Aria 能解释一下布局吗？',role:'design',
          speaker:'Aria',member:'design.agy',rev:t.rev};
        if (status === 'failed') msg.error = '工具未登录，请重新登录。';
        if (status === 'returned') msg.answer = '我已说明布局。';
        if (status === 'failed' && t.done.design) {
          t.done.design.text = '交互说明\n~~~svg\n<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 920 560">\n' +
            '<g id="topbar"><rect width="920" height="46" fill="#161B22"/>\n\n' +
            '    <text x="20" y="30" font-size="22" fill="white" font-family="sans-serif">RelayComb · 协作图</text></g>' +
            '<g id="canvas-grid"><rect width="920" height="514" y="46" fill="#0D1117"/>' +
            '<line x1="250" y1="280" x2="650" y2="280" stroke="#4ADEAC" stroke-width="3" stroke-dasharray="8 6"/>' +
            '<circle cx="250" cy="280" r="88" fill="#12685c"/><circle cx="650" cy="280" r="88" fill="#1F6FEB"/>' +
            '<text x="250" y="290" text-anchor="middle" font-size="26" fill="white">产品经理</text>' +
            '<text x="650" y="290" text-anchor="middle" font-size="26" fill="white">设计师</text></g></svg>\n~~~';
          t.messages.push({...msg, id:id+'-old',group:id+'-old',error:'',question:'@Aria 给我看一下设计图'});
          data.runs.push({id:id+'-old',task:t.id,stage:'chat',rev:t.rev,tool:'agy',seat:'chat',status});
        }
        t.messages.push(msg);
        data.runs.unshift({id,task:t.id,stage:'chat',rev:t.rev,tool:'agy',seat:'chat',status,
          started:status === 'queued' ? null : Math.floor(Date.now()/1000)-1});
      }
      await route.fulfill({response,json:data});
    });
    await page.goto(url);
    const step = text => page.waitForSelector('#canvas [data-stage="design"][data-activity="'+text+'"]');
    await step('消息排队');
    await page.waitForSelector('.proofs img');
    status = 'running';
    await step('回复中');
    assert.equal(await page.getAttribute('#canvas [data-stage="design"]','data-status'),'已交付');
    if (process.env.O) await page.screenshot({path:process.env.O+'/reply.png'});
    status = 'failed';
    await step('回复失败');
    await page.waitForSelector('.desk-failure:has-text("工具未登录")');
    await page.waitForSelector('.thread [data-act="outputs:design"]');
    await page.getByText('查看设计图',{exact:true}).first().click();
    const art = page.locator('.viewer-md svg[role="img"]');
    await art.waitFor();
    assert.equal(await art.locator('text').first().textContent(),'RelayComb · 协作图');
    assert.equal(await art.locator('[id]').count(),0);
    await page.click('.viewer-toggle');
    assert.match(await page.locator('.viewer-source').textContent(), /id="topbar"/);
    await page.click('.viewer-toggle');
    await art.waitFor();
    const pendingDownload = page.waitForEvent('download');
    await page.click('.viewer-md .art-export');
    const file = await pendingDownload;
    const png = require('node:fs').readFileSync(await file.path());
    assert.equal(png.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
    assert.equal(png.readUInt32BE(16),1840);
    assert.equal(png.readUInt32BE(20),1120);
    if (process.env.O) require('node:fs').writeFileSync(process.env.O+'/synthetic.png',png);
    await art.click();
    await page.waitForSelector('dialog.art-zoom svg');
    await page.keyboard.press('Escape');
    if (process.env.O) await page.screenshot({path:process.env.O+'/design.png'});
    await page.locator('.viewer-tab [aria-label^="关闭"]').first().click();
    status = 'returned';
    await page.waitForSelector('#canvas [data-stage="design"][data-status="已交付"]:not([data-activity])');
    await page.waitForSelector('.desk-answer:has-text("已说明布局")');
    await page.unroute('**/state');
    const input = page.locator('#dock textarea');
    await input.fill('@设计师 重新生成设计图，并交付给我png我看一下设计效果');
    await input.press('Enter');
    await page.click('[data-command="apply"]');
    await step('临时任务中');
    if (process.env.O) await page.screenshot({path:process.env.O+'/side.png'});
    await page.getByText('查看临时交付',{exact:true}).first().click();
    await page.waitForSelector('.viewer-is-text:has-text("模拟回复")');
    assert.deepEqual(errors,[]);
    console.log('PASS chat queue, activity, failure message, delivery shortcut and return to delivered');
  } finally {
    lines.close();
    service.stdin.end();
    await browser.close();
  }
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
