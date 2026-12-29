// From the repo root: node tests/team-workspace.cjs [chrome-path]. Synthetic preview only.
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
    const page = await browser.newPage({ reducedMotion: 'reduce', viewport: { width: 1440, height: 860 } });
    page.setDefaultTimeout(4000);

    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('request', (req) => {
      if (/^https?:/.test(req.url()) && new URL(req.url()).origin !== new URL(url).origin)
        errors.push('external request');
    });
    await page.goto(url);
    const add = page.locator('#top [data-act="new"]');
    await add.click();
    const mode = page.locator('#modal [name="developmentTemplate"]');
    assert.equal(await mode.inputValue(), 'default');
    const goal = page.locator('#modal [name=goal]');
    await goal.fill('旋转风车');
    await mode.selectOption('godot');
    assert.equal(await goal.inputValue(), '旋转风车');
    assert.ok(await page.locator('.brief-preset-note').isVisible());
    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: 860 });
      assert.ok(await page.locator('.brief').evaluate(el => el.scrollWidth <= el.clientWidth));
    }
    await page.click('#modal [data-act=confirm]');
    await page.waitForSelector('#top .desk-title:has-text("Godot · 旋转风车")');
    await add.click();
    assert.equal(await mode.inputValue(), 'default');
    assert.deepEqual(errors, []);
    console.log('PASS Godot selection, width, creation, snapshot label and default reset');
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
