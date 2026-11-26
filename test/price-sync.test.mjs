import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../app/core/store.mjs';
import {PriceSync,priceOrderWindows} from '../app/core/price-sync.mjs';
import {priceComment,parseTSV} from '../app/core/domain.mjs';

test('未启用补价时按钮请求不能绕过客户端验证开关',()=>{
 const s=new Store(':memory:');try{const service=new PriceSync(s,{configReader:()=>({priceSync:{enabled:false}})});assert.throws(()=>service.request(),/尚未启用/);assert.equal(service.status().queued,false);}finally{s.close();}
});

test('补价保留原BOM订单日期覆盖，每次导出不超过30天',()=>{
 assert.deepEqual(priceOrderWindows([{day:'2026-11-15'}],new Date('2026-11-15T16:10:00Z')),[{start:'2026-10-17',end:'2026-11-15'},{start:'2026-11-16',end:'2026-11-16'}]);
});

test('空价允许导入，最低价与其他价格备注保持人工备注',()=>{
 const s=new Store(':memory:');try{
  const b=s.import([{'系统SKU':'123','产品名称':'ABC (1pcs)','客户单需求':2},{'系统SKU':'124','产品名称':'DEF (1pcs)','客户单需求':1}],'甲');
  s.replaceOrders([{'发货产品SKU':'123','订单备注':''},{'发货产品SKU':'123','订单备注':'999-1；123-8；123-5；'}],b.id,'甲');
  for(const r of s.items(b.id))s.review(r.id,r.version,{decision:'keep',comment:'人工备注'},'甲');
  const p=s.prepare('甲');const a=p.data.rows.find(r=>r.sku==='123'),blank=p.data.rows.find(r=>r.sku==='124');
  assert.equal(a.price,5);assert.equal(a.comment,'人工备注；其他客户接受价：8');assert.equal(blank.price,null);assert.equal(parseTSV(p.data.text).rows.find(r=>r['客户料号']==='124')['客户接受价'],'');
 }finally{s.close();}
});

test('半小时补价只更新空价行的价格备注，不改变数量、型号和单号',async()=>{
 const s=new Store(':memory:');let calls=0;const t=new Date();
 try{
  const b=s.import([{'系统SKU':'123','产品名称':'ABC (1pcs)','客户单需求':2}],'甲');const r=s.items(b.id)[0];s.review(r.id,r.version,{decision:'keep',comment:'原备注'},'甲');const p=s.prepare('甲');s.finish(p.id,'confirmed','RQ-fill','甲');
  const service=new PriceSync(s,{configReader:()=>({priceSync:{enabled:true,intervalMinutes:30}}),notify:async()=>({state:'sent'}),runStage:async(action,payload)=>{
   calls++;if(action==='orders')return {rows:[{'发货产品SKU':'123','订单备注':'123-9；123-7；'}]};
   assert.equal(action,'znl_price');const c=payload.changes[0];return {receipt:'RQ-fill',verified:true,protectedUnchanged:true,updates:[{sku:c.sku,price:c.price,previousComment:'原备注',comment:priceComment({...c,comment:'原备注'})}]};
  }});
  await service.tick(t);assert.equal(calls,0);service.request();await service.tick(t);assert.equal(calls,2);const actual=s.plans()[0];assert.equal(actual.receipt,'RQ-fill');assert.equal(actual.data.rows[0].quantity,2);assert.equal(actual.data.rows[0].model,'ABC');assert.equal(actual.data.rows[0].price,7);assert.equal(actual.data.rows[0].comment,'原备注；其他客户接受价：9');assert.equal(service.pending().length,0);
  await service.tick(new Date(t.getTime()+29*60000));await service.tick(new Date(t.getTime()+31*60000));assert.equal(calls,2);
 }finally{s.close();}
});

test('没有价的补价检查不写ERP，保存核对不明时禁止定时重复保存',async()=>{
 const s=new Store(':memory:');let writes=0;let hasPrice=false;const t=new Date();
 try{
  const b=s.import([{'系统SKU':'123','产品名称':'ABC (1pcs)','客户单需求':1}],'甲');const r=s.items(b.id)[0];s.review(r.id,r.version,{decision:'keep'},'甲');const p=s.prepare('甲');s.finish(p.id,'confirmed','RQ-fill','甲');
  const service=new PriceSync(s,{configReader:()=>({priceSync:{enabled:true,intervalMinutes:30}}),notify:async()=>({state:'sent'}),runStage:async action=>{if(action==='orders')return {rows:hasPrice?[{'发货产品SKU':'123','订单备注':'123-3；'}]:[]};writes++;return {receipt:'RQ-fill',verified:true,protectedUnchanged:false,updates:[]};}});
  service.request();await service.tick(t);assert.equal(writes,0);hasPrice=true;await service.tick(new Date(t.getTime()+31*60000));assert.equal(writes,1);assert.equal(service.jobs()[0].state,'check_receipt');assert.equal(s.plans()[0].data.rows[0].price,null);
  await service.tick(new Date(t.getTime()+62*60000));assert.equal(writes,1);
 }finally{s.close();}
});
