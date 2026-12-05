// Extra units: the Administrator ticks other units for a Kitchen/Floor Manager
// (Team → Edit → Other units); a manager with extra units can open the unit
// switch at the top. Synthetic data; the server is replaced (what the server
// allows is checked in tests/integration/extra-units.mjs).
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
  window.__team=[{id:K,name:'QA Kitchen Lead',department:'Kitchen',role:'kitchen_manager',active:true},{id:A,name:'QA Admin Two',department:'Floor',role:'manager',active:true},{id:S,name:'QA Cook',department:'Kitchen',role:'staff',active:true}];
  window.__moves=[];window.__extra=[];window.__fail=null;const orig=window.__orig||managerApi;window.__orig=orig;
  managerApi=async(action,args={})=>{
   if(action==='manager_team')return{manager:{role,location:'Hawthorne'},team:window.__team,visa_hours:[]};
   if(action==='manager_permissions_list')return{managers:[]};
   if(action==='manager_extra_units')return{units:['Hawthorne','Palm Beach','Clayfield'],managers:[{staff_id:K,home:'Hawthorne',locations:['Clayfield']}]};
   if(action==='manager_extra_units_set'){window.__extra.push(args);return{staff_id:args.staff_id,home:'Hawthorne',locations:args.locations};}
   if(action==='manager_units')return role==='manager'?{home:'Hawthorne',current:'Hawthorne',units:[{location:'Hawthorne',people:9},{location:'Palm Beach',people:0},{location:'Clayfield',people:0}]}:window.__multi?{home:'Hawthorne',current:'Hawthorne',units:[{location:'Hawthorne',people:9},{location:'Palm Beach',people:2}]}:{home:'Hawthorne',current:'Hawthorne',units:[{location:'Hawthorne',people:9}]};
   if(action==='manager_unit_set'){window.__unitSet=args.location;throw new Error('QA: stop before reload');}
   if(action==='manager_staff_move_unit'){window.__moves.push(args);if(window.__fail)throw new Error(window.__fail);const p=window.__team.find(x=>x.id===args.staff_id);window.__team=window.__team.filter(x=>x!==p);return{staff_id:p.id,name:p.name,from:'Hawthorne',location:args.location};}
   return orig(action,args);};
  // Signed in only after the stub is in place (some screens ask the server at once).
  currentManagerRole=role;sessionStorage.setItem('marinara_staff_identity',JSON.stringify({name:'QA Manager',role}));
  document.querySelector('#loginScreen').classList.add('hidden');showOnlyManagerScreen('managerScreen');setManagerHeader('Hawthorne');setManagerNavActive('home');
 },[role,K,A,S]);
 // Administrator
 await setup('manager');
 await page.locator('[data-manager-nav="team"]').click();await page.getByRole('button',{name:'QA Kitchen Lead',exact:true}).waitFor();
 await page.locator(`#teamList [data-team-row="${K}"] .team-edit-btn`).click();
 const box=page.locator(`[data-edit-panel="${K}"] [data-extra-units]`);await box.waitFor({state:'visible'});
 assert.match(await box.innerText(),/Other units[\s\S]*same role and access as in Hawthorne/);
 assert.deepEqual(await box.locator('label').allInnerTexts(),['Palm Beach','Clayfield'].map(x=>' '+x).map(x=>x.trim()));
 assert.equal(await box.locator('input[value="Clayfield"]').isChecked(),true,'already given');
 assert.equal(await box.locator('input[value="Palm Beach"]').isChecked(),false);
 assert.equal(await page.locator(`[data-edit-panel="${S}"] [data-extra-units]`).count(),0,'not for staff');
 assert.equal(await page.locator(`[data-edit-panel="${A}"] [data-extra-units]`).count(),0,'not for an Administrator');
 await box.locator('label').filter({hasText:'Palm Beach'}).click();
 await box.locator('.team-extra-units-save').click();
 await page.locator(`[data-edit-panel="${K}"] .team-edit-message`).filter({hasText:'Saved: also manages Palm Beach and Clayfield.'}).waitFor();
 assert.deepEqual(await page.evaluate(()=>window.__extra.at(-1)),{staff_id:K,locations:['Palm Beach','Clayfield']});
 await page.screenshot({path:`tmp/qa/${size}-extra-units.png`,fullPage:true});
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>document.documentElement.clientWidth),false,'no sideways scroll');
 // Floor Manager without extra units: the unit at the top cannot be opened.
 await setup('floor_manager');
 const reshow=()=>page.evaluate(()=>{showOnlyManagerScreen('managerMoreScreen');showOnlyManagerScreen('managerScreen');setManagerNavActive('home');});
 await reshow();
 await page.waitForFunction(()=>document.getElementById('rmLocation')?.disabled===true);
 // With extra units: it opens the unit switch.
 // Another Floor Manager signs in on this phone: checked again.
 await page.evaluate(()=>{window.__multi=true;sessionStorage.setItem('marinara_staff_identity',JSON.stringify({name:'QA Floor Two',role:'floor_manager'}));});
 await reshow();
 await page.waitForFunction(()=>document.getElementById('rmLocation')?.disabled===false);
 await page.locator('#rmLocation').click();
 await page.locator('[data-rm-unit="Palm Beach"]').waitFor({state:'visible'});
 assert.equal(await page.locator('[data-rm-unit]').count(),2,'home and the extra unit only');
 await page.locator('[data-rm-unit="Palm Beach"]').click();
 await page.waitForFunction(()=>window.__unitSet==='Palm Beach');
 await page.screenshot({path:`tmp/qa/${size}-extra-units-switch.png`,fullPage:true});
 assert.deepEqual(errors,[]);
 await context.close();
}
console.log(`PASS (${ENGINE}): Administrator gives a manager other units; staff and Administrators get no box; a manager with extra units opens the unit switch (home + extra only); no overflow.`);
}finally{await browser.close();server.close();}
