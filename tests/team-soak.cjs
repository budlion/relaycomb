// Synthetic state transitions only. No approvals reach the demo service.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const { once } = require('node:events');

// Set SOAK_SECONDS=14400 for a four-hour run. Export O to a dedicated output
// directory. Fixed rounds still work for comparison with older short runs.
const fs = require('node:fs');
const out = process.env.O;
const target = Number(process.env.SOAK_SECONDS || 0);
const rounds = Number(process.env.ROUNDS || 8);
assert(out, 'Set O to an output directory');
assert(Number.isSafeInteger(target) && target >= 0 && Number.isSafeInteger(rounds) && rounds > 0);
fs.mkdirSync(out, { recursive: true });
const write = (name, data) => {
  const filename = out + '/' + name + '.json';
  fs.writeFileSync(filename+'.tmp', JSON.stringify(data, null, 2));
  fs.renameSync(filename+'.tmp', filename);
};
function summary(stats, status) {
  const last = stats.at(-1);
  const tail = stats.filter(s => s.seconds >= last.seconds - 7200);
  const half = Math.floor(tail.length/2);
  const average = (samples,key) => samples.reduce((sum,s)=>sum+s[key],0)/samples.length;
  const trend = {};
  if (half >= 2) for (const key of ['nodes', 'heapMB']) {
    const before = average(tail.slice(0,half),key);
    const after = average(tail.slice(-half),key);
    trend[key] = {before,after,growthPercent:100*(after-before)/before};
  }
  const full = last.seconds >= 14400 && tail.length > 100 && last.seconds-tail[0].seconds >= 7100;
  const growth = Object.values(trend).some(v=>v.growthPercent > 5);
  return {status,seconds:last.seconds,samples:stats.length,updates:last.updates,
    over50:stats.reduce((n,s)=>n+s.over50,0), maxP95:Math.max(...stats.map(s=>s.p95||0)),
    tailHours:2,trend, fourHourReview:!full?'insufficient-duration-or-samples':
      status!=='complete'?'incomplete':growth?'inspect-growth':'inspect-raw-series'};
}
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
    let phase = 0;
    await page.route('**/state', async route => {
      const response = await route.fetch({headers:{...route.request().headers(),'if-none-match':''}});
      // Playwright retains APIResponse bodies until disposal, including synthetic polling.
      let data;
      try {
        assert.equal(response.status(), 200);
        data = await response.json();
      } finally { await response.dispose(); }
      data.runs = [];
      data.version="soak-"+(++phase);
      for (const t of data.tasks) {
        t.seq += 100 + phase;
        t.ready = ['tech'];
        t.done = {};
        t.flows = Array.from({length:60}, (_,i) => ({
          id:String(i), at:1700000000+i, label:'交接', from:'pm', to:'tech',
          rev:t.rev, text:'记录 ' + i + '\n\n|状态|处理|\n|---|---|\n|等待|继续|'
        }));
        t.flows.push({...t.flows[0],rev:t.rev-1,text:'旧版内容'});
        for (const [i,stage] of ['pm','design','tech','handoff','core','qa','review'].entries())
          data.runs.push({id:t.id+i, stage, task:t.id, rev:t.rev, tool:t.agents[stage]?.[0] || t.agents.pm[0],
            status:'running', activity:['检查变更 '+phase], started:Math.floor(Date.now()/1000)-80});
      }
      return route.fulfill({json:data});
    });
    await page.goto(url);
    const group = page.locator('.live-group');
    await group.getByText(/7 位成员执行中/).waitFor();
    await page.locator('#dock textarea').fill('保留草稿');
    const session = await page.context().newCDPSession(page);
    await session.send('Performance.enable');
    await page.evaluate(()=>{
      const times=window.times=[];
      let prev=performance.now();
      requestAnimationFrame(function tick(now){times.push(now-prev);prev=now;requestAnimationFrame(tick)});
    });
    const stats=[];
    const start=performance.now();
    for(let i=0;target ? !i || stats.at(-1).seconds < target : i<=rounds;i++){
      if(i) for(let j=0;j<20;j++){
        await group.locator('summary').click();
        await page.waitForTimeout(1450);
      }
      await session.send('HeapProfiler.collectGarbage');
      const {metrics}=await session.send('Performance.getMetrics');
      const metric=k=>metrics.find(x=>x.name===k).value;
      const times=await page.evaluate(()=>window.times.splice(0).sort((a,b)=>a-b));
      const sample={seconds:Math.floor((performance.now()-start)/1000),updates:phase,heapMB:+(metric('JSHeapUsedSize')/1048576).toFixed(2),nodes:metric('Nodes'),frames:times.length,p95:times[Math.floor(times.length*.95)],over50:times.filter(t=>t>50).length};
      if (i) assert.ok(phase > stats.at(-1).updates, 'polling stalled');
      stats.push(sample);
      console.log(sample);
      write('soak-live',stats);
      write('soak-summary',summary(stats,'running'));
      if(i) assert.ok(times.length,'animation frames stalled');
      assert.equal(await page.locator('#dock textarea').inputValue(),'保留草稿');
      assert.deepEqual(errors,[]);
    }
    assert.ok(phase>5);
    assert.ok(stats.at(-1).nodes < stats[0].nodes*3, 'retained DOM grew after redraws');
    assert.ok(stats.at(-1).heapMB < stats[0].heapMB+5, 'retained heap grew after redraws');
    const final=summary(stats,'complete');
    write('soak-summary',final);
    if (target>=14400) assert.equal(final.fourHourReview,'inspect-raw-series',JSON.stringify(final));
    console.log('PASS polling, retained DOM, heap and draft',final.fourHourReview);
  } finally {
    lines.close();
    service.stdin.end();
    await browser.close();
  }
}
main().catch(e => {
  write('soak-error',{status:'failed',message:e.message.split('\n')[0].replace(/#[-\w]+/g,'#…')});
  console.error(e); process.exitCode = 1;
});
