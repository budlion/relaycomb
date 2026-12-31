// From the repo root: O=/path/to/audit node tests/team-visual.cjs [chrome-path]
// Disposable offline sample. No user projects, file picker, approval or model call.
const { chromium } = require('playwright');
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const { once } = require('node:events');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

async function main() {
  const browser = await chromium.launch({executablePath:process.argv[2]});
  const service = spawn('python3', ['-IB','src/fs_team_preview.py'], {stdio:['pipe','pipe','inherit']});
  const lines = createInterface({input:service.stdout});
  const out = process.env.O;
  if (out) fs.mkdirSync(out, {recursive:true});
  const errors = [], samples = [];
  try {
    const [url] = await Promise.race([once(lines,'line'),once(service,'exit').then(() => { throw Error('preview stopped'); })]);
    assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/#[-\w]+$/);
    for (const [width,height,colorScheme,reducedMotion] of [
      [1300,800,'light','no-preference'], [1024,720,'dark','reduce'],
      [390,844,'light','reduce'], [320,680,'dark','no-preference'],
    ]) {
      const page = await browser.newPage({viewport:{width:1300,height:800},colorScheme,reducedMotion});
      page.setDefaultTimeout(4500);
      page.on('pageerror', e => errors.push(e.message));
      await page.route('**/*', route => {
        const remote = new URL(route.request().url());
        if (/^https?:/.test(remote.protocol) && remote.origin !== new URL(url).origin) {
          errors.push('external request');
          return route.abort();
        }
        return route.continue();
      });
      const audit = async (name, selectors) => {
        await page.mouse.move(1,1);
        await page.waitForTimeout(300);
        const state = await page.evaluate(({name,selectors}) => {
          const boxes = {};
          for (const sel of selectors) {
            const el = document.querySelector(sel);
            if (!el || !el.getClientRects().length) continue;
            const r = el.getBoundingClientRect();
            const sizes = new Set();
            for (const child of el.querySelectorAll('*')) {
              if (child.getClientRects().length && [...child.childNodes].some(n=>n.nodeType===3 && n.textContent.trim()))
                sizes.add(getComputedStyle(child).fontSize);
            }
            boxes[sel] = {
              spill: Math.max(0,el.scrollWidth-el.clientWidth,Math.ceil(-r.left),Math.ceil(r.right-innerWidth)),
              sizes:[...sizes].sort(),
            };
          }
          const moving = document.getAnimations().filter(a=>a.playState==='running' && a.effect.getTiming().duration>1)
            .map(a=>a.animationName || a.transitionProperty || 'web animation');
          const defects = [];
          if (name === 'desk') {
            const review = document.querySelector('.desk-review').getBoundingClientRect();
            const chat = document.querySelector('#conversation').getBoundingClientRect();
            if (review.bottom > chat.bottom + 1) defects.push('first-screen review obscured');
          }
          if (name === 'classic') {
            const status = document.querySelector('.rc6g-activity summary').getBoundingClientRect();
            const dock = document.querySelector('#dock').getBoundingClientRect();
            if (status.bottom > dock.top + 1 && status.top < dock.bottom)
              defects.push('classic input covers status by ' + Math.round(status.bottom - dock.top));
            for (const seat of document.querySelectorAll('.rc6g-advisors .rc6g-person')) {
              const member = seat.getBoundingClientRect();
              const stage = seat.dataset.member.split('.')[0];
              const card = document.querySelector('#canvas [data-stage="'+stage+'"]').getBoundingClientRect();
              if (Math.min(member.bottom,card.bottom) > Math.max(member.top,card.top) + 1)
                defects.push(stage + ' member overlaps node');
            }
            if (innerWidth <= 390) {
              const toolbar = document.querySelector('#top');
              if (toolbar.offsetHeight > 100) defects.push('classic toolbar exceeds two rows');
              const port = document.querySelector('.rc6g-port').getBoundingClientRect();
              for (const card of document.querySelectorAll('.rc6g-pos-impact,.rc6g-pos-art')) {
                const r = card.getBoundingClientRect();
                if (r.left < port.left - 1 || r.right > port.right + 1) defects.push('clipped advisor ' + card.dataset.stage);
              }
            }
            const progress = document.querySelector('#top .title small');
            if (progress && progress.clientHeight > parseFloat(getComputedStyle(progress).lineHeight)*2 + 1)
              defects.push('progress wraps to three lines');
          }
          for (const item of document.querySelectorAll('.cp-dialog[open] .cp-tab')) {
            const r = item.getBoundingClientRect(), nav = item.parentElement.getBoundingClientRect();
            if (r.left < nav.left-1 || r.right > nav.right+1 || item.scrollWidth > item.clientWidth+1)
              defects.push('hidden settings category ' + item.id);
          }
          if (document.activeElement.matches('.cp-tab:focus-visible')) {
            const tab = document.activeElement;
            const style = getComputedStyle(tab);
            const outer = parseFloat(style.outlineOffset) + parseFloat(style.outlineWidth);
            const box = tab.getBoundingClientRect();
            const nav = tab.closest('.cp-nav'), clip = nav.getBoundingClientRect();
            if (getComputedStyle(nav).overflowY !== 'visible' &&
              (box.top - outer < clip.top - 1 || box.bottom + outer > clip.bottom + 1))
              defects.push('focus outline clipped by settings navigation');
          }
          return {boxes,defects,moving:[...new Set(moving)], pageSpill:document.documentElement.scrollWidth-innerWidth};
        },{name,selectors});
        const id = width+'-'+name;
        if (out) await page.screenshot({path:path.join(out,'audit-'+id+'.png')});
        samples.push({id,width,height,colorScheme,reducedMotion,...state});
        if (reducedMotion==='reduce' && state.moving.length) errors.push(id+' motion '+state.moving);
        for (const defect of state.defects) errors.push(id+' '+defect);
        if (state.pageSpill>1) errors.push(id+' body '+state.pageSpill);
        for (const [sel,box] of Object.entries(state.boxes))
          if (box.spill>1) errors.push(id+' '+sel+' '+box.spill);
      };
      await page.goto(url);
      await page.waitForSelector('#overview .deskrow');
      const task = page.locator('#overview [data-act="switch:T-1"]');
      if (await task.isVisible()) await task.click();
      await page.waitForSelector('.desk-review',{timeout:12000});
      await page.setViewportSize({width,height});
      await page.waitForTimeout(100);
      const panel = page.locator('#top [data-desk=overview]');
      if (!await page.isVisible('#overview')) await panel.click();
      await page.waitForSelector('#overview .deskrow');
      await audit('overview',['#overview']);
      if (await page.isVisible('#overview')) await page.click('#top [data-desk=overview]');
      await audit('desk',['#top','#conversation','.desk-review','#dock']);
      const settings = page.locator('#top [data-act=preferences]');
      await settings.focus();
      await page.keyboard.press('Enter');
      await page.focus('#cp-tab-project');
      for (const tab of ['project','appearance','roles','shortcuts']) {
        if (tab!=='project') await page.keyboard.press('ArrowRight');
        await page.waitForSelector('#cp-tab-'+tab+':focus[aria-selected=true]');
        await audit(tab,['.cp-dialog','.cp-body','#cp-panel-'+tab]);
      }
      await page.keyboard.press('Escape');
      await page.waitForSelector('#top [data-act=preferences]:focus');
      if (width===1300) {
        await settings.click();
        await page.click('#cp-tab-appearance');
        await page.locator('#cp-panel-appearance input[type=checkbox]').first().uncheck();
        await page.keyboard.press('Escape');
        await page.waitForSelector('html.quiet',{state:'attached'});
        // Reduced motion in preferences must suppress Web Animations as well as CSS.
        const composer = page.locator('#dock textarea');
        await composer.fill('@');
        await page.waitForSelector('#addressees .target');
        assert.equal(await composer.evaluate(input => {
          input.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape', bubbles:true}));
          return document.querySelectorAll('.departing').length;
        }),0);
        await page.waitForSelector('#addressees',{state:'hidden'});
        await composer.fill('未发送的主对话');
        await page.click('#top [data-act=ask-panel]');
        await page.click('#team-ask .askList [data-index="0"]');
        await page.click('#team-ask [data-ask=more]');
        await page.click('#team-ask .moreAsk [data-index="1"]');
        assert.equal(await page.locator('#team-ask').evaluate(el=>{
          el.querySelector('.askHistory').click();
          return el.getAnimations({subtree:true}).length;
        }),0);
        await page.click('#team-ask [data-ask=close]');
        assert.equal(await composer.inputValue(),'未发送的主对话');
        await composer.fill('');
        await panel.click();
        assert.deepEqual(await page.locator('#overview').evaluate(el =>
          el.getAnimations().filter(a=>a.effect.getTiming().duration > 1).map(a=>a.animationName)),[]);
        await panel.click();
        await settings.click();
        await page.click('#cp-tab-appearance');
        await page.locator('#cp-panel-appearance input[type=checkbox]').first().check();
        await page.keyboard.press('Escape');
        await page.waitForSelector('html:not(.quiet)',{state:'attached'});
        await panel.evaluate(button => {button.click(); button.click(); button.click();});
        await page.waitForSelector('#overview .deskrow');
        await panel.click();
        await page.waitForSelector('#overview',{state:'hidden'});
      }
      const approve = page.locator('.desk-review [data-act=approve]');
      await approve.click();
      await page.waitForSelector('#modal[open]');
      await audit('approval',['#modal','.sheet-body','#modal footer']);
      await page.keyboard.press('Escape');
      await page.click('.desk-review [data-desk=current]');
      await page.waitForSelector('#lens.review-wide');
      await audit('review',['#lens','.review-document']);
      if (width>=1024) {
        const graph = page.locator('#canvas');
        const before = await graph.boundingBox();
        await page.click('#top [data-act=ask-panel]');
        await page.waitForSelector('#team-ask:not([hidden])');
        await page.waitForTimeout(240);
        assert.deepEqual(await graph.boundingBox(),before);
        const lens = await page.locator('#lens').boundingBox();
        const ask = await page.locator('#team-ask').boundingBox();
        assert(lens.y >= ask.y + ask.height && lens.y + lens.height <= height);
        await page.keyboard.press('Escape');
        await page.waitForSelector('#team-ask',{state:'hidden'});
        await page.waitForSelector('#lens.review-wide');
      }
      await page.click('#lens [data-desk=close]');
      if (width<851 && !await page.isVisible('#canvas')) await page.click('#top [data-desk=work]');
      await page.click('#canvas [data-stage=design]');
      await page.waitForSelector('#lens .delivery');
      await audit('inspector',['#lens','.node-title','.person']);
      await page.click('#lens [data-desk=close]');
      if (width<851 && await page.isVisible('#workbar [data-desk=chat]')) await page.click('#workbar [data-desk=chat]');
      await page.click('#top [data-desk=layout]');
      await page.waitForSelector('#rail .ticket',{state:'attached'});
      await audit('classic',['#top','#lens','#dock','#rail']);
      await page.click('#top [data-desk=layout]');
      await page.waitForSelector('.workbench #conversation');
      if (await page.isVisible('#top [data-act=ask-panel]')) {
        await page.click('#top [data-act=ask-panel]');
        await page.waitForSelector('#team-ask:not([hidden])');
        await audit('ask',['#team-ask']);
        await page.keyboard.press('Escape');
      }
      if (await page.isVisible('#top [data-act=new]')) {
        await page.click('#top [data-act=new]');
        await page.waitForSelector('dialog[open]');
        await audit('new',['dialog[open]','.sheet-body']);
        await page.keyboard.press('Escape');
      }
      console.log('checked',width,errors.filter(e=>e.startsWith(String(width))));
      await page.close();
    }
    assert.deepEqual(errors,[]);
    console.log('PASS',samples.length,'visual states, keyboard tabs, overflow and reduced motion');
  } finally {
    if (out) fs.writeFileSync(path.join(out,'audit-summary.json'),JSON.stringify({errors,samples},null,2));
    lines.close();
    service.stdin.end();
    await browser.close();
  }
}
main().catch(e=>{console.error(e);process.exitCode=1;});
