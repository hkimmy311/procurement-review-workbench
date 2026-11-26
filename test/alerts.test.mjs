import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {closeSaiheAlerts} from '../automation/saihe/alerts.mjs';
const require=createRequire(join(process.env.USERPROFILE,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright-core/package.json'));
const {chromium}=require('playwright-core');

test('关闭订单余量提醒的X，保留业务确认框和充值链接',async()=>{
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage();
  await page.setContent('<div id="quota"><a onclick="this.parentElement.remove()">X</a><p>余量订单不足，仅可使用22天！<a id="charge" onclick="window.charged=true">去充值</a></p></div><div id="confirm"><a>X</a>确定修改采购人员吗？</div><div class="window" id="notice"><div class="panel-title">渠道授权提醒</div><a class="panel-tool-close" onclick="this.parentElement.remove()">×</a></div>');
  await page.evaluate(closeSaiheAlerts);
  assert.equal(await page.locator('#quota').count(),0);
  assert.equal(await page.locator('#notice').count(),0);
  assert.equal(await page.locator('#confirm').count(),1);
  assert.equal(await page.evaluate(()=>window.charged),undefined);
 }finally{await browser.close();}
});
