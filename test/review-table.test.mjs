import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {join} from 'node:path';
const require=createRequire(join(process.env.USERPROFILE,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright-core/package.json'));
const {chromium}=require('playwright-core');

test('审核表并列显示原名称与提取资料、价格备注，移除产品栏批次和数量件包后缀',async()=>{
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage({viewport:{width:1920,height:1000}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
  const batch={id:3,day:'2026-11-16',created:'2026-11-16T04:01:27Z'};
  const first={id:1,batchId:3,version:1,name:'FDH300TR DO-35/ON (100pcs)',sku:'1857829',customSku:'S3-LLA568175',image:'',model:'FDH300TR',brand:'ON',packaging:'DO-35',unit:100,demand:5,decision:'pending',suggestion:'keep',reason:'元器件',issues:[],price:0,comment:'人工备注 <script>unsafe</script>',otherPrices:[1.25,2.5],reviewer:'',ai:{category:'component',confidence:0.99,needsReview:false}};
  const second={...first,id:2,name:'ABC (1pcs)',sku:'100002',customSku:'CUSTOM2',model:'ABC',brand:'',packaging:'',unit:1,demand:1,price:null,comment:'',otherPrices:[]};
  const state={today:batch.day,batches:[batch],plans:[],routingQueue:null,status:{saihe:'本机程序采集',znl:'按审核结果执行',ai:'Gemini',schedule:'每天09:00、12:00'},workflow:{active:false,runs:[{id:'test',batchId:3,state:'awaiting_review',collection:{displayedSkuCount:2,skuCount:2}}],enabled:true,priceSync:{enabled:false,active:false,queued:false,pendingRows:0,pendingBoms:0,intervalMinutes:30,jobs:[]}},gemini:{active:null,jobs:[],configured:true,enabled:true}};
  await page.route('http://procurement.test/**',async route=>{
   const path=new URL(route.request().url()).pathname;
   const files={'/':'web/index.html','/app.js':'web/app.js','/style.css':'web/style.css','/domain.mjs':'app/core/domain.mjs','/review-state.mjs':'app/core/review-state.mjs','/reconciliation-state.mjs':'app/core/reconciliation-state.mjs'};
   if(files[path])return route.fulfill({contentType:path==='/'?'text/html':path.endsWith('.css')?'text/css':'text/javascript',body:readFileSync(files[path],'utf8')});
   const data=path==='/api/state'?state:path==='/api/items'?[first,second]:path==='/api/workflow'?state.workflow:null;
   if(data===null)throw new Error('未预期的请求：'+path);
   return route.fulfill({contentType:'application/json',body:JSON.stringify(data)});
  });
  await page.goto('http://procurement.test/');await page.locator('#rows tr').filter({hasText:'1857829'}).waitFor();
  assert.equal(await page.locator('#collectionProgress').count(),1);assert.match(await page.locator('#collectionProgress').textContent(),/需要拉取 2.*已拉取 2.*数量核对一致/);
  const table=page.locator('#review table');
  assert.deepEqual(await table.locator('thead th').allTextContents(),['图片','产品 / SKU','分类建议','型号','品牌','封装','需求','客户接受价','客户备注','审核状态','操作']);
  const cells=page.locator('#rows tr').filter({hasText:'1857829'}).locator('td');
  assert.equal(await cells.count(),11);
  assert.equal(await cells.nth(1).locator('b').textContent(),first.name);
  const productText=await cells.nth(1).innerText();assert.match(productText,/1857829.*S3-LLA568175/);assert.doesNotMatch(productText,/拉取|2026\/|#3/);
  assert.equal(await cells.nth(3).textContent(),'FDH300TR');assert.equal(await cells.nth(4).textContent(),'ON');assert.equal(await cells.nth(5).textContent(),'DO-35');
  assert.equal(await cells.nth(6).innerText(),'500\n5 × 100 / 个');assert.equal(await cells.nth(7).textContent(),'0');
  assert.equal(await cells.nth(8).textContent(),'人工备注 <script>unsafe</script>；其他客户接受价：1.25；2.5');assert.equal(await cells.nth(8).locator('script').count(),0);
  const blank=page.locator('#rows tr').filter({hasText:'100002'}).locator('td');assert.equal(await blank.nth(7).textContent(),'—');assert.equal(await blank.nth(8).textContent(),'—');
  await cells.nth(10).getByRole('button',{name:'编辑资料'}).click();await page.locator('#editor').waitFor({state:'visible'});assert.equal(await page.locator('#edit-model').inputValue(),'FDH300TR');await page.locator('#closeEdit').click();
  await page.locator('#search').fill('不存在的SKU');assert.equal(await page.locator('#rows td').getAttribute('colspan'),'11');
  assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});
