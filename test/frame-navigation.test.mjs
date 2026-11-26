import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

// Load the actual navigation helpers without starting the browser worker's
// top-level ERP workflow. Detachment is injected at the Playwright boundary.
const worker=readFileSync(new URL('../automation/saihe/browser-worker.mjs',import.meta.url),'utf8');
const source=worker.slice(worker.indexOf('async function findFrame('),worker.indexOf('async function selectCombo('));
const {findFrame,clickLabel,closeAlerts}=new Function('closeSaiheAlerts',source+';return {findFrame,clickLabel,closeAlerts};')(()=>{});
const staleError=()=>new Error('locator.count: Frame was detached');
const pageWith=frames=>({frames:()=>frames,waitForTimeout:async()=>{}});

test('查找赛盒页面跳过已经脱离的旧frame，继续定位新frame',async()=>{
 const stale={},live={};
 const result=await findFrame(pageWith([stale,live]),async frame=>{if(frame===stale)throw staleError();return true;},100);
 assert.equal(result,live);
});

test('点击菜单标签时旧frame失效，重新定位后只点击有效目标一次',async()=>{
 let clicked=0;
 const stale={getByText:()=>({count:async()=>{throw staleError();}})};
 const live={getByText:()=>({count:async()=>1,first:()=>({isVisible:async()=>true,click:async()=>{clicked++;}})})};
 await clickLabel(pageWith([stale,live]),'客户订单');assert.equal(clicked,1);
});

test('关闭提醒跳过失效页面，其他错误仍向外抛出',async()=>{
 let visited=0;
 await closeAlerts(pageWith([{evaluate:async()=>{throw new Error('frame.evaluate: Frame was detached');}},{evaluate:async()=>{visited++;}}]));
 assert.equal(visited,1);
 await assert.rejects(findFrame(pageWith([{}]),async()=>{throw new Error('业务选择器写错');},100),/业务选择器写错/);
});
