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
    let phase = 0, paused = false, rate = null, priority = false;
    await page.route('**/command', route => {
      const body = route.request().postDataJSON();
      if (body.op === 'setRate') {
        rate = body.rate;
        return route.fulfill({json:{ok:true}});
      }
      if (body.op === 'dispatchPriority') {
        priority = body.enabled;
        return route.fulfill({json:{ok:true}});
      }
      if (body.op !== 'dispatchGate') return route.continue();
      assert.equal(body.scope, 'project');
      paused = body.pause;
      return route.fulfill({json:{ok:true}});
    });
    await page.route('**/state', async route => {
      const response = await route.fetch({headers:{...route.request().headers(),'if-none-match':''}});
      if (response.status() !== 200) return route.fulfill({response});
      const data = await response.json();
      data.execute = data.writable = true;
      data.remote = phase === 2;
      data.allowRun = true;
      data.resources = {rate,priority,limit:3,perTool:1,perMinute:12,running:1,waiting:phase === 1 ? 0 : 2,recent:5,
        projectPaused:paused, reset:Date.now()/1000+30,
        providers:{claude:{busy:1}, codex:{reason:'登录失效，请重新登录后恢复'}},
        local: phase === 1 ? [] : [{tool:'claude', position:2, label:'节点调用', reason:'同一工具忙'}]};
      data.runs = data.tasks.map(t => {
        t.ready = ['pm'];
        t.done = {};
        return {id:t.id+'-queued', task:t.id, rev:t.rev, stage:'pm', seat:t.agents.pm[0], tool:t.agents.pm[0],
          status:'running', started:Math.floor(Date.now()/1000)-20, activity:['检查变更'],
          resourceWait:phase === 1 ? undefined : '资源排队 · 第 2 位 · 同一工具忙'};
      });
      return route.fulfill({response,json:data});
    });
    await page.goto(url);
    const queue = page.locator('#conversation [data-desk^="run:"]').first();
    await queue.getByText(/资源排队/).waitFor();
    assert.equal(await queue.locator('time').count(),0);
    const details = page.locator('#overview [data-group="resources"]');
    if (!(await page.isVisible('#overview'))) await page.click('#top [data-desk=overview]');
    await details.locator('summary').click();
    assert.match(await details.innerText(),/主机调用 1\/3 · 等待 2/);
    assert.match(await details.innerText(),/近一分钟 5\/12 次/);
    assert.match(await details.innerText(),/#2 Claude Code/);
    await details.getByText('登录失效', {exact:false}).first().waitFor();
    await details.getByText('暂停本项目').click();
    await details.getByText('恢复本项目').click();
    await details.getByText('暂停本项目').waitFor();
    assert.equal(paused,false);
    await details.getByText('优先处理本项目').click();
    await details.getByText('恢复普通优先级').waitFor();
    assert.equal(priority,true);
    await details.getByText('设置单次估算').click();
    await page.fill('#modal [name=rate]','1.23');
    await page.click('#modal [data-act=confirm]');
    await details.getByText('估算 ¥1.23 / 次').waitFor();
    assert.equal(rate,123);
    await page.click('#overview [data-desk=overview]');
    await queue.click();
    await page.locator('#lens .resource-reason').waitFor();
    await page.locator('#lens .run-stop[title="取消排队"]').waitFor();
    assert.match(await page.locator('#canvas').innerText(),/排队中/);
    await page.click('#lens .run-stop');
    assert.match(await page.locator('dialog[open]').innerText(),/取消排队/);
    await page.keyboard.press('Escape');
    await page.click('#top [data-desk=layout]');
    await page.locator('#rail .resource summary').filter({hasText:'主机调用 1/3'}).waitFor();
    await page.click('#top [data-desk=layout]');
    phase = 1;
    await queue.locator('time').waitFor();
    assert.match(await queue.innerText(),/检查变更/);
    phase = 2;
    await queue.getByText(/资源排队/).waitFor();
    assert.equal(await details.count(),0);
    assert.deepEqual(errors, []);
    console.log('PASS owner resources, queue reason, graph, stop, legacy rail, transition and guest privacy');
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
