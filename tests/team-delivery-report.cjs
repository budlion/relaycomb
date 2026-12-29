// Synthetic state transitions only. No approvals reach the demo service.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const { once } = require('node:events');

async function main() {
  const browser = await chromium.launch({ executablePath: process.argv[2] });
  const service = spawn('python3', ['-IB', 'src/fs_team_preview.py'], { stdio: ['pipe','pipe','inherit'] });
  const lines = createInterface({ input: service.stdout });
  try {
    const [url] = await Promise.race([
      once(lines, 'line'),
      once(service, 'exit').then(() => { throw Error('preview stopped'); }),
    ]);
    assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/#[-\w]+$/);
    const page = await browser.newPage();
    page.setDefaultTimeout(12000);
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.route('**/state', async route => {
      const response = await route.fetch({headers:{...route.request().headers(),'if-none-match':''}});
      if (response.status() !== 200) return route.fulfill({response});
      const data = await response.json();
      for (const t of data.tasks) {
        t.done.approve = {text:'批准修订方案'};
        t.ready = ['tech'];
        t.done.design = {text:'# 设计图'};
        t.done.pm = {text:'风险：读写冲突'};
        t.goal = '<img src=x> 中断后恢复进度';
      }
      return route.fulfill({response,json:data});
    });
    await page.goto(url);
    const report = page.locator('#conversation [data-desk^="doc:"]').first();
    await report.waitFor();
    assert.match(await report.innerText(), /交付报告/);
    await report.click();
    await page.locator('#viewer').getByText('暂无发布回执').first().waitFor();
    const content = await page.locator('#viewer').innerText();
    for (const s of ['风险与待核对项','读写冲突','中断后恢复进度','批准修订方案','已采纳交付物','尚未组装'])
      assert.ok(content.includes(s), s);
    assert.equal(await page.locator('#viewer img').count(),0);
    assert.deepEqual(errors,[]);
    console.log('PASS approved Team report accessible from conversation, Markdown viewer and missing evidence');
  } finally {
    try {
      for (const context of browser.contexts())
        for (const page of context.pages()) await page.unrouteAll({behavior:'wait'});
      await browser.close();
    } finally {
      lines.close();
      service.stdin.end();
    }
  }
}
main().catch(e => { console.error(e); process.exitCode = 1; });
