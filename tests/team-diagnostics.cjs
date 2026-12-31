// Synthetic local preview. No project data, provider, or OS download UI required.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const { once } = require('node:events');

async function main() {
  const browser = await chromium.launch({ executablePath: process.argv[2] });
  const service = spawn('python3', ['-IB', 'src/fs_team_preview.py'], {stdio: ['pipe','pipe','inherit']});
  const lines = createInterface({ input: service.stdout });
  try {
    const [url] = await Promise.race([
      once(lines, 'line'),
      once(service, 'exit').then(() => { throw Error('preview stopped'); }),
    ]);
    assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/#[-\w]+$/);
    const page = await browser.newPage({ viewport: {width: 1280, height: 760} });
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('request', r => {
      if (/^https?:/.test(r.url()) && new URL(r.url()).origin !== new URL(url).origin)
        errors.push('unexpected outbound request');
    });
    await page.goto(url);
    await page.waitForSelector('#canvas .rc6g-port', {state: 'attached'});
    await page.click('#top [data-act=preferences]');
    await page.getByRole('button', {name:'预览诊断'}).click();
    assert.equal(JSON.parse(await page.getByRole('region', {name:'诊断内容'}).textContent()).format,
      'relaycomb.diagnostics.v1');
    await page.keyboard.press('Escape');
    await page.locator('.cp-dialog').waitFor({state:'detached'});
    await page.setViewportSize({width:390, height:760});
    await page.evaluate(async () => {
      const { openPreferences } = await import('/preferences.js');
      const secret = '/Users/internal/key-secret';
      window.fixture = {
        writable: true, remote: false, queued: 2, execute: true, version: secret, project: secret,
        available: ['codex', secret], prompts: [secret], resources: {local: [secret]},
        runs: [
          {id: '13f004e' + 'e'.repeat(25), task: 'T-2', rev: 7, stage: 'pm', tool: 'codex',
           status: 'failed', queued: 123, started: 124, ended: 130, error: secret, session: secret, activity: [secret]},
          {id: secret, task: secret, rev: secret, stage: secret, tool: secret, status: 'unknown',
           queued: secret, started: secret, ended: secret, input: secret},
          {status: 'returned', id: secret},
        ],
      };
      window.showSettings = owner => openPreferences({
        project: secret, canSetup: owner, writable: owner, getDiagnostics: () => window.fixture,
      });
      window.showSettings(true);
    });
    const button = name => page.getByRole('button', {name, exact: true});
    assert.equal(await button('导出 JSON').count(), 0);
    await button('预览诊断').click();
    const preview = page.getByRole('region', {name:'诊断内容'});
    const snapshot = await preview.textContent();
    assert(!snapshot.includes('secret') && !snapshot.includes('e'.repeat(25)));
    const data = JSON.parse(snapshot);
    assert.equal(data.issues.length, 2);
    assert.deepEqual(data.issues[0], {run:'13f004e', task:'T-2', revision:7, stage:'pm', tool:'codex',
      status:'failed', queuedAt:123, startedAt:124, endedAt:130});
    assert.equal(data.issues[1].stage, 'custom');
    assert.deepEqual(data.available, ['codex']);
    assert(await page.locator('.cp-body').evaluate(el => el.scrollWidth <= el.clientWidth));
    await page.evaluate(() => { window.fixture.queued = 3; });
    const waiting = page.waitForEvent('download');
    await button('导出 JSON').click();
    const file = await waiting;
    assert.equal(file.suggestedFilename(), 'relaycomb-diagnostics.json');
    assert.equal(await fs.readFile(await file.path(), 'utf8'), snapshot);
    await button('收起预览').click();
    await button('预览诊断').click();
    assert.equal(JSON.parse(await preview.textContent()).waiting, 3);
    await page.evaluate(() => { window.fixture.writable = false; });
    await button('导出 JSON').click();
    await page.getByText('请回到可写的主机项目再试。').waitFor();
    assert.equal(await preview.count(), 0);
    await page.evaluate(() => window.showSettings(false));
    assert.equal(await button('预览诊断').count(), 0);
    assert.deepEqual(errors, []);
    console.log('PASS redaction, narrow preview, immutable JSON download, permission loss, guest privacy');
  } finally {
    lines.close();
    service.stdin.end();
    await browser.close();
  }
}
main().catch(e => { console.error(e); process.exitCode = 1; });
