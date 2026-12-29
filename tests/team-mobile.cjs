const {chromium}=require('playwright'), assert=require('node:assert/strict');
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.TEAM_MOBILE_BROWSER});
 try{
 const p=await browser.newPage({isMobile:true,hasTouch:true,viewport:{width:360,height:800}});
 p.setDefaultTimeout(12000);
 const errors=[];
 p.on('pageerror',e=>errors.push(e.message));
 const url=process.env.LOCAL_TEAM;
 await p.route('**/*',r=>r.request().url().startsWith(url.split('#')[0]) ? r.continue():r.abort());
 // Model the native boundary in memory. No script has access to the host journal.
 let saved=null, revoked=false;
 const writes=[];
 p.on('request',req=>{if(req.method()==='POST'||req.url().endsWith('/drafts')) writes.push(req.method());});
 await p.exposeFunction('journalRead',()=>saved);
 await p.exposeFunction('journalWrite',value=>{saved=value;return true;});
 await p.exposeFunction('journalForget',()=>{revoked=true;saved=null;});
 await p.addInitScript(()=>{
   window.relayTeamJournal={read:window.journalRead,write:window.journalWrite,revoke:window.journalForget};
 });
 await p.goto(url);
 const text=p.locator('#dock textarea');
 const title=p.locator('#top .desk-title');
 const assertSelection=async()=>assert.match(await title.textContent(),/移动端阅读进度/);
 await title.waitFor();
 assert.match(await title.textContent(),/另一条需求/);
 await title.click();
 await p.locator('#modal .listing .ticket').filter({hasText:'移动端阅读进度'}).click();
 await assertSelection();
 await text.fill('调整书架间距');
 for(const [width,height] of [[360,800],[884,884],[1024,768],[1194,834],[768,1024],[360,800]]){
   await p.setViewportSize({width,height});
   await p.waitForTimeout(450);
   await assertSelection();
   assert.equal(await text.inputValue(),'调整书架间距');
   const result=await p.evaluate(()=>({width:innerWidth,overflow:document.documentElement.scrollWidth-innerWidth,chat:!!document.querySelector('#dock').offsetWidth,graph:!!document.querySelector('#canvas .rc6g-port')?.offsetWidth}));
   console.log(result);
   assert.equal(result.overflow,0);
   if (width<=850) assert(await p.locator(".mobile-access").isVisible());
   assert.equal(result.graph, width > 850);
   if (process.env.O) await p.screenshot({path:process.env.O+'/'+width+'.png'});
   if(width===360){await p.tap('[data-desk=work]');await p.waitForSelector('#canvas .rc6g-port');await p.tap('[data-desk=chat]');}
 }
 for (const direction of ['vertical','horizontal',null]) {
   await p.setViewportSize({width:804,height:810});
   await p.evaluate(axis=>{
     const root=document.documentElement;
     if (!axis) return root.removeAttribute('data-team-fold');
     root.dataset.teamFold=axis;
     for (const [name,value] of Object.entries({x:395,y:390,width:14,height:20}))
       root.style.setProperty('--team-fold-'+name,value+'px');
   },direction);
   await p.waitForTimeout(300);
   const stage=await p.locator('#stage').boundingBox();
   const input=await text.boundingBox();
   await assertSelection();
   assert.equal(await text.inputValue(),'调整书架间距');
   assert(input && input.y+input.height<=810);
   if(direction==='vertical') assert(stage.x>=409 && input.x+input.width<=395);
   if(direction==='horizontal') assert(stage.y+stage.height<=390 && input.y>=410);
   if(!direction) assert.equal(stage,null);
   if(direction && process.env.O) await p.screenshot({path:process.env.O+'/'+direction+'.png'});
 }
 await p.setViewportSize({width:1194,height:834});
 console.log('review');
 await p.waitForSelector('#conversation [data-desk="doc:0"]');
 assert.equal(await p.locator('.desk-review').count(),0);
 await p.click('#conversation [data-desk="doc:0"]');
 await p.click('#viewer .viewer-toggle');
 const body=p.locator('#viewer .viewer-body:not([hidden])');
 await body.evaluate(el=>el.scrollTop=350);
 assert.equal(await p.evaluate(()=>window.relayCombFlushDrafts()),true);
 assert(saved.includes('调整书架间距') && !saved.includes('Read this paragraph.'));
 const prepare=()=>p.evaluate(async()=>{
   const journal=await import('/drafts.js');
   return (await journal.prepareReceipt({op:'create',goal:'SYNTHETIC_ONLY'})).request;
 });
 const request=await prepare();
 assert(!saved.includes('SYNTHETIC_ONLY'));
 await p.reload();
 console.log('restoring');
 await p.waitForSelector('#viewer .viewer-source');
 assert.equal(await text.inputValue(),'调整书架间距');
 assert.equal(await body.evaluate(el=>el.scrollTop),350);
 assert.equal(await prepare(),request);
 assert(await p.evaluate(async()=>{
   const journal=await import('/drafts.js');
   const receipt=await journal.prepareReceipt({op:'create',goal:'SYNTHETIC_ONLY'});
   receipt.acknowledge();
   await journal.flushDrafts();
   return !journal.unresolved();
 }));
 await assertSelection();
 // Simulate a newer revision received on reconnect. Do not reuse the old draft or review.
 await p.route('**/state',async route=>{
   const response=await route.fetch({headers:{...route.request().headers(),'if-none-match':''}});
   const data=await response.json();
   const selected=data.tasks.find(t=>t.title==='移动端阅读进度');
   selected.rev++;
   selected.done={};
   return route.fulfill({json:data});
 });
 await p.reload();
 await title.waitFor();
 await assertSelection();
 assert.equal(await text.inputValue(),'');
 assert.equal(await p.locator('#viewer .viewer-source').count(),0);
 console.log('PASS non-default requirement across folds, reload and revision change, no stale review or draft');
 console.log('revoking');
 await p.route('**/state',r=>r.fulfill({status:403,body:'{}'}));
 await p.waitForSelector('body > [role="alert"]');
 assert.equal(await text.count(),0);
 assert(revoked && saved===null);
 assert.deepEqual(writes,[]);
 console.log('PASS device-only journal, document offset, no replay, revoked content cleared');
 assert.deepEqual(errors,[]);
 }finally{await browser.close()}
})().catch(e=>{console.error(e.message.split('Call log')[0]);process.exitCode=1})
