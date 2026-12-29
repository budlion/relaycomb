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
    const errors = [], posts = [];
    page.on('pageerror', e => errors.push(e.message));
    let model, staged, offline = false;
    await page.route('**/state', async route => {
      if (offline) return route.abort();
      if (staged) return route.fulfill({ json: staged });
      const response = await route.fetch();
      if (response.status() === 200) model = await response.json();
      return route.fulfill({ response });
    });
    await page.route('**/command', async route => {
      const body = route.request().postDataJSON();
      if (body.op !== 'approve') return route.continue();
      posts.push(body);
      offline = true;
      return route.abort();
    });
    await page.goto(url);
    await page.locator('.desk-review [data-act=approve]').click().catch(e => { throw Error(errors.join(", ") || e.message); });
    const modal = page.locator('#modal[open]');
    await modal.waitFor();
    assert.ok(await modal.locator('#modalTitle:focus').isVisible());
    await page.keyboard.press('Enter');
    assert.equal(posts.length, 0);
    assert.match(await modal.locator('[data-act=confirm]').innerText(), /^批准 r[0-9]+$/);
    staged = structuredClone(model);
    const modalText = await modal.innerText();
    const nextStep = await page.locator('.desk-review > small').textContent();
    assert(nextStep && modalText.includes(nextStep));
    const ticket = staged.tasks.find(t => t.ready.includes("approve") && modalText.includes(t.id + " · r"));
    ticket.rev++;
    ticket.seq++;
    ticket.done.pm.text = '新版说明';
    await modal.locator('[data-act=reviewLatest]').click();
    assert.match(await modal.innerText(), /新版说明/);
    assert.equal(await modal.locator('[data-act=confirm]').innerText(), '批准 r' + ticket.rev);
    assert.ok(await modal.locator('#modalTitle:focus').isVisible());
    await modal.locator('[data-act=confirm]').dispatchEvent('click', {detail:2});
    assert.equal(await modal.locator('[data-act=confirm]').isEnabled(), true);
    assert.equal(posts.length, 0);
    const submit = modal.locator('[data-act=confirm]');
    await submit.evaluate(b => { b.click(); b.click(); });
    await modal.getByText(/正在核对审批结果/).waitFor();
    assert.equal(posts.length, 1);
    assert.equal(posts[0].rev, ticket.rev);
    assert.equal(posts[0].id, ticket.id);
    assert.equal(posts[0].seq, ticket.seq);
    assert(await submit.isDisabled());
    offline = false;
    await modal.getByText(/尚未批准/).waitFor();
    await submit.click();
    await modal.getByText(/正在核对审批结果/).waitFor();
    assert.equal(posts.length, 2);
    assert.equal(posts[0].request, posts[1].request);
    ticket.seq++;
    ticket.done.approve = { text: '已批准' };
    ticket.ready = ['tech'];
    offline = false;
    await modal.getByText(/无需重复提交/).waitFor();
    assert(await submit.isDisabled());
    assert.equal(posts.length, 2);
    assert.deepEqual(errors, []);
    console.log('PASS revision guard, duplicate clicks, uncertain response, retry identity, accepted receipt');
  } finally {
    lines.close();
    service.stdin.end();
    await browser.close();
  }
}
main().catch(e => { console.error(e); process.exitCode = 1; });
