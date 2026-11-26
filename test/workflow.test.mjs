import test from 'node:test';
import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {Workflow,beijingSlot} from '../app/core/workflow.mjs';
import {Store} from '../app/core/store.mjs';
import {robotMessage,notifyRobot} from '../app/notifications/dingtalk.mjs';

test('已完成时段可显式重新采集，保留历史单据；定时和重复请求不重跑',async()=>{
 const store=new Store(':memory:');
 const service=new Workflow(store,{active:false},{configReader:()=>({schedule:{enabled:false}})});
 try{
  const run=service.start('同事');Object.assign(run,{state:'completed',batchId:3,planId:'old-plan',receipt:'RQ-old',reviewedAt:'old-time',imported:47});service.save(run);
  assert.equal(service.start('定时程序',new Date(),{retry:false}).state,'completed');
  const refreshed=service.start('同事',new Date(),{refresh:true});
  assert.equal(refreshed.state,'queued_collect');assert.equal(refreshed.planId,undefined);assert.equal(refreshed.reviewedAt,undefined);
  assert.equal(refreshed.previousCaptures[0].receipt,'RQ-old');assert.equal(refreshed.previousCaptures[0].batchId,3);
  assert.equal(service.start('重复点击').state,'queued_collect');
  assert.throws(()=>service.start('再次刷新',new Date(),{refresh:true}),/不能|正在/);
  assert.equal(service.runs()[0].previousCaptures.length,1);
  const locked=service.runs()[0];locked.state='check_receipt';service.save(locked);
  assert.throws(()=>service.start('同事',new Date(),{refresh:true}),/不能|查单/);
 }finally{store.close();}
});

test('跨日继续原批次只补剩余数量，不重导已有单或重新修改采购员',async()=>{
 const store=new Store(':memory:'),actions=[];
 const service=new Workflow(store,{active:false},{configReader:()=>({schedule:{enabled:false}}),notify:async()=>({state:'sent'}),runStage:async(action,{plan})=>{
  actions.push(action);return {receipt:'RQ-supplement',count:plan.data.rows.length,verified:true,actualText:plan.data.text};
 }});
 try{
  const day='2020-01-02',batch=store.import([{'系统SKU':'123','产品名称':'ABC (1pcs)','客户单需求':2},{'系统SKU':'124','产品名称':'DEF (1pcs)','客户单需求':3}],'甲',day);
  const rows=store.items(batch.id);store.review(rows[0].id,rows[0].version,{decision:'keep',price:'1'},'甲');
  const first=store.prepare('甲',day);store.finish(first.id,'confirmed','RQ-original','甲');
  const second=store.items(batch.id)[1];store.review(second.id,second.version,{decision:'keep'},'甲');
  store.confirmRouting(batch.id,store.items(batch.id).map(({id,version})=>({id,version})),'甲',{sourceDay:day,confirmedOnly:true});
  const run=service.start('甲',new Date(day+'T04:00:00Z'));Object.assign(run,{state:'completed',batchId:batch.id,reviewedAt:new Date().toISOString(),planId:first.id,receipt:'RQ-original'});service.save(run);
  service.continue(run.id,'甲',store.items(batch.id).map(({id,version})=>({id,version})));await service.tick();
  const result=store.plans(day).find(p=>p.receipt==='RQ-supplement');assert.equal(result.data.rows.length,1);assert.equal(result.data.rows[0].sku,'124');assert.equal(result.data.rows[0].quantity,3);assert.equal(result.data.rows[0].price,null);assert.deepEqual(actions,['znl']);assert.equal(store.plans(day).find(p=>p.id===first.id).receipt,'RQ-original');
  service.continue(run.id,'甲',[]);await service.tick();assert.deepEqual(actions,['znl']);
 }finally{store.close();}
});

