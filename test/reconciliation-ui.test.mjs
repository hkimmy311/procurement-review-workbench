import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {join} from 'node:path';
const require=createRequire(join(process.env.USERPROFILE,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright-core/package.json'));
const {chromium}=require('playwright-core');

test('数据核对独立选择历史批次，筛选与备注跟随批次，查单使用该批日期',async()=>{
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage(),errors=[],comparisons=[];page.on('pageerror',e=>errors.push(e.message));
  const batches=[{id:2,day:'2026-11-16',created:'2026-11-16T04:01:27Z'},{id:1,day:'2026-11-15',created:'2026-11-15T01:00:00Z'}];
  const state={today:'2026-11-16',batches,plans:[],routingQueue:null,status:{saihe:'本机程序采集',znl:'按审核结果执行',ai:'Gemini',schedule:'每天09:00、12:00'},workflow:{active:false,runs:[],enabled:true,priceSync:{enabled:false,active:false,queued:false,pendingRows:0,pendingBoms:0,intervalMinutes:30,jobs:[]}},gemini:{active:null,jobs:[],configured:true,enabled:true}};
  const reports=Object.fromEntries(batches.map(b=>[b.id,{batchId:b.id,day:b.day,capturedAt:b.created,skuCount:1,customerDemand:2,pending:0,keep:1,transfer:0,blankNames:0,transferred:0,priceIssues:1,missingUnits:0,importedLines:1,importedPieces:2,rows:[{sku:'10000'+b.id,name:'产品'+b.id,customSku:'CUSTOM'+b.id,demand:2,unit:1,imported:2,remaining:0,importStatus:'imported',reasonCodes:['awaiting_price'],issue:'已录入，等待补客户接受价'}],plans:[{id:'plan'+b.id,name:b.day.slice(5),receipt:'RQ'+b.id,count:1}]}]));
  await page.route('http://procurement.test/**',async route=>{
   const url=new URL(route.request().url()),path=url.pathname;
   const staticFiles={'/':'web/index.html','/app.js':'web/app.js','/style.css':'web/style.css','/domain.mjs':'app/core/domain.mjs','/review-state.mjs':'app/core/review-state.mjs','/reconciliation-state.mjs':'app/core/reconciliation-state.mjs'};
   if(staticFiles[path])return route.fulfill({contentType:path==='/'?'text/html':path.endsWith('.css')?'text/css':'text/javascript',body:readFileSync(staticFiles[path],'utf8')});
   let data;
   if(path==='/api/state')data=state;
   else if(path==='/api/items')data=[];
   else if(path==='/api/workflow')data=state.workflow;
   else if(path==='/api/reconcile')data=reports[url.searchParams.get('batch')];
   else if(path==='/api/reconcile/detail'){
    const id=Number(url.searchParams.get('batch'));data={...reports[id].rows[0],batchId:id,model:'ABC',reviewer:'甲',price:null,comment:'批次'+id+'备注',plans:[],priceDetails:{orders:[],codes:[]}};
   }else if(path==='/api/reconcile/znl'){comparisons.push(route.request().postDataJSON());data={passed:true,actual:1};}
   else throw new Error('未预期的请求：'+path);
   return route.fulfill({contentType:'application/json',body:JSON.stringify(data)});
  });
  await page.goto('http://procurement.test/');await page.locator('#batch option[value="2"]').waitFor({state:'attached'});
  await page.locator('[data-view=reconcile]').click();
  assert.equal(await page.getByRole('combobox',{name:'核对批次'}).count(),1,'数据核对应有自己的批次选择');
  const picker=page.getByRole('combobox',{name:'核对批次'});
  assert.match(await picker.locator('option[value="1"]').textContent(),/2026\/11\/15.*09:00:00.*#1/);
  await picker.selectOption('1');await page.locator('#reconciliationRows').filter({hasText:'100001'}).waitFor();
  assert.equal(await page.locator('#batch').inputValue(),'2','核对批次不会切换采购审核批次');
  await page.locator('#reconciliationImport').selectOption('imported');await page.locator('#reconciliationReason').selectOption('awaiting_price');
  await page.locator('[data-reconcile-sku="100001"]').click();await page.locator('#reconciliationDetailBody').filter({hasText:'批次1备注'}).waitFor();await page.locator('#reconciliationDetailClose').click();
  await page.locator('#refresh').click();await page.locator('#reconciliationRows').filter({hasText:'100001'}).waitFor();assert.equal(await picker.inputValue(),'1');
  await page.locator('#actor').fill('核对测试');await page.locator('#actualZnlData').fill('测试用核对内容');await page.locator('#compareZnl').click();await page.locator('#comparisonResult').filter({hasText:'逐行核对通过'}).waitFor();
  assert.deepEqual(comparisons.map(({planId,day})=>({planId,day})),[{planId:'plan1',day:'2026-11-15'}]);
  await picker.selectOption('2');await page.locator('#reconciliationRows').filter({hasText:'100002'}).waitFor();assert.equal(await page.locator('#reconciliationReason').inputValue(),'awaiting_price');
  assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});
