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
    await page.waitForTimeout(750);
    const shot = async (name) => {
      if (process.env.O) await page.screenshot({ path: process.env.O + '/' + name + '.png' });
    };
    await page.waitForSelector('#canvas .rc6g-port');
    await page.waitForSelector('#overview .deskrow');
    await shot('workbench');
    const review = page.locator('.desk-review');
    await review.waitFor({ timeout: 12000 });
    await shot('inline-review');
    const delivery = page.locator('.deskfiles [data-desk^="doc:"]').first();
    assert.match(await delivery.innerText(), /r[0-9]+/);
    await delivery.click();
    await page.waitForSelector('.viewer-is-md');
    await page.locator('.viewer-tab [aria-label^="关闭"]').first().click();
    await page.click('.viewer-graph');
    const links = page.locator('.deskfiles [data-desk^="sample:"]');
    assert.equal(await links.count(), 3);
    for (const width of [1440, 390, 320]) {
      await page.setViewportSize({ width, height: 860 });
      for (const row of [review, links.first().locator('..')]) {
        assert.equal(await row.evaluate(el => el.scrollWidth <= el.clientWidth), true);
        assert.equal((await row.boundingBox()).height, 28);
      }
    }
    await page.setViewportSize({ width: 1440, height: 860 });
    for (const [i, kind] of ['md', 'image', 'page'].entries()) {
      await links.nth(i).click();
      await page.waitForSelector('.viewer-is-' + kind);
      await page.click('.viewer-graph');
    }
    await review.getByText('暂缓').click();
    await review.getByText('恢复提醒').click();
    await review.locator('[data-act=approve]').click();
    assert.equal(await page.locator('dialog[open] .review-document').count(), 2);
    await page.keyboard.press('Escape');
    const input = page.locator('#dock textarea');
    await input.fill('保留草稿');
    await review.getByText('追问').click();
    assert.equal(await input.inputValue(), '保留草稿');
    await input.fill('');
    await review.getByText('追问').click();
    assert.match(await input.inputValue(), /^@产品经理 @设计师 关于 r\d+/);
    await input.fill('');
    await page.click('#top [data-desk=overview]');
    for (const [index, kind] of ['md', 'pdf', 'image', 'page', 'html'].entries()) {
      await page.click('[data-desk="example:' + index + '"]');
      await page.waitForSelector('.viewer-is-' + kind);
      if (kind === 'page') {
        const sample = page.frameLocator('#viewer iframe');
        await sample.locator('main label').click();
        await sample.locator('article label').click();
        await shot('prototype');
      }
    }
    await page.click('[data-desk="example:0"]');
    assert.equal(await page.locator('.viewer-tab').count(), 5);
    await page.waitForSelector('#viewer table');
    await shot('documents');
    await page.click('.viewer-graph');
    await page.click('#top [data-act=preferences]');
    await page.click('#cp-tab-appearance');
    await shot('settings');
    for (const tab of ['project', 'roles', 'shortcuts']) {
      await page.click('#cp-tab-' + tab);
      assert(await page.locator('#cp-panel-' + tab).isVisible());
      await shot('settings-' + tab);
    }
    await page.keyboard.press('Escape');
    await page.locator('.viewer-input').setInputFiles({
      name: 'Review.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from('# 评审记录\n\n**预览**'),
    });
    await page.waitForSelector('#viewer h1');
    await shot('review');
    await page.getByRole('button', { name: '发起评审草稿' }).click();
    assert.match(await page.locator('#dock textarea').inputValue(), /^@设计师 .*评审记录/s);
    const draft = page.locator('#dock textarea');
    await draft.fill('保留这段草稿');
    await page.click('.viewer-quote');
    assert.match(await draft.inputValue(), /^保留这段草稿\n【Review.md】/);
    await page.click('.viewer-toggle');
    await page.waitForSelector('#viewer pre');
    const file = async (name, buffer) =>
      page.locator('.viewer-input').setInputFiles({ name, mimeType: 'application/octet-stream', buffer });
    await file(
      'art.png',
      Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aJ7sAAAAASUVORK5CYII=',
        'base64',
      ),
    );
    await page.waitForFunction(() => document.querySelector('.viewer-image')?.naturalWidth === 1);
    await file(
      'preview.html',
      Buffer.from(
        '<style>h1{font-size:19px}</style><h1>页面</h1><details><summary>打开</summary>内容</details><img src="https://example.invalid/pixel"><script>document.body.remove()</script>',
      ),
    );
    const frame = page.frameLocator('#viewer iframe');
    await frame.locator('summary').click();
    assert.equal(await frame.locator('h1').evaluate((el) => getComputedStyle(el).fontSize), '19px');
    assert.equal(await frame.locator('script,img[src]').count(), 0);
    await page.getByRole('button', { name: '切换页面宽度' }).click();
    assert((await page.locator('#viewer iframe').boundingBox()).width <= 375);
    if (process.env.DEMO) {
      for (const name of ['review.pdf', 'shelf.png', 'report.html', 'requirement.md']) {
        await page.locator('.viewer-input').setInputFiles(process.env.DEMO + '/' + name);
        await page.waitForFunction((name) => document.querySelector('.viewer-title').textContent === name, name);
        await page.waitForTimeout(600);
        await shot(name.split('.')[0] + '-tab');
      }
    }
    if (process.env.PAGE_DEMO) {
      await page.locator('.viewer-input').setInputFiles(process.env.PAGE_DEMO);
      await frame.locator('.online').click();
      await frame.locator('.offline').waitFor();
      await shot('page-tab');
      await frame.locator('main label').click();
      await frame.locator('article label').click();
    }
    await page.click('.viewer-graph');
    await page.click('[data-desk=members]');
    await page.click('#lens [data-act="focus:design"]');
    await page.waitForSelector('#lens .node-title');
    await shot('node');
    await page.click('#lens [data-desk=close]');
    await draft.fill('/');
    await page.click('[data-skill=setup]');
    assert.match(await draft.inputValue(), /配置 iOS/);
    await draft.press('Enter');
    await page.waitForSelector('#dock [data-command=apply]');
    await page.click('#top [data-act=preferences]');
    await page.click('#cp-tab-appearance');
    await page.locator('#cp-panel-appearance input[type=range]').press('ArrowLeft');
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#divider').getAttribute('aria-valuenow'), '64');
    await page.reload();
    await page.waitForSelector('#canvas .rc6g-port');
    assert.equal(await page.locator('#divider').getAttribute('aria-valuenow'), '64');
    await page.setViewportSize({ width: 390, height: 780 });
    await page.click('#top [data-desk=overview]');
    await shot('mobile');
    assert((await page.locator('#dock').boundingBox()).y > 550);
    await page.click('#top [data-act=preferences]');
    await page.click('#cp-tab-roles');
    await page.click('#cp-tab-shortcuts');
    await shot('settings-narrow');
    await page.keyboard.press('Escape');
    await page.click('[data-desk=work]');
    await page.waitForSelector('#canvas .rc6g-port');
    await page.click('[data-desk=chat]');
    assert(await draft.isVisible());
    await page.setViewportSize({ width: 1440, height: 860 });
    await page.click('#top [data-desk=layout]');
    await page.waitForSelector('#rail .ticket');
    await page.click('#top [data-desk=layout]');
    await page.waitForSelector('#conversation .thread');
    await page.click('#top [data-act=preferences]');
    await page.click('#cp-tab-appearance');
    await page.locator('#cp-panel-appearance label').filter({ hasText: '深色' }).first().click();
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.documentElement.style.colorScheme === 'dark');
    await shot('night');
    assert.deepEqual(errors, []);
    console.log(
      'PASS split layout, settings persistence, file previews, safe HTML, quote, node, skill, confirmation and narrow navigation',
    );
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