test('订单阶段失败后从原批次续跑，不重复采集；同一时段同一异常合并',async()=>{
 const store=new Store(':memory:');const actions=[],messages=[];
 const service=new Workflow(store,{active:false,jobs:()=>[],start:()=>{}},{configReader:()=>({schedule:{enabled:false}}),notify:async title=>{messages.push(title);return {state:'sent'};},runStage:async action=>{actions.push(action);return {rows:[]};}});
 try{
  const b=store.import([{'系统SKU':'123','产品名称':'ABC (1pcs)','客户单需求':1}],'测试');
  const run=service.start('测试');Object.assign(run,{state:'failed',failedStage:'orders',batchId:b.id,error:'订单查询暂无结果'});service.save(run);
  await service.announce(run,'采购流程需要处理',[]);run.batchId=999;await service.announce(run,'采购流程需要处理',[]);assert.equal(messages.length,1);
  run.batchId=b.id;service.save(run);service.start('重试');await service.tick();
  assert.deepEqual(actions,['orders']);assert.equal(service.runs()[0].state,'awaiting_review');assert.equal(store.batches().length,1);
 }finally{store.close();}
});

test('手动测试期间暂缓自动创建批次，仍可手动启动',async()=>{
 const store=new Store(':memory:');let calls=0;const service=new Workflow(store,{active:false},{configReader:()=>({schedule:{enabled:true,notBeforeDay:'9999-12-31'}}),runStage:async()=>{calls++;throw new Error('测试停止');}});
 try{await service.tick();assert.equal(service.runs().length,0);service.start('人工测试');await service.tick();assert.equal(calls,1);}finally{store.close();}
});

test('同日全部产品已审核时自动补新增数量，无需再次发待审核通知',async()=>{
 const store=new Store(':memory:');const notifications=[];
 const service=new Workflow(store,{active:false,jobs:()=>[]},{configReader:()=>({schedule:{enabled:false}}),notify:async title=>{notifications.push(title);return {state:'sent'};},runStage:async(action,{plan})=>{
  if(action==='collect')return {rows:[{'系统SKU':'123','产品名称':'ABC (1pcs)','客户单需求':15}]};
  if(action==='orders')return {rows:[{'发货产品SKU':'123','订单备注':'123-2；'}]};
  if(action==='znl')return {receipt:'RQ-noon',count:plan.data.rows.length,verified:true,actualText:plan.data.text};return {};
 }});
 try{
  const b=store.import([{'系统SKU':'123','产品名称':'ABC (1pcs)','客户单需求':10}],'上午');const row=store.items(b.id)[0];store.review(row.id,row.version,{decision:'keep',price:'2'},'人工');const old=store.prepare('上午');store.finish(old.id,'confirmed','RQ-morning','人工');
  service.start('中午');await service.tick();assert.equal(service.runs()[0].state,'manual_import');const draft=store.plans().find(p=>p.state==='prepared');assert.equal(draft.data.rows[0].quantity,5);service.finishPlan(draft.id,'confirmed','','同事',true);assert.equal(store.queue().ready,0);assert.ok(!notifications.includes('请审核采购需求'));
 }finally{store.close();}
});

test('同批待审核、采购员结果、异常、待查单与完成通知分别只发一次',async()=>{
 const store=new Store(':memory:');let sends=0;
 const service=new Workflow(store,{active:false},{configReader:()=>({}),notify:async()=>{sends++;return {state:'sent',sentAt:new Date().toISOString()};}});
 try{
  const run=service.start('测试');run.batchId=1;
  for(const [state,title] of [['awaiting_review','请审核采购需求'],['executing','采购员修改已核实'],['failed','采购流程需要处理'],['check_receipt','采购流程需要处理'],['completed','采购批次已执行']]){
   run.state=state;await service.announce(run,title,['详情一']);await service.announce(run,title,['详情二']);
  }
  assert.equal(sends,5);
 }finally{store.close();}
});

