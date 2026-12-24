// From the repo root: node tests/team-pan.cjs [chrome-path]. Synthetic preview only.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const { once } = require('node:events');

async function checkPan(page, url) {
  await page.goto(url);
  const port = page.locator('#canvas .rc6g-port');
  const position = () => port.evaluate((el) => {
    const frame = el.getBoundingClientRect();
    const canvas = el.querySelector('.rc6g-canvas').getBoundingClientRect();
    return [canvas.left + canvas.width / 2 - frame.left - el.clientWidth / 2, canvas.top - frame.top];
  });
  const check = async (x, y) => {
    const [left, top] = await position();
    assert(Math.abs(left - x) <= 1 && Math.abs(top - y) <= 1, 'canvas at ' + [left, top] + ', expected ' + [x, y]);
  };
  await port.waitFor();
  assert(await port.evaluate((el) => el.clientWidth > el.querySelector('.rc6g-canvas').offsetWidth));
  await check(0, 12);
  const { x, y } = await port.boundingBox();
  await page.mouse.move(x + 28, y + 50);
  await page.mouse.down();
  await page.mouse.move(x + 148, y + 124, { steps: 5 });
  await page.mouse.up();
  await check(120, 86);
  await port.locator('[data-stage=design]').click();
  await port.locator('[data-stage=design][aria-pressed=true]').waitFor();
  await check(120, 86);
  await page.setViewportSize({ width: 650, height: 880 });
  await page.locator('#canvas .rc6g-compact').waitFor({ state: 'attached' });
  await check(120, 86);
}

async function main() {
  const browser = await chromium.launch({ executablePath: process.argv[2] });
  const service = spawn('python3', ['-IB', 'src/fs_team_preview.py'], { stdio: ['pipe', 'pipe', 'inherit'] });
  const lines = createInterface({ input: service.stdout });
  try {
    const [url] = await Promise.race([once(lines, 'line'), once(service, 'exit').then(() => { throw Error('preview stopped'); })]);
    assert(/^http:\/\/127\.0\.0\.1:\d+\/#[-\w]+$/.test(url));
    const page = await browser.newPage({ reducedMotion: 'reduce', viewport: { width: 1920, height: 1080 } });
    page.setDefaultTimeout(20000);
    await checkPan(page, url);
    await page.evaluate(async () => {
      const moduleURL = performance.getEntriesByType('resource').find(e => e.name.endsWith('/graph.js')).name;
      const { drawGraph } = await import(moduleURL);
      const host = document.createElement('div');
      host.id = 'live-test';
      host.style.cssText = 'position:fixed;inset:0;z-index:9999';
      document.body.append(host);
      const start = { from: 'pm', to: 'lead', member: 'pm.a', label: '执行中 · Vera', live: true };
      const flows = [{ ...start, id: 1, text: '旧消息' }, { ...start, id: 2, text: '梳理需求' }];
      const render = () => drawGraph(host, { flowScope: 'fresh', flows }, 'pm', [], () => {});
      render();
      window.finishPair = () => {
        flows.push({ ...start, live: false, id: 3, label: '返回', text: '需求已整理' },
          { ...start, live: false, id: 4, from: 'design', label: '返回', text: '设计已完成' });
        render();
      };
    });
    const tip = page.locator('#live-test .rc6g-message.rc6g-visible');
    await tip.filter({ hasText: '梳理需求' }).waitFor();
    await page.evaluate(() => window.finishPair());
    await tip.filter({ hasText: '需求已整理' }).waitFor();
    await tip.filter({ hasText: '设计已完成' }).waitFor();
    console.log('PASS initial live start and sequential parallel returns');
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
