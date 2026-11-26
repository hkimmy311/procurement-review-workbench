import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {waitForOrderSearch,orderSearchState} from '../automation/saihe/order-search.mjs';
const require=createRequire(join(process.env.USERPROFILE,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright-core/package.json'));
const {chromium}=require('playwright-core');
test('订单搜索等待初始零结果刷新及AJAX结束，真实空结果有限等待',async()=>{
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage();await page.setContent('<p>总记录(0)</p>');
  await page.evaluate(()=>{document.body.remove();});
  assert.deepEqual(await page.evaluate(orderSearchState),{count:null,busy:true});
  await page.evaluate(()=>{setTimeout(()=>{const body=document.createElement('body');body.innerHTML='<p>总记录(295)</p>';document.documentElement.append(body);},80);});
  assert.equal(await waitForOrderSearch(page,{stabilityMs:20,pollMs:20,timeoutMs:2000}),295);
  await page.setContent('<p>总记录(0)</p>');
  await page.evaluate(()=>{window.jQuery={active:1};setTimeout(()=>{document.querySelector('p').textContent='总记录(295)';},60);setTimeout(()=>{window.jQuery.active=0;},130);});
  assert.equal(await waitForOrderSearch(page,{zeroGraceMs:300,stabilityMs:30,pollMs:20,timeoutMs:2000}),295);
  await page.setContent('<p>总记录(0)</p>');const started=Date.now();
  assert.equal(await waitForOrderSearch(page,{zeroGraceMs:150,stabilityMs:20,pollMs:20,timeoutMs:2000}),0);assert.ok(Date.now()-started>=150);
  await page.evaluate(()=>{window.jQuery={active:1};});
  await assert.rejects(waitForOrderSearch(page,{timeoutMs:100,pollMs:20}),/仍在加载/);
 }finally{await browser.close();}
});
