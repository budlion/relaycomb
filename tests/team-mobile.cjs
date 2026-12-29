const {chromium}=require('playwright'), assert=require('node:assert/strict');
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.TEAM_MOBILE_BROWSER});
 try{
 const p=await browser.newPage({isMobile:true,hasTouch:true,viewport:{width:360,height:800}});
 p.setDefaultTimeout(6000);
 const errors=[];
 p.on('pageerror',e=>errors.push(e.message));
 const url=process.env.LOCAL_TEAM;
 await p.route('**/*',r=>r.request().url().startsWith(url.split('#')[0]) ? r.continue():r.abort());
 await p.goto(url);
 const text=p.locator('#dock textarea');
 await text.fill('调整书架间距');
 for(const [width,height] of [[360,800],[884,884],[1024,768],[1194,834],[768,1024],[360,800]]){
   await p.setViewportSize({width,height});
   await p.waitForTimeout(450);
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
   assert.equal(await text.inputValue(),'调整书架间距');
   assert(input && input.y+input.height<=810);
   if(direction==='vertical') assert(stage.x>=409 && input.x+input.width<=395);
   if(direction==='horizontal') assert(stage.y+stage.height<=390 && input.y>=410);
   if(!direction) assert.equal(stage,null);
   if(direction && process.env.O) await p.screenshot({path:process.env.O+'/'+direction+'.png'});
 }
 assert.deepEqual(errors,[]);
 }finally{await browser.close()}
})().catch(e=>{console.error(e.message.split('Call log')[0]);process.exitCode=1})
