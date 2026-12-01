// Team → Edit: the Administrator moves a person to another unit (two taps,
// with the warning that hours and roster go with them). Kitchen/Floor Managers
// and Administrator accounts never get the option. Synthetic data; the server
// is replaced (what the server allows is checked in tests/integration/move-unit.mjs).
import {createServer} from 'node:http';
import {readFileSync,mkdirSync} from 'node:fs';
import {resolve,extname} from 'node:path';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);const pw=require(process.env.PLAYWRIGHT_PATH||'playwright');const {devices}=pw;
const ENGINE=process.env.E2E_BROWSER==='webkit'?'webkit':'chromium';
const server=createServer((req,res)=>{try{const p=resolve('.'+(req.url==='/'?'/index.html':req.url.split('?')[0]));res.setHeader('Content-Type',({'.js':'text/javascript','.css':'text/css','.png':'image/png'})[extname(p)]||'text/html');res.end(readFileSync(p));}catch{res.writeHead(404).end();}});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
mkdirSync('tmp/qa',{recursive:true});
const browser=await pw[ENGINE].launch();
const K='00000000-0000-4000-8000-0000000000k1',A='00000000-0000-4000-8000-0000000000a1',S='00000000-0000-4000-8000-0000000000s1';
try{
for(const [size,options] of [['iphone',devices['iPhone 13']],['desktop',{viewport:{width:1440,height:1000}}]]){
 const context=await browser.newContext({...options,serviceWorkers:'block'});const page=await context.newPage();const errors=[];page.on('pageerror',e=>errors.push(String(e)));
 await page.route('https://**/*',route=>route.abort());
 await page.goto(`http://127.0.0.1:${server.address().port}`);
 const setup=role=>page.evaluate(([role,K,A,S])=>{
  currentManagerRole=role;sessionStorage.setItem('marinara_staff_identity',JSON.stringify({name:'QA Manager',role}));
  document.querySelector('#loginScreen').classList.add('hidden');showOnlyManagerScreen('managerScreen');setManagerHeader('Hawthorne');setManagerNavActive('home');
  window.__team=[{id:K,name:'QA Kitchen Lead',department:'Kitchen',role:'kitchen_manager',active:true},{id:A,name:'QA Admin Two',department:'Floor',role:'manager',active:true},{id:S,name:'QA Cook',department:'Kitchen',role:'staff',active:true}];
  window.__moves=[];window.__fail=null;const orig=window.__orig||managerApi;window.__orig=orig;
  managerApi=async(action,args={})=>{
   if(action==='manager_team')return{manager:{role,location:'Hawthorne'},team:window.__team,visa_hours:[]};
   if(action==='manager_permissions_list')return{managers:[]};
   if(action==='manager_staff_move_unit'){window.__moves.push(args);if(window.__fail)throw new Error(window.__fail);const p=window.__team.find(x=>x.id===args.staff_id);window.__team=window.__team.filter(x=>x!==p);return{staff_id:p.id,name:p.name,from:'Hawthorne',location:args.location};}
   return orig(action,args);};
 },[role,K,A,S]);
 // Administrator
 await setup('manager');
 await page.locator('[data-manager-nav="team"]').click();await page.getByRole('button',{name:'QA Kitchen Lead',exact:true}).waitFor();
 const panel=`[data-edit-panel="${K}"]`;
 await page.locator(`#teamList [data-team-row="${K}"] .team-edit-btn`).click();
 const box=page.locator(`${panel} [data-move-unit]`);await box.waitFor({state:'visible'});
 assert.match(await box.innerText(),/Works in Hawthorne[\s\S]*hours and roster with them/);
 assert.deepEqual(await box.locator('option').allInnerTexts(),['Move to…','Paddington','Clayfield']);
 assert.equal(await page.locator(`[data-edit-panel="${A}"] [data-move-unit]`).count(),0,'an Administrator account cannot be moved');
 assert.equal(await page.locator(`[data-edit-panel="${S}"] [data-move-unit]`).count(),1,'staff can be moved too');
 const btn=box.locator('.team-move-unit-btn');
 await btn.click();
 assert.match(await page.locator(`${panel} .team-edit-message`).innerText(),/Choose the unit/);
 await box.locator('select').selectOption('Clayfield');
 await btn.click();
 assert.equal((await btn.innerText()).trim(),'Tap again to move to Clayfield');
 assert.match(await page.locator(`${panel} .team-edit-message`).innerText(),/will show in Clayfield, not in Hawthorne/);
 assert.equal(await page.evaluate(()=>window.__moves.length),0,'not moved on the first tap');
 await page.screenshot({path:`tmp/qa/${size}-move-unit.png`,fullPage:true});
 const over=await page.evaluate(()=>document.documentElement.scrollWidth>document.documentElement.clientWidth);assert.equal(over,false,'no sideways scroll');
 // Choosing another unit resets the confirmation.
 await box.locator('select').selectOption('Paddington');assert.equal((await btn.innerText()).trim(),'Move');
 await box.locator('select').selectOption('Clayfield');await btn.click();
 await page.evaluate(()=>{window.__fail='They are clocked in now. Clock them out first.';});
 await btn.click();
 await page.locator(`${panel} .team-edit-message`).filter({hasText:'They are clocked in now.'}).waitFor();
 assert.equal((await btn.innerText()).trim(),'Move');
 await page.evaluate(()=>{window.__fail=null;});
 await btn.click();await btn.click();
 await page.locator('#teamMessage').filter({hasText:'QA Kitchen Lead moved to Clayfield.'}).waitFor();
 assert.deepEqual(await page.evaluate(()=>window.__moves.at(-1)),{staff_id:K,location:'Clayfield'});
 await page.locator(`#teamList [data-team-row="${K}"]`).waitFor({state:'detached'});
 // Kitchen Manager: no move option.
 await setup('kitchen_manager');
 await page.locator('[data-manager-nav="home"]').click();await page.locator('[data-manager-nav="team"]').click();await page.getByRole('button',{name:'QA Cook',exact:true}).waitFor();
 await page.locator(`#teamList [data-team-row="${S}"] .team-edit-btn`).click();
 await page.locator(`[data-edit-panel="${S}"] .team-edit-name`).waitFor({state:'visible'});
 assert.equal(await page.locator('[data-move-unit]').count(),0,'Kitchen Manager never sees the move');
 assert.deepEqual(errors,[]);
 await context.close();
}
console.log(`PASS (${ENGINE}): Administrator moves a person to another unit with two taps and the warning; errors shown; Administrators and Kitchen Managers get no move; no overflow.`);
}finally{await browser.close();server.close();}
