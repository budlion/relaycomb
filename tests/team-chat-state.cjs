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
    status = 'returned';
    await page.waitForSelector('#canvas [data-stage="design"][data-status="已交付"]:not([data-activity])');
    await page.waitForSelector('.desk-answer:has-text("已说明布局")');
    await page.unroute('**/state');
    const input = page.locator('#dock textarea');
    await input.fill('@设计师 临时任务：整理一个额外的界面方案');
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
