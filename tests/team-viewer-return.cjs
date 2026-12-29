// Synthetic sample only. node tests/team-viewer-return.cjs /path/to/chrome
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { createInterface } = require('node:readline');

async function main() {
  const browser = await chromium.launch({ executablePath:process.argv[2] });
  const service = spawn('python3', ['-IB', 'src/fs_team_preview.py'], {stdio:['pipe','pipe','inherit']});
  const lines = createInterface({ input: service.stdout });
  try {
    const [url] = await Promise.race([once(lines, 'line'), once(service, 'exit').then(() => [])]);
    assert(url?.startsWith('http://127.0.0.1:'));
    const page = await browser.newPage({ reducedMotion:'reduce', viewport:{ width:1300, height:800 } });
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(url);
    const files = page.locator('#tabs .viewer-input');
    await page.locator('#top .layout-switch').waitFor();
    await files.setInputFiles({name:'review.md',mimeType:'text/markdown',
      buffer: Buffer.from('# 方案\n\n' + '继续阅读\n\n'.repeat(100))});
    const body = page.locator('#viewer .viewer-is-md');
    await body.waitFor();
    await body.evaluate(el => el.scrollTop = 380);
    await page.getByRole('button', { name:'经典', exact:true }).click();
    await body.waitFor({state:'hidden'});
    await page.getByRole('button', { name:'对话', exact:true }).click();
    await body.waitFor();
    assert.equal(await body.evaluate(el => el.scrollTop), 380);
    await files.setInputFiles({name:'bad.pdf',mimeType:'application/pdf',buffer:Buffer.from('oops')});
    await page.getByText('无法识别 PDF', {exact:false}).waitFor();
    assert.equal(await body.evaluate(el => el.scrollTop), 380);
    await files.setInputFiles({name:'bad.png',mimeType:'image/png',buffer:Buffer.from('oops')});
    await page.locator('#viewer [role=alert]').waitFor();
    await page.locator('.viewer-graph').click();
    await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(() => document.activeElement.textContent), 'review.md');
    await page.keyboard.press('Enter');
    assert.equal(await body.evaluate(el => el.scrollTop), 380);

    // Archive transport failure vs. returning an unrelated revision.
    await page.evaluate(async () => {
      const url = performance.getEntriesByType('resource').find(e=>e.name.endsWith('/viewer.js')).name;
      const { createViewer } = await import(url);
      const tabs = document.createElement('div'), view = document.createElement('div');
      view.id = 'archive-test';
      document.body.append(tabs,view);
      const viewer = createViewer({tabs,view});
      const scope = JSON.stringify(['Book','T-1',2]);
      const refs = [{id:'file1',revision:1},{id:'file2',revision:1}];
      let attempts = 0;
      viewer.switchScope(scope, scope, new Set([scope]), {revision:2,active:'file1',refs}, ref => async () => {
        if (!attempts++) throw Error('offline');
        return ref.id === 'file1' ? {title:'计划.md',text:'历史内容',revision:1}
          : {title:'错误版本.md',text:'不该渲染',revision:2};
      });
    });
    const archive = page.locator('#archive-test');
    await archive.getByRole('button',{name:'重试'}).click();
    await archive.getByText('历史内容').waitFor();
    assert.match(await archive.locator('.viewer-title').innerText(), /旧版 r1/);
    await page.getByRole('tab',{name:/历史交付/}).click();
    await archive.getByText('交付记录已变化', {exact:false}).waitFor();
    assert(!(await archive.textContent()).includes('不该渲染'));
    assert.deepEqual(errors, []);
    console.log('PASS classic return, position, PDF and image errors, keyboard tabs, archive retry and revision guard');
  } finally {
    lines.close();
    service.stdin.end();
    await browser.close();
  }
}
main().catch(e => { console.error(e); process.exitCode = 1; });
