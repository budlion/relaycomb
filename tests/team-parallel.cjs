// Local fixture agents edit separate files. Real Node integration and browser.
const { chromium } = require('playwright');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { createInterface } = require('node:readline');
const assert = require('node:assert/strict');

async function main() {

  const browser = await chromium.launch({ executablePath: process.argv[2] });
  const service = spawn('python3', ['-IB', '-c', `
import os, sys
sys.path.insert(0,'tests')
from test_team_parallel import TeamParallel as Check, p
from fs_team_preview import launch
case = Check()
case.setUp()
p.agent = case.edit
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
    await input.fill('/并行 a.js b.js c.js');
    await input.press('Enter');
    const select = page.locator('.lane-choice select');
    const confirm = page.locator('[data-command=apply]');
    await confirm.waitFor();
    assert.equal(await select.count(), 3);
    await select.first().selectOption('b.js');
    assert.ok(await confirm.isDisabled());
    await select.nth(1).selectOption('a.js');
    await confirm.click();
    const result = page.locator('[aria-label="最新本地验证"]');
    const download = page.locator('[data-act^="saveBundle:"]');
    await download.waitFor({timeout:20000});
    assert.match(await result.textContent(), /已通过.*# pass 1/s);
    const [file] = await Promise.all([page.waitForEvent('download'),download.click()]);
    assert.match(file.suggestedFilename(), /^verified-.*[.]zip$/);
    await page.reload();
    await result.waitFor();
    assert.match(await result.textContent(), /已通过/);
    assert.deepEqual(errors, []);
    console.log('PASS preview, lane assignment, independent tests, bundle download and reload');
  } finally {
    service.stdin.end();
    await browser.close();
  }
}
main().catch(e => {console.error(e);process.exitCode=1});
