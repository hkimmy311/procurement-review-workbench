import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../app/core/store.mjs';
import {isCoolingFan,applyProcurementRule} from '../app/core/domain.mjs';
import {GeminiService} from '../app/ai/gemini.mjs';

test('点选覆盖建议，未知留待人工，回执按实际结果登记',async()=>{
 const db=new Store(':memory:');
 try{
  const names=['散热风扇 (1pcs)','ABC SOP8 (2pcs)','未识别配件 (1pcs)','未知 (1pcs)',''];
  const input=names.map((name,i)=>({'系统SKU':String(i+10),'产品名称':name,'客户单需求':'2'}));
  const {id:batch}=db.import(input,'测试');
  const gemini=new GeminiService(db,{
   configReader:()=>({enabled:true,key:'test',model:'gemini-test',confidenceThreshold:0.85,batchSize:20,feedbackLimit:0,minIntervalMs:0}),
   promptReader:()=>'分类',
   fetchFn:async()=>{
    const results=db.items(batch).filter(r=>r.name).map((r,i)=>({id:r.id,category:i===1?'component':'uncertain',suggestion:i===1?'keep':'unknown',confidence:0.96,needsReview:i!==1,reason:'测试判断'}));
    return Response.json({candidates:[{finishReason:'STOP',content:{parts:[{text:JSON.stringify({results})}]}}]});
   }
  });
  gemini.start(batch,'测试');
  await gemini.running;
  assert.equal(gemini.jobs()[0].state,'completed');
  const first=db.items(batch);
  assert.equal(first[0].suggestion,'keep');
  assert.equal(first[0].ai.suggestion,'unknown');
  const versions=()=>db.items(batch).map(({id,version})=>({id,version}));
  const stale=versions();
  db.selectRouting(batch,first[1].id,first[1].version,'transfer','甲');
  db.selectRouting(batch,first[2].id,first[2].version,'keep','甲');
  assert.throws(()=>db.confirmRouting(batch,stale,'乙'));
  assert.equal(db.queue(),null);
  assert.deepEqual(db.confirmRouting(batch,versions(),'甲'),{keep:2,transfer:1,pending:1});
  let queue=db.queue();
  assert.equal(queue.ready,2);
  assert.deepEqual(queue.transfer.map(r=>r.sku),['11']);
  db.importOrders([{'发货产品SKU':'12','订单备注':'12-2.5；订单'}],'甲');
  assert.equal(db.queue().ready,2);
  const receipt={...queue.transfer[0],buyer:'郑景月3'};
  db.recordTransfer(batch,[receipt],'甲');
  db.recordTransfer(batch,[receipt],'甲');
  assert.deepEqual(db.queue().transfer.map(r=>r.sku),[]);
  assert.equal(db.prepare('甲').data.rows[0].quantity,2);
 }finally{db.close();}
});

test('风扇本体和风扇罩分开处理',()=>{
 assert.equal(isCoolingFan('ASB0412HA 散热风扇 4010'),true);
 assert.equal(isCoolingFan('散热风扇防尘网'),false);
 assert.equal(isCoolingFan('Cooling fan guard'),false);
 for(const name of ['FSY12S12M 风扇 大4针 (1pcs)','ABC cooling fan (1pcs)','ABC 散热扇 (1pcs)'])assert.equal(applyProcurementRule({name,suggestion:'transfer'}).suggestion,'keep');
 assert.equal(applyProcurementRule({name:'散热风扇防尘网',suggestion:'unknown'}).suggestion,'unknown');
 assert.equal(applyProcurementRule({name:'风扇',decision:'transfer',transferState:'executed'}).decision,'transfer');
});

test('Gemini临时服务错误有限重试，额度错误立即停止',async()=>{
 for(const scenario of [{status:503,failures:1,calls:2,state:'completed'},{status:503,failures:9,calls:3,state:'failed'},{status:429,failures:1,calls:1,state:'failed'}]){
  const store=new Store(':memory:');let calls=0;const pauses=[];
  try{
   const batch=store.import([{'系统SKU':'123','产品名称':'ABC SOP8 (1pcs)','客户单需求':1}],'测试');
   const service=new GeminiService(store,{configReader:()=>({enabled:true,key:'test',model:'gemini-test',confidenceThreshold:.85,batchSize:20,feedbackLimit:0,minIntervalMs:0}),promptReader:()=>'分类',sleep:async ms=>{pauses.push(ms);},fetchFn:async()=>{
    calls++;if(calls<=scenario.failures)return new Response('',{status:scenario.status});
    return Response.json({candidates:[{finishReason:'STOP',content:{parts:[{text:JSON.stringify({results:[{id:store.items(batch.id)[0].id,category:'component',suggestion:'keep',confidence:.95,needsReview:false,reason:'元件'}]})}]}}]});
   }});
   service.start(batch.id,'测试');await service.running;
   assert.equal(calls,scenario.calls);assert.equal(service.jobs()[0].state,scenario.state);assert.equal(pauses.length,scenario.calls-1);
  }finally{store.close();}
 }
});
