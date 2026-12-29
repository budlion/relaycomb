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
    let remote = false, ticket = null;
    const posted = [];
    await page.route('**/command', async route => {
      const payload = route.request().postDataJSON();
      posted.push(payload);
      ticket = payload.op === 'mobileApprovalGrant'
        ? {...payload, nonce:'one',until:Date.now()/1000+300} : null;
      return route.fulfill({json:{}});
    });
    await page.route('**/state', async route => {
      const response = await route.fetch({headers:{...route.request().headers(),'if-none-match':''}});
      const data = await response.json();
      data.tasks = data.tasks.filter(t => t.id === "T-1"); Object.assign(data,{remote,mobileApprovalAvailable:!remote,mobileApprovalSession:remote?undefined:'session',mobileApproval:ticket});
      for (const t of data.tasks) {
        t.ready=['approve'];
        t.seq=25;
        t.done.pm={text:'scope'};
        t.done.design={text:'design'};
      }
      return route.fulfill({json:data});
    });
    await page.goto(url);
    const act = async op => {
      await page.click('#conversation [data-act='+op+']');
      await page.waitForSelector('#modalTitle:focus');
      const count = posted.length;
      await page.keyboard.press('Enter');
      assert.ok(await page.locator('#modalTitle:focus').isVisible());
      assert.equal(posted.length, count);
      await page.click('#modal [data-act=confirm]');
      await page.waitForSelector('#modal',{state:'hidden'});
    };
    await act('mobileApprovalGrant');
    assert.equal(posted.at(-1).session,'session');
    await act('mobileApprovalRevoke');
    await act('mobileApprovalGrant');
    remote=true;
    await page.reload();
    await act('mobileApprove');
    assert.equal(posted.at(-1).confirmed,true);
    assert.equal(posted.at(-1).nonce,'one');
    assert.equal(posted.at(-1).seq,25);
    assert.deepEqual(errors,[]);
    console.log('PASS opt-in grant, revoke, confirmation and version binding');
  } finally {
    try {
      for (const context of browser.contexts())
        for (const page of context.pages()) await page.unrouteAll({behavior:'wait'});
      await browser.close();
    } finally {
      lines.close();
      service.stdin.end();
    }
  }
}
main().catch(e => { console.error(e); process.exitCode = 1; });
