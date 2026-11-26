import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {reportTaskState,selectNewReportTask,waitForOrderReport} from '../automation/saihe/report-tasks.mjs';

test('报告识别绑定新编号，拒绝旧报告及多条候选，不依赖首行和五秒时钟差',()=>{
 const old={id:'5052',title:'当前条件导出订单2026年11月15日',created:'2026/11/15 09:00:00',state:'completed'};
 const fresh={id:'5053',title:'当前条件导出订单2026年11月16日',created:'2026/11/16 08:59:50',state:'pending'};
 const requested=Date.parse('2026-11-16T09:00:00+08:00');
 assert.equal(selectNewReportTask([old],['5052'],requested),null);
 assert.equal(selectNewReportTask([old,fresh],['5052'],requested).id,'5053');
 assert.throws(()=>selectNewReportTask([fresh,{...fresh,id:'5054'}],['5052'],requested),/多条/);
 assert.equal(selectNewReportTask([old],[],requested),null);
 assert.equal(selectNewReportTask([fresh],[],requested).id,'5053');
});

test('报告页先显示旧任务时刷新等待新任务生成；超时不使用旧任务',async()=>{
 const require=createRequire(join(process.env.USERPROFILE,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright-core/package.json'));
 const {chromium}=require('playwright-core'),browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage();let refreshes=0;
  await page.setContent('<table><tbody><tr><td>5052</td><td>当前条件导出订单</td><td>2026/11/15 09:00:00</td><td>生成成功</td></tr></tbody></table>');
  const initial=await page.evaluate(reportTaskState);assert.equal(initial.tasks[0].id,'5052');
  await page.evaluate(()=>{
   setTimeout(()=>{document.querySelector('tbody').insertAdjacentHTML('beforeend','<tr><td>5053</td><td>当前条件导出订单</td><td>2026/11/16 09:00:00</td><td>生成中</td></tr>');},70);
   setTimeout(()=>{document.querySelector('tbody tr:last-child td:last-child').textContent='生成成功';},160);
  });
  const task=await waitForOrderReport(page,{knownIds:['5052'],requestedAt:Date.now(),refresh:async()=>{refreshes++;},timeoutMs:3000,pollMs:15,refreshMs:30});
  assert.equal(task.id,'5053');assert.equal(task.state,'completed');assert.ok(refreshes>0);
  await assert.rejects(waitForOrderReport(page,{knownIds:['5052','5053'],requestedAt:Date.now(),refresh:async()=>{},timeoutMs:100,pollMs:15,refreshMs:30}),/未使用旧报告/);
 }finally{await browser.close();}
});