test('失败的AI阶段可续跑，不重复采集和导出',async()=>{
 const store=new Store(':memory:');const service=new Workflow(store,{active:false,jobs:()=>[]},{configReader:()=>({schedule:{enabled:false}}),runStage:async()=>{throw new Error('不应重新采集');}});
 try{
  const batch=store.import([{'系统SKU':'123','产品名称':'ABC (1pcs)','客户单需求':1}],'测试');
  const run=service.start('测试');Object.assign(run,{state:'failed',batchId:batch.id,failedStage:'classifying',error:'服务繁忙'});service.save(run);
  service.resumeAnalysis(batch.id,'测试');assert.equal(service.runs()[0].state,'classifying');await service.tick();assert.equal(service.runs()[0].state,'awaiting_review');
 }finally{store.close();}
});

test('定时检查不会反复重跑失败批次',async()=>{
 const store=new Store(':memory:');let calls=0;const service=new Workflow(store,{active:false},{configReader:()=>({schedule:{enabled:true}}),runStage:async()=>{calls++;throw new Error('外部不可用');}});
 try{
  const run=service.start('测试');run.state='failed';run.error='外部不可用';service.save(run);
  await service.tick();await service.tick();assert.equal(calls,0);assert.equal(service.runs()[0].state,'failed');
 }finally{store.close();}
});

test('仅执行已审核需求时，新的AI建议保持待审核',async()=>{
 const store=new Store(':memory:');const actions=[];
 const service=new Workflow(store,{active:false,jobs:()=>[]},{configReader:()=>({schedule:{enabled:false}}),runStage:async(action,{plan})=>{actions.push(action);return action==='znl'?{receipt:'RQ-confirmed-only',count:plan.data.rows.length,verified:true,actualText:plan.data.text}:{};}});
 try{
  const batch=store.import([{'系统SKU':'123','产品名称':'ABC (1pcs)','客户单需求':2},{'系统SKU':'124','产品名称':'DEF (1pcs)','客户单需求':1}],'测试');
  const first=store.items(batch.id)[0];store.review(first.id,first.version,{decision:'keep',price:'2'},'人工');
  const second=store.items(batch.id)[1];store.review(second.id,second.version,{decision:'pending'},'人工');store.selectRouting(batch.id,second.id,second.version+1,'transfer','人工');
  const run=service.start('测试');Object.assign(run,{state:'awaiting_review',batchId:batch.id});service.save(run);
  service.continue(run.id,'程序验证',store.items(batch.id).map(({id,version})=>({id,version})),{confirmedOnly:true});await service.tick();
  assert.equal(store.items(batch.id)[1].decision,'pending');assert.equal(store.plans()[0].data.rows.length,1);assert.equal(store.plans()[0].data.rows[0].sku,'123');assert.deepEqual(actions,['transfer','znl']);
 }finally{store.close();}
});

test('北京时间每日两个时段，重复启动和确认只执行一次',async()=>{
 const store=new Store(':memory:');
 const calls=[];
 const service=new Workflow(store,{active:false,jobs:()=>[],start:()=>{}},{
  configReader:()=>({schedule:{enabled:false}}),
  runStage:async(action,payload)=>{
   calls.push(action);
   if(action==='collect')return {rows:[{'系统SKU':'123456','产品名称':'ABC SOP8 (2pcs)','客户单需求':'3'}]};
   if(action==='orders')return {rows:[{'发货产品SKU':'123456','订单备注':'123456-1.25；'}]};
   if(action==='znl')return {receipt:'RQ-test-1',count:payload.plan.data.rows.length,verified:true,actualText:payload.plan.data.text};
   return {ok:true};
  }
 });
 try{
  assert.equal(beijingSlot(new Date('2026-11-15T00:59:00Z')),null);
  assert.equal(beijingSlot(new Date('2026-11-15T01:00:00Z')),null);
  assert.equal(beijingSlot(new Date('2026-11-15T01:29:59Z')),null);
  assert.equal(beijingSlot(new Date('2026-11-15T01:30:00Z')).slot,'09:30');
  assert.equal(beijingSlot(new Date('2026-11-15T03:59:59Z')).slot,'09:30');
  assert.equal(beijingSlot(new Date('2026-11-15T04:00:00Z')).slot,'12:00');
  const run=service.start('同事');
  assert.equal(service.start('同事').id,run.id);
  await service.tick();
  const ready=service.runs()[0];
  assert.equal(ready.state,'awaiting_review');
  const item=store.items(ready.batchId)[0];
  store.selectRouting(ready.batchId,item.id,item.version,'keep','甲');
  const versions=store.items(ready.batchId).map(({id,version})=>({id,version}));
  assert.throws(()=>service.continue(run.id,'甲',[{id:item.id,version:item.version}]));
  service.continue(run.id,'甲',versions);
  await service.tick();
  assert.equal(service.runs()[0].state,'completed');
  assert.equal(store.plans()[0].data.rows[0].quantity,6);
  service.continue(run.id,'甲',[]);
  await service.tick();
  assert.deepEqual(calls,['collect','orders','transfer','znl']);
 }finally{store.close();}
});

