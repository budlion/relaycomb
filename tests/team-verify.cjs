// Explicit opt-in. Uses only a disposable synthetic project and the real local Codex CLI.
const { chromium } = require('playwright');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { createInterface } = require('node:readline');
const assert = require('node:assert/strict');

async function main() {
  assert.equal(process.env.RELAY_VERIFY_LIVE, '1');
  const browser = await chromium.launch({ executablePath: process.argv[2] });
  const service = spawn('python3', ['-IB', '-c', `
import os, sys
sys.path.insert(0,'tests')
from test_team_verify import Check
from fs_team_preview import launch
case = Check()
case.setUp()
os.environ['RELAYCOMB_CONFIG_DIR'] = str(case.root / '.state')
try:
    launch(case.root, '--execute')
finally:
    case.doCleanups()
`], { stdio: ['pipe','pipe','inherit'] });
  try {
    const [url] = await once(createInterface({input: service.stdout}), 'line');
    assert.ok(url.startsWith('http://127.0.0.1:'));
    const page = await browser.newPage();
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(url);
    const input = page.locator('#dock textarea');
    await input.fill('/验证 搜索忽略首尾空格，空查询返回全部结果，保留原顺序');
    await input.press('Enter');
    const confirm = page.locator('[data-command=apply]');
    await confirm.waitFor();
    assert.match(await page.locator('.confirm-summary').innerText(), /test_search.py/);
    await confirm.click();
    const result = page.locator('[aria-label="最新本地验证"]');
    await result.waitFor();
    await page.locator('[data-act^="saveCheck:"], [data-act^="retryCheck:"]').waitFor({timeout:150000});
    assert.match(await result.textContent(), /已通过.*Ran 3 tests/s);
    const [file] = await Promise.all([page.waitForEvent('download'),page.locator('[data-act^="saveCheck:"]').click()]);
    assert.match(file.suggestedFilename(), /^verified-.*\.patch$/);
    await page.reload();
    await result.waitFor();
    assert.match(await result.textContent(), /已通过/);
    assert.deepEqual(errors, []);
    console.log('PASS preview, Codex, independent tests, patch download and reload');
  } finally {
    service.stdin.end();
    await browser.close();
  }
}
main().catch(e => {console.error(e);process.exitCode=1});
