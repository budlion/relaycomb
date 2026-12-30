// Synthetic in-memory scope. Deliberately return unscoped hits to exercise UI isolation.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

async function main() {
  const browser = await chromium.launch({
    executablePath: process.argv[2] || process.env.TEAM_MOBILE_BROWSER,
  });
  try {
    const page = await browser.newPage({ viewport: { width: 360, height: 740 } });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.setDefaultTimeout(3000);
    await page.route('http://localhost/**', (route) =>
      route.fulfill({ contentType: 'text/html', body: '<!doctype html><body><dialog></dialog>' }),
    );
    await page.goto('http://localhost/');
    await page.addStyleTag({ path: join(__dirname, '../ui/team/learning.css') });
    await page.evaluate(
      async (source) => {
        const { createLearning } = await import(
          'data:text/javascript;charset=utf-8,' + encodeURIComponent(source)
        );
        const modal = document.querySelector('dialog');
        const data = {
          project: 'sample',
          writable: true,
          execute: true,
          available: ['claude', 'agy', 'codex'],
          people: { 'design.agy': 'Aria', 'design.codex': 'Max', 'dev.codex': 'Leo' },
          learning: [
            { id: 'old', text: '默认使用深色主题', kind: 'practice' },
            { id: 'other', text: '另一人的经验', member: 'design.codex', kind: 'personal' },
            { id: 'saved', text: '保持紧凑布局', member: 'design.agy', kind: 'personal', active: false },
            {
              id: 'new',
              text: '默认使用浅色主题',
              status: 'pending',
              conflicts: [{ id: 'old', text: '默认使用深色主题' }],
            },
          ].map((entry) => ({ role: 'design', created: 1234, source: 'T-1', status: 'approved', ...entry })),
        };
        window.calls = [];
        const { openLearning } = createLearning({
          api: async (payload) => {
            calls.push(payload);
            if (payload.op === 'memorySearch') return { hits: data.learning.map(({ id }) => ({ id })) };
            if (payload.op === 'learn') {
              data.learning.push({ ...payload, id: payload.kind, status: 'pending', created: 1235 });
              return;
            }
            const item = data.learning.find((x) => x.id === payload.key);
            if (payload.action === 'replace') {
              item.status = 'approved';
              for (const id of payload.previous) data.learning.find((x) => x.id === id).status = 'archived';
            }
            if (payload.action === 'restore') item.status = 'pending';
            if (payload.action === 'approve') item.status = 'approved';
          },
          openBox: (_, html) => {
            modal.innerHTML = html;
            modal.open = true;
          },
          modal,
          esc: String,
          ic: () => '',
          getData: () => data,
          getTask: () => ({ id: 'T-2' }),
          refresh: async () => {},
          titles: { design: '设计师' },
        });
        window.openLearning = openLearning;
        openLearning('design');
      },
      readFileSync(join(__dirname, '../ui/team/learning.js'), 'utf8'),
    );

    const button = (op) => page.locator('[data-learn="' + op + '"]');
    const entries = () =>
      page.locator('[data-entry]').evaluateAll((rows) => rows.map((row) => row.dataset.entry));
    const last = () => page.evaluate(() => calls.at(-1));
    const scope = page.locator('[name=memoryScope]');
    const tool = page.locator('[name=memoryTool]');
    assert.equal(await tool.inputValue(), 'local');
    assert.equal(await tool.locator('option').count(), 4);
    assert.deepEqual(await entries(), ['new', 'old']);
    assert.equal(await scope.locator('option').count(), 3);
    assert.match(await page.locator('.learning-conflicts').innerText(), /默认使用深色主题/);
    await button('replace').click();
    assert.deepEqual((await last()).previous, ['old']);
    await page.locator('.learning-history summary').click();
    await button('restore').click();
    assert.equal((await last()).action, 'restore');
    await button('knowledge').click();
    const field = page.locator('[name=experience]');
    await field.fill('图'.repeat(1201));
    assert(await button('save').isDisabled());
    await field.fill('索引说明'.repeat(100));
    await button('save').click();
    assert.equal((await last()).kind, 'knowledge');
    assert.equal((await last()).member, '');
    await page.locator('[data-entry=knowledge] [data-learn=approve]').click();
    const search = page.locator('[name=memoryQuery]');
    await search.fill('查找');
    await search.press('Enter');
    await button('clear').waitFor();
    assert.deepEqual(await entries(), ['new', 'knowledge']);
    await scope.selectOption('design.agy');
    assert.deepEqual(await entries(), ['saved']);
    assert.equal(await page.locator('.learning-sidecar').count(), 0);
    await page.evaluate(() => openLearning('design', '', 'design.agy', '布局'));
    await button('clear').waitFor();
    assert.deepEqual(await entries(), ['saved']);
    assert.equal((await last()).member, 'design.agy');
    assert.equal((await last()).tool, 'local');
    await page.evaluate(() => openLearning('design', '记得预览设计稿', 'design.agy'));
    assert.equal(await field.inputValue(), '记得预览设计稿');
    await field.fill('字'.repeat(321));
    assert(await button('save').isDisabled());
    assert.equal(await tool.locator('option').count(), 2);
    await tool.selectOption('agy');
    assert(await page.locator('.learning-method small').isVisible());
    await field.fill('记得预览设计稿');
    await button('save').click();
    const saved = await last();
    assert.equal(saved.tool, 'agy');
    assert.deepEqual([saved.kind, saved.member, saved.source], ['personal', 'design.agy', 'T-2']);
    assert.equal(await button('draft').count(), 0);
    assert.deepEqual(errors, []);
    console.log(
      'PASS role knowledge, member scope, semantic hits, conflict review, archive restore, composer',
    );
  } finally {
    await browser.close();
  }
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