test('保存中禁止撤销，查单登记后可以解除未决状态',()=>{
 const store=new Store(':memory:');
 const workflow=new Workflow(store,{active:false},{configReader:()=>({})});
 try{
  const batch=store.import([{'系统SKU':'123456','产品名称':'ABC (1pcs)','客户单需求':1}],'甲');
  const row=store.items(batch.id)[0];store.review(row.id,row.version,{decision:'keep',price:''},'甲');
  const plan=store.prepare('甲');
  const run=workflow.start('甲');run.batchId=batch.id;run.planId=plan.id;run.state='saving';workflow.save(run);assert.throws(()=>workflow.assertEditable(),/锁定/);
  assert.throws(()=>workflow.finishPlan(plan.id,'cancelled','','甲'),/保存|执行/);
  assert.equal(store.plans()[0].state,'prepared');
  run.state='check_receipt';workflow.save(run);assert.doesNotThrow(()=>workflow.assertEditable());
  workflow.finishPlan(plan.id,'confirmed','RQ-recovered','甲');
  assert.equal(workflow.runs()[0].state,'completed');
  assert.equal(workflow.runs()[0].receipt,'RQ-recovered');
 }finally{store.close();}
});

test('核实未保存并撤销后，回到审核状态重新执行',()=>{
 const store=new Store(':memory:');
 const workflow=new Workflow(store,{active:false},{configReader:()=>({})});
 try{
  const batch=store.import([{'系统SKU':'123456','产品名称':'ABC (1pcs)','客户单需求':1}],'甲');
  const row=store.items(batch.id)[0];store.review(row.id,row.version,{decision:'keep',price:''},'甲');
  const plan=store.prepare('甲');
  const run=workflow.start('甲');run.batchId=batch.id;run.planId=plan.id;run.state='check_receipt';workflow.save(run);
  workflow.finishPlan(plan.id,'cancelled','','甲');
  assert.equal(workflow.runs()[0].state,'awaiting_review');
  assert.equal(workflow.runs()[0].planId,undefined);
 }finally{store.close();}
});

test('钉钉加签、关键词、服务端拒绝处理',async()=>{
 const config={webhook:'https://oapi.dingtalk.com/robot/send?access_token=test',secret:'SEC-test',keyword:'采购审核'};
 const request=robotMessage('等待审核',['共3条'],config,1234);
 const signature=new URL(request.url).searchParams.get('sign');
 assert.equal(signature,createHmac('sha256','SEC-test').update('1234\nSEC-test').digest('base64'));
 assert.match(request.body.markdown.text,/采购审核/);
 assert.equal((await notifyRobot('a',[],{config:{}})).state,'unconfigured');
 assert.equal((await notifyRobot('a',[],{fetchFn:async()=>{throw new Error('没有显式配置不应联网');}})).state,'unconfigured');
 assert.equal((await notifyRobot('a',[],{config})).state,'test_skipped');
 await assert.rejects(notifyRobot('a',[],{config,fetchFn:async()=>Response.json({errcode:310000})}),/310000/);
});
