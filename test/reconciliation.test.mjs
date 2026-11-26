import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../app/core/store.mjs';
import {compareZnl,batchReconciliation,reconciliationDetail} from '../app/core/reconciliation.mjs';
import {toTSV,inspectOrderPrices} from '../app/core/domain.mjs';
import {filterReconciliationRows} from '../app/core/reconciliation-state.mjs';

test('价格诊断保留备注异常提示，有本SKU有效价则取最低值',()=>{
 const check=notes=>inspectOrderPrices('123',notes.map(note=>({sku:'123',note})));
 const mismatch=check(['456-2.57；备注']);assert.deepEqual(mismatch.codes,['sku_mismatch']);assert.equal(mismatch.price,null);assert.equal(mismatch.orders[0].noteSku,'456');assert.equal(mismatch.orders[0].parsedPrice,2.57);
 assert.deepEqual(check(['123-待确认；']).codes,['missing_price']);
 assert.deepEqual(check(['456-待确认；']).codes,['sku_mismatch','missing_price']);
 assert.deepEqual(check([]).codes,['no_order']);
 assert.deepEqual(check(['123-1；','123-2；']).codes,['multiple_prices']);
 assert.equal(check(['123-0；','123-0；']).price,0);
 assert.equal(check(['123-2；','备注没有价格']).price,2);
 assert.equal(check(['456-8；123-2；123-3；','']).price,2);
 assert.deepEqual(check(['456-8；123-2；123-3；','']).otherPrices,[3]);
});

test('核对筛选分别列出未导入原因、部分和足量录入，详情保留原始备注',()=>{
 const store=new Store(':memory:');
 try{
  const input=['ABC','DEF','GHI','JKL','MNO','线材',''].map((name,i)=>({'系统SKU':String(100001+i),'产品名称':name?name+' (1pcs)':'','客户单需求':1}));
  const first=store.import(input.slice(0,1),'甲');
  store.replaceOrders([{'发货产品SKU':'100001','订单备注':'100001-2；'},
   {'发货产品SKU':'100002','订单备注':'999999-3；原始备注<script>不能执行</script>'},
   {'发货产品SKU':'100003','订单备注':'100003-待确认；'},
   {'发货产品SKU':'100005','订单备注':'100005-1；'},{'发货产品SKU':'100005','订单备注':'100005-2；'}],first.id,'甲');
  for(const r of store.items(first.id).filter(r=>r.name))store.review(r.id,r.version,{decision:r.sku==='100006'?'transfer':'keep'},'甲');
  const morning=store.prepare('甲');store.finish(morning.id,'confirmed','RQ-inspect-morning','甲');
  const batch=store.import(input.map(r=>({...r,'客户单需求':r['系统SKU']==='100001'?3:1})),'甲',undefined,{newCapture:true});
  for(const r of store.items(batch.id).filter(r=>r.name&&r.decision==='pending'))store.review(r.id,r.version,{decision:r.sku==='100006'?'transfer':'keep'},'甲');
  const report=batchReconciliation(store,batch.id);const bySku=sku=>report.rows.find(r=>r.sku===sku);
  assert.equal(bySku('100001').importStatus,'partial');assert.equal(bySku('100001').remaining,2);assert.deepEqual(bySku('100001').reasonCodes,['ready']);
  for(const [sku,reason] of [['100002','sku_mismatch'],['100003','missing_price'],['100004','no_order'],['100005','multiple_prices'],['100006','transfer_pending'],['100007','blank_name']])assert.ok(bySku(sku).reasonCodes.includes(reason));
  assert.equal(filterReconciliationRows(report.rows,{importStatus:'not_imported',reason:'sku_mismatch'}).length,1);
  assert.equal(filterReconciliationRows(report.rows,{importStatus:'partial',query:'abc'}).length,1);
  assert.equal(filterReconciliationRows(report.rows,{reason:'missing_price',query:'100002'}).length,0);
  const detail=reconciliationDetail(store,batch.id,'100002');assert.equal(detail.priceDetails.orders[0].noteSku,'999999');assert.match(detail.priceDetails.orders[0].note,/<script>/);assert.equal(detail.price,null);
  assert.throws(()=>reconciliationDetail(store,batch.id,'999'),/本批没有/);
  const noon=store.prepare('甲');store.finish(noon.id,'confirmed','RQ-inspect-noon','甲');
  const finished=batchReconciliation(store,batch.id);assert.equal(filterReconciliationRows(finished.rows,{importStatus:'imported'}).length,5);assert.equal(finished.reasonCounts.no_delta,5);assert.equal(store.batches().length,2);
  assert.equal(finished.batchImportedLines,5);assert.equal(finished.batchImportedPieces,6);
  assert.equal(finished.importedLines,6);assert.equal(finished.importedPieces,7);
  const original=batchReconciliation(store,first.id);assert.equal(original.batchImportedLines,1);assert.equal(original.batchImportedPieces,1);
 }finally{store.close();}
});

test('撤销草稿不占用当天第一个BOM名称',()=>{
 const store=new Store(':memory:');
 try{
  const batch=store.import([{'系统SKU':'100001','产品名称':'ABC SOP8 (2pcs)','客户单需求':3}],'甲');
  const item=store.items(batch.id)[0];
  store.review(item.id,item.version,{decision:'keep',price:''},'甲');
  const first=store.prepare('甲');
  store.finish(first.id,'cancelled','','甲');
  assert.equal(store.prepare('甲').name,first.name);
 }finally{store.close();}
});

test('实际正能量八列可检出遗漏、多行、重复及数量、价格错位',()=>{
 const rows=[{sku:'100001',model:'ABC',brand:'ST',packaging:'SOP8',quantity:6,unit:2,price:1.25,comment:''},{sku:'100002',model:'DEF',quantity:1,unit:1,price:null}];
 const plan={data:{rows}};
 assert.equal(compareZnl(plan,toTSV(rows)).passed,true);
 const bad=toTSV([{...rows[0],quantity:3,price:2},{...rows[0]},{...rows[1],sku:'999999'}]);
 const result=compareZnl(plan,bad);
 assert.equal(result.passed,false);
 assert.deepEqual(result.missing,['100002']);
 assert.deepEqual(result.extra,['999999']);
 assert.deepEqual(result.duplicates,['100001']);
 const wrong=compareZnl(plan,toTSV([{...rows[0],quantity:3,price:2},rows[1]]));
 assert.deepEqual(wrong.different,[{sku:'100001',fields:['需求量','客户接受价']}]);
});

test('新订单报告没有该SKU时，清掉上次缓存的接受价',()=>{
 const store=new Store(':memory:');
 try{
  const batch=store.import([{'系统SKU':'100001','产品名称':'ABC (1pcs)','客户单需求':1}],'甲');
  store.importOrders([{'发货产品SKU':'100001','订单备注':'100001-9.5；'}],'甲');
  assert.equal(store.items(batch.id)[0].price,9.5);
  store.replaceOrders([],batch.id,'甲');
  assert.equal(store.items(batch.id)[0].price,null);
  assert.ok(store.items(batch.id)[0].priceIssue);
 }finally{store.close();}
});
