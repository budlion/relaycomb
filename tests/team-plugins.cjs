// From the repo root: node tests/team-plugins.cjs [chrome-path]. Synthetic preview only.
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
    const input = page.locator('#dock textarea');
    async function say(text) {
      await input.fill(text);
      await input.press('Enter');
      await page.waitForSelector('.wf-plugins');
    }
    const yes = page.locator('#modal [data-act=confirm]');
    async function apply() {
      await yes.click();
      await page.waitForSelector('#modal[open]', { state:'detached' });
    }
    const commands = [];
    page.on('request', req => {
      if (req.method() === 'POST' && new URL(req.url()).pathname === '/command')
        commands.push(req.postDataJSON().op);
    });
    for (const text of ['请给设计师更新模板，让他优先评审无障碍', '更新设计师模板', '@设计师 更新模板']) {
      await input.fill(text);
      await input.press('Enter');
      await page.waitForSelector('#modal[open]');
      assert.equal(await page.textContent('#modalTitle'), '设计师模板');
      assert.ok(await page.isVisible('#modal [name=instructions]'));
      await page.click('#modal [data-act=close]');
      assert.equal(await input.inputValue(), text);
    }
    assert.deepEqual(commands, []);
    const manifest = require('../docs/WorkflowPlugins/example.json');
    await say('/安装模板 ' + JSON.stringify(manifest));
    assert.deepEqual(JSON.parse(await page.inputValue('#wf-json')), manifest);
    await page.click('#modal [data-act=close]');
    await say('/模板');
    await page.click('[data-wf=import]');
    await page.setInputFiles('#wf-file', require.resolve('../docs/WorkflowPlugins/example.json'));
    await page.waitForFunction(() => document.querySelector('#wf-json').value.includes('offline-first'));
    await yes.click();
    await page.waitForSelector('.wf-preview');
    await apply();
    const add = page.locator('#top [data-act="new"]');
    await add.click();
    const mode = page.locator('#modal [name="developmentTemplate"]');
    await mode.selectOption('offline-first');
    await page.fill('[name=goal]', '离线列表');
    await apply();
    const title = '#top .desk-title:has-text("离线优先 · 离线列表")';
    await page.waitForSelector(title);
    await say('导出模板 offline-first');
    await yes.click();
    assert.equal(JSON.parse(await page.inputValue('#wf-json')).id,'offline-first');
    await page.click('#modal [data-act=close]');
    await say('移除模板 offline-first');
    await apply();
    await say('移除 Godot 模板');
    await apply();
    await add.click();
    assert.equal(await mode.locator('option').count(), 4);
    await page.click('#modal [data-act=close]');
    await say('安装 Godot 模板');
    await page.waitForSelector('.wf-preview');
    await apply();
    await add.click();
    assert.equal(await mode.locator('option').count(), 5);
    assert.equal(await mode.locator('option[value=godot]').count(), 1);
    assert.ok(await page.isVisible(title));
    await page.click('#modal [data-act=close]');
    await say('切换到桌游开发模式，采用并行复核');
    assert.equal(await page.inputValue('#wf-review'),'parallel');
    if (process.env.O) await page.screenshot({path:process.env.O+'/modes.png'});
    await apply();
    await add.click();
    assert.match(await mode.locator('option:checked').innerText(),/桌游开发/);
    await page.fill('[name=goal]', '卡牌计分');
    await apply();
    await page.waitForSelector('#top .desk-title:has-text("桌游开发 · 卡牌计分")');
    await say('查看开发模式');
    await page.locator('.wf-plugins details summary').click();
    await page.click('[data-wf=restore]');
    await page.waitForSelector('#modalTitle:has-text("恢复历史模板")');
    await apply();
    await say('设置为大型 3D 游戏开发模式');
    assert.match(await page.innerText('.wf-plugins'),/3D/);
    await page.click('#modal [data-act=close]');
    assert.deepEqual(errors, []);
    console.log('PASS chat, file import, preview, create, export, remove, snapshots, builtin reinstall');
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
