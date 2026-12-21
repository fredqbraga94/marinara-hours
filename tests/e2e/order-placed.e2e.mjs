// Stock → Order: "Mark placed" per supplier; the count of placed orders; a mark
// whose list changed after is flagged; unmark. Synthetic data; the server is
// replaced (what the server does is checked in tests/integration/order-placed.mjs).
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
try{
for(const [size,options] of [['iphone',devices['iPhone 13']],['desktop',{viewport:{width:1440,height:1000}}]]){
 const context=await browser.newContext({...options,serviceWorkers:'block'});const page=await context.newPage();const errors=[];page.on('pageerror',e=>errors.push(String(e)));
 await page.route('https://**/*',route=>route.abort());
 await page.goto(`http://127.0.0.1:${server.address().port}`);
 await page.evaluate(()=>{
  const L=(name,supplier,q)=>({item_id:name,name,supplier,counted:true,order_qty:q,order_unit:'ea',unit:'ea'});
  window.__lines=[L('QA Beans','QA Veg Co',2),L('QA Carrots','QA Veg Co',1),L('QA Milk','QA Dairy Co',6),L('QA Wine','QA Drinks Co',1)];
  // Dairy placed with what it has now; Drinks placed before more was added.
  window.__placed=[{supplier:'QA Dairy Co',placed_at:'2026-12-20T09:15:00Z',placed_by:'QA Manager',lines:[{name:'QA Milk',order_qty:6}]},
                   {supplier:'QA Drinks Co',placed_at:'2026-12-20T09:20:00Z',placed_by:'QA Manager',lines:[]}];
  window.__marks=[];
  managerApi=async(action,args={})=>{
   if(action==='manager_stock_list')return{location:'Hawthorne',department:'Kitchen',can_choose_department:false,items:[],suppliers:[],
     last_count:{id:'c1',counted_at:'2026-12-20T08:00:00Z',counted_by:'QA Manager',open:true,closed_at:null,lines:window.__lines,placed:window.__placed}};
   if(action==='manager_stock_order_mark'){window.__marks.push(args);
     if(args.placed){const ls=window.__lines.filter(l=>l.supplier===args.supplier).map(l=>({name:l.name,order_qty:l.order_qty}));window.__placed=window.__placed.filter(p=>p.supplier!==args.supplier).concat({supplier:args.supplier,placed_at:'2026-12-20T11:00:00Z',placed_by:'QA Manager',lines:ls});}
     else window.__placed=window.__placed.filter(p=>p.supplier!==args.supplier);
     return{placed:args.placed};}
   return{};};
  currentManagerRole='kitchen_manager';currentSessionToken='qa';sessionStorage.setItem('marinara_staff_identity',JSON.stringify({name:'QA Manager',role:'kitchen_manager'}));
  document.querySelector('#loginScreen').classList.add('hidden');showOnlyManagerScreen('managerScreen');setManagerHeader('Hawthorne');
 });
 await page.evaluate(()=>openStockScreen());
 await page.locator('#stockTabs [data-stock-tab="order"]').click();
 const card=n=>page.locator('#stockOrderList .stock-supplier').filter({hasText:n});
 await card('QA Veg Co').waitFor();
 assert.match(await page.locator('.stock-placed-count').innerText(),/1 of 3 orders placed/);
 assert.equal((await card('QA Dairy Co').locator('[data-stock-placed]').innerText()).trim(),'✓ Placed');
 assert.match(await card('QA Dairy Co').innerText(),/Placed .* by QA Manager/);
 assert.equal((await card('QA Drinks Co').locator('[data-stock-placed]').innerText()).trim(),'Placed again');
 assert.match(await card('QA Drinks Co').innerText(),/list changed after: check what's new/);
 assert.equal((await card('QA Veg Co').locator('[data-stock-placed]').innerText()).trim(),'Mark placed');
 await page.screenshot({path:`tmp/qa/${size}-order-placed.png`,fullPage:true});
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>document.documentElement.clientWidth),false,'no sideways scroll');
 await card('QA Veg Co').locator('[data-stock-placed]').click();
 await page.locator('.stock-placed-count').filter({hasText:'2 of 3 orders placed'}).waitFor();
 assert.deepEqual(await page.evaluate(()=>window.__marks.at(-1)),{department:'Kitchen',supplier:'QA Veg Co',placed:true});
 await card('QA Drinks Co').locator('[data-stock-placed]').click();
 await page.locator('.stock-placed-count.all').filter({hasText:'3 of 3 orders placed'}).waitFor();
 // Unmark.
 await card('QA Dairy Co').locator('[data-stock-placed]').click();
 await page.locator('.stock-placed-count').filter({hasText:'2 of 3 orders placed'}).waitFor();
 assert.deepEqual(await page.evaluate(()=>window.__marks.at(-1)),{department:'Kitchen',supplier:'QA Dairy Co',placed:false});
 assert.equal((await card('QA Dairy Co').locator('[data-stock-placed]').innerText()).trim(),'Mark placed');
 assert.deepEqual(errors,[]);
 await context.close();
}
console.log(`PASS (${ENGINE}): orders marked placed and unmarked; placed count; a list changed after placing is flagged; no overflow.`);
}finally{await browser.close();server.close();}
