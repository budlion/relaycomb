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
    let phase = 0;
    await page.route('**/state', async route => {
      const response = await route.fetch({headers:{...route.request().headers(),'if-none-match':''}});
      if (response.status() !== 200) return route.fulfill({response});
      const data = await response.json();
      data.runs = [];
      for (const t of data.tasks) {
        t.seq += 100 + phase;
        if (phase === 4) {
          t.ready = ['approve'];
          t.done = {pm:{text:'# 数据存储方案\n结论：阅读进度仅保存在本地。\n风险：卸载后丢失。'},
            design:{text:'# 设置页\n结论：阅读进度上传云端。\n建议：标出更新时间。'}};
          continue;
        }
        if (phase === 3) {
          t.ready = ['approve'];
          t.done = {pm:{text:'需求背景\n\n## 待确认问题\n\n1. 需要联网吗？'},
            design:{text:'**设计建议** 离线打开。'}};
          t.auto = false;
          continue;
        }
        t.ready = ['tech'];
        t.done = {};
        t.flows = Array.from({length:24}, (_,i) => ({
          id:String(i), at:1700000000+i, label:'交接', from:'pm', to:'tech',
          rev:t.rev, text:'记录 ' + i + '\n\n|状态|处理|\n|---|---|\n|等待|继续|'
        }));
        t.flows.push({...t.flows[0],rev:t.rev-1,text:'旧版内容'});
        if (phase === 2) {
          t.ready = ['tech','design'];
          t.problems = {tech:'离线验证中断',design:'设计稿缺失'};
          continue;
        }
        for (const [i,stage] of ['pm','design','tech','handoff','core','qa','review'].entries())
          data.runs.push({id:t.id+i, stage, task:t.id, rev:t.rev, tool:t.agents[stage]?.[0] || t.agents.pm[0],
            status:'running', activity:[phase ? '检查变更' : '检查依赖'], started:Math.floor(Date.now()/1000)-80});
      }
      return route.fulfill({response,json:data});
    });
    await page.goto(url);
    const group = page.locator('.live-group');
    await group.getByText(/7 位成员执行中/).waitFor();
    await group.locator('summary').click();
    assert.equal(await group.locator('button:visible').count(),7);
    await page.waitForTimeout(260);
    if (process.env.O) await page.screenshot({path:process.env.O+'/parallel.png'});
    const records = page.locator('[data-section=flows]');
    await records.locator('summary').click();
    await records.locator('table').first().waitFor();
    assert.equal(await records.locator('table').count(),24);
    assert.doesNotMatch(await records.innerText(), /旧版内容/);
    const input = page.locator('#dock textarea');
    await input.fill('这段话还没发');
    const log = page.locator('#conversation');
    await log.evaluate(el => el.scrollTop = 140);
    phase = 1;
    await group.locator('summary').filter({hasText:'检查变更'}).waitFor();
    assert.equal(await log.evaluate(el => el.scrollTop),140);
    assert(await input.evaluate(el => el === document.activeElement));
    assert.equal(await input.inputValue(),'这段话还没发');
    phase = 2;
    await page.locator('.flow-warning').filter({hasText:'离线验证中断'}).waitFor();
    assert.equal(await page.locator('.flow-warning [data-desk^="failed:"]').count(),2);
    assert.match(await page.locator('.flow-warning').innerText(), /设计稿缺失/);
    assert.equal(await group.count(),0);
    assert.equal(await records.locator('table').count(),24);
    phase = 3;
    await page.locator('.review-brief').filter({hasText:'需要联网吗？'}).waitFor();
    assert.match(await page.locator('.review-brief').innerText(), /设计建议/);
    assert.doesNotMatch(await page.locator('.review-brief').innerText(), /\*\*|##/);
    assert.match(await page.locator('.desk-review').textContent(), /自动领取已暂停/);
    phase = 4;
    const brief = page.locator('.review-brief');
    await brief.getByRole('heading',{name:'阅读进度可能有分歧'}).waitFor();
    assert.match(await brief.innerText(),/仅保存在本地/);
    assert.match(await brief.innerText(),/上传云端/);
    assert.match(await brief.innerText(),/卸载后丢失/);
    await records.locator('summary').click();
    await brief.scrollIntoViewIfNeeded();
    await page.waitForTimeout(250);
    if (process.env.O) await page.screenshot({path:process.env.O+'/conflict.png'});
    await brief.getByRole('button',{name:/查看原文 · 设置页/}).first().click();
    await page.locator('#viewer .viewer-md').filter({hasText:'阅读进度上传云端'}).waitFor();
    assert.deepEqual(errors, []);
    console.log('PASS seven concurrent runs, updates, history, tables, draft, scroll, failure');
  } finally {
    lines.close();
    service.stdin.end();
    await browser.close();
  }
}
main().catch(e => { console.error(e); process.exitCode = 1; });
