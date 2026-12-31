// Synthetic project. No live task, tool or model call.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

async function main() {
  const browser = await chromium.launch({ executablePath: process.argv[2] });
  try {
    const page = await browser.newPage({ viewport: { width: 330, height: 710 } });
    const errors = [];
    await page.route('http://localhost/**', (route) =>
      route.fulfill({ contentType: 'text/html', body: '<!doctype html><body>' }),
    );
    await page.goto('http://localhost/');
    page.on('pageerror', (e) => errors.push(e.message));
    await page.addStyleTag({ content: readFileSync(join(__dirname, '../ui/team/learning.css'), 'utf8') });
    await page.evaluate(
      async (source) => {
        const { createLearning } = await import(
          'data:text/javascript;charset=utf-8,' + encodeURIComponent(source)
        );
        const modal = document.createElement('dialog');
        document.body.append(modal);
        window.data = {
          project: 'sample',
          writable: true,
          learning: [
            {
              id: 'A',
              role: 'dev',
              status: 'pending',
              text: '每次检查启动性能',
              created: 1234,
              source: 'T-1',
              last_source: 'T-2',
              mentions: 2,
            },
            {
              id: 'B',
              role: 'dev',
              status: 'approved',
              text: '复查文案',
              created: 1111,
              source: 'T-1',
              active: false,
            },
            {
              id: 'C',
              role: 'pm',
              status: 'approved',
              text: '其他角色',
              created: 1111,
              source: 'T-2',
              active: true,
            },
          ],
        };
        window.calls = [];
        const { openLearning } = createLearning({
          api: async (p) => {
            calls.push([p.op, p.key, p.action]);
            const item = data.learning.find((x) => x.id === p.key);
            if (p.action === 'approve') {
              item.status = 'approved';
              item.active = true;
            }
            if (p.action === 'pin') item.pinned = true;
            if (p.action === 'pause') {
              item.status = 'pending';
              item.pinned = false;
              item.active = false;
            }
            if (p.action === 'delete') data.learning = data.learning.filter((x) => x.id !== p.key);
          },
          openBox: (_, html) => {
            modal.innerHTML = html;
            modal.open = true;
          },
          modal,
          esc: String,
          ic: () => '',
          getData: () => data,
          getTask: () => null,
          refresh: async () => {},
          titles: { dev: '开发' },
        });
        window.openLearning = openLearning;
        openLearning('dev');
      },
      readFileSync(join(__dirname, '../ui/team/learning.js'), 'utf8'),
    );
    const content = page.locator('.learning-content');
    assert.match(await content.innerText(), /T-1 → T-2 · 提及 2 次/);
    assert.doesNotMatch(await content.innerText(), /其他角色/);
    const click = (op) => page.locator('[data-entry="A"] [data-learn="' + op + '"]').click({ timeout: 2500 });
    await click('approve');
    assert.match(await content.innerText(), /下次派工 · 1/);
    assert.match(await content.innerText(), /备用 · 1/);
    await click('pin');
    await click('pause');
    await click('delete');
    await click('remove');
    assert.deepEqual(
      await page.evaluate(() => calls),
      ['approve', 'pin', 'pause', 'delete'].map((x) => ['learnReview', 'A', x]),
    );
    await page.evaluate(() => {
      data.remote = true;
      openLearning('dev');
    });
    assert.equal(await content.locator('button').count(), 0);
    assert.deepEqual(errors, []);
    console.log('PASS memory review, assignment, standby, pin, pause, forget, role scope and read-only UI');
  } finally {
    await browser.close();
  }
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
