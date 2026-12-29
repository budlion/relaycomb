// Synthetic regression only. This does not certify human usability.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const {pathToFileURL}=require('node:url');
const path=require('node:path');

async function main(){
  const browser=await chromium.launch({executablePath:process.argv[2]});
  try{
    const page=await browser.newPage({viewport:{width:1300,height:800}});
    page.setDefaultTimeout(6000);
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    page.on('request',r=>{if(/^https?:/.test(r.url())) errors.push('network request')});
    await page.goto(pathToFileURL(path.resolve(__dirname,'team-blind-test.html')).href);
    const click=id=>page.locator('[data-id="'+id+'"]').first().click();
    const download=async()=>{
      const pending=page.waitForEvent('download');
      await click('export');
      const file=await pending,stream=await file.createReadStream();
      let bytes='';
      for await(const chunk of stream)bytes+=chunk.toString();
      await file.delete();
      return JSON.parse(bytes);
    };
    for(let i=0;i<5;i++){
      for(const key of ['begin','second']){
        await click(key);
        const title=(await page.innerText('.bar b')).trim();
        const v=await page.locator('.chat h2').count();
        await page.waitForSelector('select');
        assert.equal(await page.locator('.desk').count(),0);
        const answers=[i>=(v?4:3)?'记不清':title,'等待我评审','先澄清未决问题'];
        for(let j=0;j<3;j++)await page.locator('select').nth(j).selectOption({label:answers[j]});
        await click('answer');
      }
      for(let j=0;j<2;j++){
        await click('work');
        if(i===0)await click('spec');
        if(i===4&&j===0){await click('skip');continue;}
        await click('image');
        const v=(await page.innerText('aside h3')).split('r').at(-1);
        await click('rev'+v);
        await click('ask');
        await click('send');
      }
      await click('home');
      if(i===0){
        const partial=await download();
        assert.equal(partial.rows.length,2);
        assert.equal(partial.summary[0].verdict,'未完成');
      }
    }
    const {summary,rows}=await download();
    assert.equal(rows.length,10);
    for(const [i,s] of summary.entries()){
      assert.equal(s.n,5);
      assert.equal(s.all,i?4:3);
      assert.equal(s.verdict,i?'达到 4/5':'未达到 4/5');
      assert.equal(s.errors,1);
      assert(s.medianMs>0);
      const first=rows.filter(r=>r.order===1);
      for(const field of ['variant','scenario']) assert([2,3].includes(first.filter(r=>r[field]===i).length));
    }
    assert.equal(rows.filter(r=>r.completed).length,9);
    assert(rows.every(r=>r.exposureMs>=2990&&r.exposureMs<=3200));
    for(let i=0;i<10;i+=2){
      assert.notEqual(rows[i].variant,rows[i+1].variant);
      assert.notEqual(rows[i].scenario,rows[i+1].scenario);
    }
    page.once('dialog',d=>d.dismiss());
    await click('clear');
    assert.equal(await page.locator('table').count(),1);
    page.once('dialog',d=>d.accept());
    await click('clear');
    assert.equal(await page.locator('[data-id=export]').count(),0);
    await page.setViewportSize({width:360,height:800});
    await click('mobile');
    const pick=(i,value)=>page.locator('select').nth(i).selectOption({label:value});
    await click('observe');
    assert.match(await page.innerText('#hint'),/请记录/);
    for(let i=0;i<5;i++){
      await pick(0,i%2?'Android 折叠屏':'iPad');
      await pick(1,i%2?'TalkBack':'VoiceOver');
      for(let j=2;j<7;j++)await pick(j,i===4&&j===4?'需要提示':'独立完成');
      await click('observe');
      if(i===0)assert.equal((await download()).mobile.summary.verdict,'样本不足');
    }
    const mobile=await download();
    assert.equal(mobile.rows.length,0);
    assert.equal(mobile.mobile.summary.independent,4);
    assert.equal(mobile.mobile.summary.verdict,'达到 4/5');
    assert.deepEqual(mobile.mobile.summary.byStep[2],[4,1,0,0]);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),360);
    page.once('dialog',d=>d.accept());
    await click('clear');
    assert.equal(await page.locator('[data-id=export]').count(),0);
    assert.deepEqual(errors,[]);
    console.log('PASS simulated observer entries, missing data, 4/5 threshold, narrow layout, no upload');
    console.log('PASS synthetic sessions, masking, crossover, scoring, export and reset');
  }finally{await browser.close()}
}
main().catch(e=>{console.error(e);process.exitCode=1});
