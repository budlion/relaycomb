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
    const empty = await browser.newPage({ reducedMotion: 'reduce' });
    await empty.route('**/state', async route => {
      const response = await route.fetch();
      if (response.status() !== 200) return route.fulfill({ response });
      const json = await response.json();
      await route.fulfill({ response, json: { ...json, tasks: [], writable: true, preview: 'project' } });
    });
    await empty.goto(url);
    for (const width of [1300, 390]) {
      await empty.setViewportSize({ width, height: 800 });
      await empty.waitForSelector('.thread h2');
      const [menu, title, hint, action] = await empty.evaluate(() =>
        ['.desk-title svg', '.thread h2', '.thread p', '.thread button']
          .map(selector => document.querySelector(selector).getBoundingClientRect().left));
      assert.equal(title, menu + 2); // The menu glyph has a 2px inset.
      assert.equal(title, hint);
      assert.equal(title, action);
      await empty.click('.desk-title');
      await empty.waitForSelector('#modalTitle:focus');
      await empty.keyboard.press('Tab');
      assert.ok(await empty.locator('#modal .split [data-act=close]:focus-visible').isVisible());
      await empty.keyboard.press('Escape');
      await empty.waitForSelector('#modal', { state: 'hidden' });
    }
    await empty.close();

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
    // Only T-1 owns the fixture files. Concurrent sample tasks may start in either order.
    const firstTask = page.locator('#overview [data-act="switch:T-1"]');
    if (await firstTask.isVisible()) {
      await firstTask.click();
      if (!await page.locator('#overview').isVisible()) await page.click('#top [data-desk=overview]');
    }
    const switcher = page.locator('#top .layout-switch [aria-pressed=true]');
    assert.equal(await switcher.innerText(), '对话');
    const settings = page.locator('#top [data-act=preferences]');
    await settings.hover();
    await page.waitForSelector('#team-icon-tip');
    assert.equal(await page.innerText('#team-icon-tip'), '工作台设置');
    await page.keyboard.press('Escape');
    assert(!(await page.isVisible('#team-icon-tip')));
    await shot('workbench');
    const review = page.locator('.desk-review');
    await review.waitFor({ timeout: 12000 });
    await shot('inline-review');
    const records = page.locator('[data-section=flows]');
    assert.equal(await records.evaluate(el => el.open), false);
    assert.equal(await page.locator('.review-brief p').count(), 2);
    assert.equal(await page.locator('.review-brief').getByText(/模拟回复/).count(), 0);
    assert.equal(await page.locator('.deskfiles.results').getByText('需求说明').count(), 1);
    await records.locator('summary').focus();
    await page.keyboard.press('Enter');
    await records.locator('.flow-copy').first().waitFor();
    assert.equal(await records.getByText('同上次返回内容').count(), 1);
    assert.equal(await records.locator('.flow-line').count(), Number((await records.locator('summary').innerText()).split('·').pop()));
    await page.keyboard.press('Enter');
    const proof = page.locator('.proofs img');
    await proof.evaluate(img => img.decode());
    await proof.click();
    await page.locator('.viewer-is-image img').evaluate(img => img.decode());
    await page.locator('.viewer-tab [aria-label^="关闭"]').first().click();
    for (const [width,height] of [[1024,720],[1300,800],[1600,1000]]) {
      await page.setViewportSize({width,height});
      await page.emulateMedia({colorScheme: width===1600 ? 'dark' : 'light'});
      await page.waitForTimeout(200);
      await shot("decision-" + width);
      assert(await review.evaluate(el => el.getBoundingClientRect().bottom <= document.querySelector('#conversation').getBoundingClientRect().bottom));
    }
    await page.emulateMedia({colorScheme:'light'});
    await page.setViewportSize({width:1440,height:860});
    const outcome = page.locator('.latest-flow .flow-outcome');
    await outcome.filter({ hasText:'待你评审' }).waitFor();
    await outcome.locator('button').click();
    const wide = page.locator('#lens.review-wide');
    await wide.waitFor();
    assert((await wide.boundingBox()).width >= 600);
    const art = wide.locator('.review-document img').first();
    await art.evaluate(img => img.decode());
    await shot('wide-review');
    await art.click();
    await page.locator('.art-zoom[open] img').waitFor();
    await page.keyboard.press('Escape');
    await page.click('#lens [data-desk=close]');
    assert.equal(await page.locator('#canvas .rc6g-action').count(), 0);
    const lookup = page.locator('#dock textarea');
    let asks = 0;
    page.on('request', r => {
      if (r.method() === 'POST' && r.url().endsWith('/command') && r.postDataJSON().op === 'ask') asks++;
    });
    await lookup.fill('@设计师 给我看一下设计图');
    await lookup.press('Enter');
    await page.locator('.viewer-is-image img').evaluate(img => img.decode());
    assert.equal(asks,0);
    await shot('design-lookup');
    await page.locator('.viewer-tab [aria-label^="关闭"]').first().click();
    await page.click('#canvas [data-stage="design"]');
    await page.click('#lens .delivery > summary');
    await page.click('#lens [data-act="outputs:design"]');
    await page.click('[data-act="artifact:design.1"]');
    await page.locator('.viewer-is-image img').evaluate(img => img.decode());
    await page.locator('.viewer-tab [aria-label^="关闭"]').first().click();
    const delivery = page.locator('.deskfiles [data-desk^="doc:"]').first();
    assert.match(await delivery.innerText(), /r[0-9]+/);
    await delivery.click();
    await page.waitForSelector('.viewer-is-md');
    await page.locator('.viewer-tab [aria-label^="关闭"]').first().click();
    await page.click('.viewer-graph');
    await page.getByText('体验示例',{exact:true}).click();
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
      const examples = page.locator('#overview details[data-group=examples]:not([open]) summary');
      if (await examples.isVisible()) await examples.click();
      await page.click('[data-desk="example:' + index + '"]');
      await page.waitForSelector('.viewer-is-' + kind);
      if (kind === 'page') {
        const sample = page.frameLocator('#viewer .viewer-body:not([hidden]) iframe');
        await sample.locator('header label.online').click();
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
      buffer: Buffer.from('# 评审记录\n\n**预览**' + '\n\n阅读位置'.repeat(80)),
    });
    await page.waitForSelector('#viewer h1');
    await shot('review');
    const switchTask = async id => {
      if (!await page.isVisible('#overview')) await page.click('#top [data-desk=overview]');
      await page.click('#overview [data-act="switch:' + id + '"]');
    };
    const reading = page.locator('#viewer .viewer-is-md');
    const scroll = await reading.evaluate(el => (el.scrollTop = 300));
    await switchTask('T-2');
    assert.equal(await page.locator('.viewer-tab').count(), 0);
    assert.equal(await page.isVisible('#viewer'), false);
    await switchTask('T-1');
    assert.equal(await page.locator('.viewer-tab').count(), 6);
    assert.equal(await page.innerText('.viewer-tab.viewer-on .viewer-tab-label'), 'Review.md');
    assert.equal(await reading.evaluate(el => el.scrollTop), scroll);
    await page.locator('.viewer-tab-label').filter({ hasText: '书架原型.html' }).click();
    assert(await page.frameLocator('#viewer .viewer-body:not([hidden]) iframe').locator('#mode').isChecked());
    await page.locator('.viewer-tab-label').filter({ hasText: '书架设计.png' }).click();
    await page.locator('.viewer-is-image img').evaluate(img => img.decode());
    await page.locator('.viewer-tab-label').last().click();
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
    const frame = page.frameLocator('#viewer .viewer-body:not([hidden]) iframe');
    await frame.locator('summary').click();
    assert.equal(await frame.locator('h1').evaluate((el) => getComputedStyle(el).fontSize), '19px');
    assert.equal(await frame.locator('script,img[src]').count(), 0);
    await page.getByRole('button', { name: '切换页面宽度' }).click();
    assert((await page.locator('#viewer .viewer-body:not([hidden]) iframe').boundingBox()).width <= 375);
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
    assert.equal(await switcher.innerText(), '经典');
    await page.click('#top [data-desk=layout]');
    await page.waitForSelector('#conversation .thread');
    await page.click('#top [data-act=preferences]');
    await page.click('#cp-tab-appearance');
    await page.locator('#cp-panel-appearance label').filter({ hasText: '深色' }).first().click();
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.documentElement.style.colorScheme === 'dark');
    await shot('night');
    // Cross-surface regressions in the default chat layout, in an isolated WebView equivalent.
    const app = await browser.newPage({ viewport: { width: 1320, height: 580 }, reducedMotion: 'reduce' });
    app.setDefaultTimeout(5000);
    await app.goto(url);
    await app.waitForSelector('#overview .deskrow');
    const compose = app.locator('#dock textarea');
    await compose.fill('暂不发送');
    assert.equal(await app.evaluate(() => window.relayCombHasDrafts()), true);
    for (const width of [1100,1099,960,851,820]) {
      await app.setViewportSize({ width, height: 580 });
      if (width === 1099) await app.waitForSelector('#overview', {state:'hidden'});
      if (!await app.isVisible('#overview')) await app.click('#top [data-desk=overview]');
      await app.locator('#dock [data-command=preview]').click({trial:true});
      assert.equal(await compose.inputValue(), '暂不发送');
    }
    await compose.fill('');
    assert.equal(await app.evaluate(() => window.relayCombHasDrafts()), false);
    await app.click('#top [data-act=ask-panel]');
    for (const width of [1200,1201,1320,1600]) {
      await app.setViewportSize({ width, height: 780 });
      await app.waitForFunction(() => {
        const r = document.querySelector('#team-ask').getBoundingClientRect();
        return r.width > 0 && r.left >= 0 && r.right <= innerWidth;
      });
    }
    await app.keyboard.press('Escape');
    await app.click('#top [data-act=new]');
    assert.match(await app.innerText('dialog[open]'), /创建并模拟/);
    assert.doesNotMatch(await app.innerText('dialog[open]'), /可能产生费用/);
    await app.keyboard.press('Escape');
    await app.click('[data-desk=history]');
    await app.getByText('关键决定',{exact:true}).first().waitFor();
    await app.waitForSelector('#rail .ticket .wait', {state:'attached',timeout:12000});
    await app.evaluate(() => window.relayCombShowPending());
    await app.waitForSelector('.workbench.inspecting #lens .node-overview');
    await app.click('#lens [data-desk=close]');
    const jump = app.locator('#canvas .rc6g-jump');
    const flow = (await jump.getAttribute('data-desk')).slice('handoff:'.length);
    await jump.click();
    assert.equal(await app.locator('#document details[open] .handoff-entry:focus').getAttribute('data-flow'),flow);
    await app.click('#workbar [data-desk=history]');
    await app.emulateMedia({reducedMotion:'no-preference'});
    assert.equal(await app.evaluate(() => {
      document.documentElement.classList.add('team-occluded');
      const state = getComputedStyle(document.querySelector('#canvas'),'::before').animationPlayState;
      document.documentElement.classList.remove('team-occluded');
      document.documentElement.classList.add('native-team');
      window.teamLayout(true);
      return state;
    }), 'paused');
    await app.waitForSelector('.shell:not(.workbench)');
    await app.evaluate(() => window.teamLayout(false));
    await app.waitForSelector('.workbench');
    assert.equal(await app.locator('#top .layout-switch').count(), 0);
    await app.click('#top [data-act=preferences]');
    await app.click('#cp-tab-shortcuts');
    assert.equal(await app.locator('#cp-panel-shortcuts h4').count(),3);
    await app.close();

    // A native host must replace the second toolbar without losing its commands.
    const host = await browser.newPage({viewport:{width:820,height:700}});
    host.on('pageerror', e => errors.push(e.message));
    host.setDefaultTimeout(5000);
    await host.addInitScript(() => {
      window.teamUnifiedToolbar = true;
      document.addEventListener("DOMContentLoaded", () => document.documentElement.classList.add("native-team"));
    });
    await host.goto(url);
    await host.waitForSelector('.team-unified .thread');
    const command = name => host.evaluate(name => window.teamToolbar(name), name);
    for (const width of [820, 1300]) {
      await host.setViewportSize({width,height:700});
      assert.equal(await host.locator('#top').isVisible(), false);
      assert.equal((await host.locator('#conversation').boundingBox()).y, 52);
      await command('tasks');
      await host.waitForSelector('#modalTitle:focus');
      await command('preferences');
      assert.equal(await host.locator('dialog[open]').count(), 1);
      await host.keyboard.press('Escape');
      await command('preferences');
      await host.waitForSelector('.cp-dialog[open]');
      await host.keyboard.press('Escape');
      await command('classic');
      await host.waitForSelector('.shell:not(.workbench)');
      await command('graph');
      await command('chat');
      await host.waitForSelector('.workbench');
    }
    await command('new');
    await host.waitForSelector('dialog[open] textarea');
    await host.keyboard.press('Escape');
    await host.close();

    // Simulate the local WK bridge, with no permission to start a model.
    assert.equal(await page.locator('[data-desk=requestCalls]').count(), 0);
    const local = await browser.newPage({viewport:{width:1320,height:820}});
    let enabled = false;
    local.on('pageerror', e => errors.push(e.message));
    local.setDefaultTimeout(4000);
    await local.addInitScript(() => {
      window.requests = [];
      window.webkit = {messageHandlers: {teamCalls: {postMessage: x => window.requests.push(x)}}};
    });
    await local.route('**/state', async route => {
      const response = await route.fetch();
      if (response.status() !== 200) return route.fulfill({response});
      const data = await response.json();
      await route.fulfill({response, json: {...data, preview: 'project', execute: enabled, pendingCalls: 2}});
    });
    await local.goto(url);
    const enable = local.locator('.call-gate [data-desk=requestCalls]');
    await enable.waitFor();
    const pos = await enable.boundingBox();
    assert.equal(pos.width, 44);
    assert.equal(pos.height, 44);
    assert(pos.y + 44 <= (await local.locator('#dock').boundingBox()).y);
    assert.match(await local.innerText('.call-gate'), /2 项需求待领取/);
    if (process.env.O) await local.screenshot({path:process.env.O+'/play.png'});
    await enable.evaluate(button => button.click());
    assert.equal(await local.evaluate(() => window.requests.length), 0);
    await enable.click();
    assert.equal(await local.evaluate(() => window.requests[0].action), 'requestCalls');
    await local.click('#top [data-desk=layout]');
    await local.waitForSelector('#top .tools [data-desk=requestCalls]');
    await local.click('#top [data-desk=layout]');
    enabled = true;
    await local.goto('about:blank');
    await local.goto(url);
    const stop = local.locator('#top [data-desk=stopCalls]');
    await stop.waitFor();
    assert(!(await enable.isVisible()));
    assert.equal(await stop.evaluate(el => el.getBoundingClientRect().width), 30);
    if (process.env.O) await local.screenshot({path:process.env.O+'/stop.png'});
    await stop.click();
    assert.equal(await local.evaluate(() => window.requests[0].action), 'stopCalls');
    let interrupted = false;
    await local.unroute('**/state');
    await local.route('**/state', async route => {
      const response = await route.fetch();
      if (response.status() !== 200) return route.fulfill({response});
      const data = await response.json();
      data.runs = [];
      for (const t of data.tasks) {
        t.done = {pm:{text:'{"version":2}'}, design:{text:'<html><body>书架</body></html>'}};
        t.ready = ['tech','handoff'];
        t.problems = {handoff:'交接未完成'};
        const tool = t.agents.tech[0], member = 'design.' + t.agents.design[0];
        data.available = [...new Set(Object.values(t.agents).flat())];
        t.messages = [{id:'peer',peer:'tech',role:'design',speaker:'Reed',rev:t.rev,member,
          question:'进度如何展示？',answer:'**显示章节**'}];
        data.runs.push({id:t.id+'tech',stage:'tech',tool,status:interrupted?'unknown':'running',canResume:interrupted,task:t.id,rev:t.rev,
          started:Math.floor(Date.now()/1000)-78});
      }
      await route.fulfill({response,json:{...data,execute:true,writable:true,preview:'project'}});
    });
    await local.reload();
    await local.locator('.rc6g-elapsed').filter({hasText:/1/}).first().waitFor();
    assert.deepEqual(await local.locator('#canvas .rc6g-action').evaluateAll(nodes =>
      nodes.map(node => node.dataset.act)), ['nodeRetry:handoff']);
    if (process.env.O) await local.screenshot({path:process.env.O+'/nodes.png'});
    await local.click('#canvas [data-stage="design"]');
    await local.click('#lens [data-act="peers:design"]');
    await local.locator('.peer-thread strong').filter({hasText:'显示章节'}).waitFor();
    await local.keyboard.press('Escape');
    await local.waitForSelector('#lens [data-act="peers:design"]:focus');
    await local.click('#lens [data-desk=close]');
    const retry = local.getByRole('button',{name:'界面交接 · 重试失败的任务'});
    const box = await retry.boundingBox();
    const title = await local.locator('[data-stage=handoff] .rc6g-slot-title').boundingBox();
    assert(box.y + box.height <= title.y);
    const spinner = local.locator('.rc6g-running .rc6g-node-status').first();
    const animation = () => spinner.evaluate(el => getComputedStyle(el,'::before').animationName);
    await local.emulateMedia({reducedMotion:'no-preference'});
    assert.equal(await animation(),'rc6g-spin');
    await local.emulateMedia({reducedMotion:'reduce',colorScheme:'dark'});
    assert.equal(await animation(),'none');
    await retry.focus();
    if (process.env.O) await local.screenshot({path:process.env.O+'/keyboard.png'});
    await retry.press('Enter');
    await local.waitForSelector('dialog[open] [data-act=confirm]');
    await local.keyboard.press('Escape');
    assert(await retry.evaluate(el => el===document.activeElement));
    await local.click('#canvas [data-stage="design"]');
    await local.click('#lens .delivery > summary');
    await local.click('#lens [data-act="outputs:design"]');
    await local.frameLocator('.viewer-is-html iframe').getByText('书架').waitFor();
    await local.click('.viewer-graph');
    await local.click('#canvas [data-stage="pm"]');
    await local.click('#lens .delivery > summary');
    await local.click('#lens [data-act="outputs:pm"]');
    await local.locator('.viewer-is-text pre').filter({hasText:'version'}).waitFor();
    interrupted = true;
    await local.reload();
    await local.click('#canvas [data-stage="tech"]');
    await local.click('#lens [data-act^="resumeInterrupted:"]');
    assert.match(await local.innerText('#modal'), /已完成的成员不会重跑/);
    await local.keyboard.press('Escape');
    await local.unroute('**/state');
    const operations = [];
    let receipt, approved = false;
    await local.route('**/state', async route => {
      const response = await route.fetch();
      if (response.status() !== 200) return route.fulfill({response});
      const data = await response.json();
      for (const t of data.tasks) {
        t.ready = approved ? [] : ['release'];
        t.templates.release = {kind:'local', name:'本地打包', target:''};
        t.candidate = 'abc';
        t.done.integrate = {patch:'example'};
        if (approved) t.seq++;
        if (approved) t.done.release = { text:'已确认', handoff:{template:{kind:receipt?.run?'git':'local'}}, receipt };
        if (receipt) t.seq++;
      }
      await route.fulfill({response,json:{...data,runs:[],execute:false,writable:true,preview:'project'}});
    });
    await local.route('**/command', async route => {
      const q = route.request().postDataJSON();
      if (q.op === 'initialize') return route.continue();
      if (q.op === 'decision') {
        assert.equal(q.candidate,'abc');
        approved = true;
        return route.fulfill({json:{id:q.id}});
      }
      operations.push(q.op);
      if (q.op === 'releasePlan') return route.fulfill({json:{token:'plan',plan:{version:q.version,candidate:'abc'}}});
      if (q.op === 'releaseBundle') return route.fulfill({json:{zip:'UEsFBgAAAAAAAAAAAAAAAAAAAAAAAA=='}});
      assert.equal(q.op,'releaseStart');
      assert.equal(q.token,'plan');
      assert.equal(q.confirm,true);
      receipt = {state:'packed',version:'v1'};
      await route.fulfill({json:receipt});
    });
    await local.reload();
    await local.click('#canvas [data-stage="release"]');
    await local.click('#lens [data-act=decision]');
    await local.fill('#modal [name=text]','已验收，准备本地交付包');
    await local.click('#modal [data-act=confirm]');
    await local.waitForSelector('#modal [name=version]');
    assert.deepEqual(operations,[]);
    await local.keyboard.press('Escape');
    await local.click('#lens [data-act=releasePlan]');
    await local.fill('#modal [name=version]', 'v1');
    await local.click('#modal [data-act=confirm]');
    await local.getByText('生成交付包？',{exact:true}).waitFor();
    assert.deepEqual(operations,['releasePlan']);
    await local.click('#modal [data-act=confirm]');
    await local.waitForSelector('#lens [data-act=releaseBundle]');
    assert.deepEqual(operations,['releasePlan','releaseStart']);
    const download = local.waitForEvent('download');
    await local.click('#lens [data-act=releaseBundle]');
    assert.match((await download).suggestedFilename(), /-v1[.]zip$/);
    receipt = {state:'waiting', version:'v1', run:42, stages:{build:'success',test:'in_progress'}};
    await local.reload();
    await local.click('#canvas [data-stage="release"]');
    await local.locator('#lens').filter({hasText:'自动化测试 执行中'}).waitFor();
    assert.match(await local.innerText('#canvas'),/自动化测试中/);
    if (process.env.O) await local.screenshot({path:process.env.O+'/release.png'});
    receipt = {...receipt, state:'unverified'};
    await local.reload();
    await local.waitForFunction(() => window.relayCombPending?.()?.reason.includes('待核对流水线'));
    await local.close();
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
