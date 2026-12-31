// From the repo root: node tests/team-pan.cjs [chrome-path]. Synthetic preview only.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const { once } = require('node:events');

async function checkPan(page, url) {
  await page.goto(url);
  const port = page.locator('#canvas .rc6g-port');
  const position = () =>
    port.evaluate((el) => {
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
  // The live preview can redraw as the first task starts.
  const { x, y } = await port.evaluate(el => {
    const rect = el.getBoundingClientRect();
    return { x: rect.x, y: rect.y };
  });
  await page.mouse.move(x + 28, y + 50);
  await page.mouse.down();
  await page.mouse.move(x + 148, y + 124, { steps: 5 });
  await page.mouse.up();
  await check(120, 86);
  await port.locator('[data-stage=design]').click();
  await port.locator('[data-stage=design][aria-pressed=true]').waitFor();
  await check(120, 86);
  await page.setViewportSize({ width: 650, height: 880 });
  await page.locator('#canvas .rc6g-compact .rc6g-port').waitFor({ state: 'visible' });
  await check(120, 86);
}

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
    const page = await browser.newPage({ reducedMotion: 'reduce', viewport: { width: 2500, height: 1080 } });
    page.setDefaultTimeout(20000);
    await checkPan(page, url);
    const fold = await browser.newPage({viewport:{width:360,height:800},hasTouch:true,isMobile:true});
    await fold.goto(url);
    await fold.fill('#dock textarea','保留未发草稿');
    for (const width of [884,360,1024]) {
      await fold.setViewportSize({width,height:884});
      if (width === 360) await fold.tap('[data-desk=work]');
      await fold.waitForFunction(() => {
        const port = document.querySelector('#canvas .rc6g-port');
        if (!port?.clientWidth) return false;
        const frame = port.getBoundingClientRect();
        const node = port.querySelector('[data-stage=lead]').getBoundingClientRect();
        return node.left >= frame.left && node.right <= frame.right &&
          node.top >= frame.top && node.bottom <= frame.bottom;
      }, null, {timeout:5000});
      if (width === 360) await fold.tap('[data-desk=chat]');
      assert.equal(await fold.inputValue('#dock textarea'),'保留未发草稿');
    }
    await fold.close();
    const activity = page.locator('#canvas .rc6g-activity');
    await page.click('#lens [data-desk=close]');
    await activity.locator('summary').click();
    await activity.locator('ol').waitFor();
    await activity.locator('summary').click();
    if (process.env.O) await page.screenshot({ path: process.env.O + '/activity.png' });
    // The production #canvas is a constrained flex column, not a growing page.
    await page.addStyleTag({
      content:
        '#live-test,#live-test .rc6g{display:flex;flex-direction:column;flex:1;min-height:0}#live-test .rc6g-port{min-height:0;flex:1}',
    });
    await page.evaluate(async () => {
      const moduleURL = performance.getEntriesByType('resource').find((e) => e.name.endsWith('/graph.js')).name;
      const { drawGraph } = await import(moduleURL);
      const host = document.createElement('div');
      host.id = 'live-test';
      host.style.cssText = 'position:fixed;inset:0;z-index:9999';
      document.body.append(host);
      const start = { from: 'pm', to: 'lead', member: 'pm.a', label: '执行中 · Vera', live: true };
      const flows = [
        { ...start, id: 1, text: '旧消息' },
        { ...start, id: 2, text: '梳理需求' },
      ];
      const render = () => drawGraph(host, { flowScope: 'fresh', flows }, 'pm', [], () => {});
      render();
      window.drawPanTest = (scope, status) => drawGraph(host, {flowScope: scope, pm: status}, 'pm', [], () => {});
      window.finishPair = () => {
        flows.push(
          { ...start, live: false, id: 3, label: '返回', text: '# 需求已整理 **说明**：核对 `API`' },
          { ...start, live: false, id: 4, from: 'design', label: '返回', text: '设计已完成' },
        );
        render();
      };
    });
    const tip = page.locator('#live-test .rc6g-message.rc6g-visible');
    await tip.filter({ hasText: '梳理需求' }).waitFor();
    await page.evaluate(() => window.finishPair());
    await tip.filter({ hasText: '需求已整理' }).waitFor();
    await tip.filter({ hasText: '设计已完成' }).waitFor();
    const strip = page.locator('#live-test .rc6g-activity');
    await strip.locator('summary').filter({ hasText: '设计已完成' }).waitFor();
    assert.equal(await strip.locator('li h1').textContent(), '需求已整理');
    assert.equal(await strip.locator('li strong').textContent(), '说明');
    assert.equal(await strip.locator('li code').textContent(), 'API');
    for (const width of [650, 480, 320]) {
      await page.setViewportSize({ width, height: 560 });
      await page.waitForTimeout(100);
      const clear = await page.locator('#live-test').evaluate((root) => {
        const bubble = root.querySelector('.rc6g-visible');
        if (!bubble) return true;
        const a = bubble.getBoundingClientRect();
        return (
          a.left >= 0 &&
          a.right <= innerWidth &&
          [...root.querySelectorAll('[data-stage],[data-member],.rc6g-tag,.rc6g-activity')].every((n) => {
            const b = n.getBoundingClientRect();
            return a.right <= b.left || a.left >= b.right || a.bottom <= b.top || a.top >= b.bottom;
          })
        );
      });
      assert(clear, 'message must not overlap controls at ' + width);
    }
    await strip.locator('summary').click();
    assert.equal(await strip.locator('li').count(), 4);
    assert.equal(await tip.count(), 0);
    // Force a refresh halfway through a captured drag, then switch tasks before release.
    await page.setViewportSize({ width: 1600, height: 900 });
    await page.evaluate(() => window.drawPanTest('A', '执行中'));
    const port = page.locator('#live-test .rc6g-port');
    const scroll = () => port.evaluate(el => [el.scrollLeft, el.scrollTop]);
    const before = await scroll();
    await page.mouse.move(30, 60);
    await page.mouse.down();
    await page.mouse.move(70, 90);
    await page.evaluate(() => window.drawPanTest('A', '已交付'));
    await page.mouse.move(150, 134);
    assert.deepEqual(await scroll(), [before[0] - 120, before[1] - 74]);
    await page.evaluate(() => window.drawPanTest('B', '执行中'));
    await page.mouse.move(200, 150);
    await page.mouse.up();
    assert.deepEqual(await scroll(), before);
    assert.equal(await page.locator('#live-test .rc6g-panning').count(), 0);
    console.log('PASS drag continues on live refresh and stops on task change');
    console.log('PASS initial live start, serial notifications, unobstructed graph and activity history');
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
