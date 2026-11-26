import test from 'node:test';
import assert from 'node:assert/strict';
import {reviewFacet,filterReviewRows,feedbackPriority,filterBuyerRows} from '../app/core/review-state.mjs';
import {Store} from '../app/core/store.mjs';

test('待核对可在已审核保留中找出缺型号或单位的行，并叠加具体分类及搜索',()=>{
 const good={name:'同一零件',decision:'keep',suggestion:'keep',model:'M1',unit:1};
 const rows=[{...good,sku:'001',unit:null},{...good,sku:'002',model:''},{...good,sku:'003'},
  {...good,sku:'004',decision:'transfer',unit:null}];
 assert.deepEqual(filterReviewRows(rows,{status:'needs_fields'}).map(r=>r.sku),['001','002']);
 assert.deepEqual(filterReviewRows(rows,{status:'needs_fields',category:'confirmed_keep',query:'002'}).map(r=>r.sku),['002']);
 assert.equal(filterReviewRows(rows,{status:'completed'}).length,4);
});

test('人工确认后不再混入无法判断待确认，保留原人工纠正来源',()=>{
 const rows=[{name:'A',suggestion:'unknown',decision:'keep',reviewer:'甲'},
 {name:'B',suggestion:'unknown',decision:'pending'},
 {name:'C',suggestion:'keep',decision:'pending',proposedDecision:'transfer'},
 {name:'D',suggestion:'transfer',decision:'keep',reviewer:'甲'},
 {name:'E',suggestion:'keep',decision:'keep',reviewer:'甲'},
 {name:'',decision:'skipped'}].map(row=>({model:'M1',unit:1,...row}));
 assert.deepEqual(reviewFacet(rows[0]),{status:'completed',category:'resolved_unknown'});
 assert.equal(reviewFacet(rows[2]).category,'override_transfer');
 assert.equal(reviewFacet(rows[2]).status,'pending');
 assert.equal(reviewFacet(rows[3]).category,'override_keep');
 assert.equal(reviewFacet(rows[4]).category,'confirmed_keep');
 assert.deepEqual(filterReviewRows(rows,{status:'pending',category:'unknown'}).map(r=>r.name),['B']);
 assert.deepEqual(filterReviewRows(rows,{status:'completed'}).map(r=>r.name),['A','D','E']);
 assert.equal(reviewFacet(rows[5]).category,'skipped');
});

test('新批次标明沿用哪批审核，全部批次只显示每SKU最新记录',()=>{
 const store=new Store(':memory:');
 try{
  const source=[{'系统SKU':'100001','产品名称':'ABC (1pcs)','客户单需求':1}];
  const first=store.import(source,'甲');let row=store.items(first.id)[0];
  store.review(row.id,row.version,{decision:'keep',price:''},'甲');
  const second=store.import([{...source[0],'客户单需求':2}],'乙');row=store.items(second.id)[0];
  assert.equal(row.reviewSourceBatchId,first.id);
  assert.ok(row.batchCreated);
  assert.equal(store.latestItems().length,1);
  assert.equal(store.latestItems()[0].batchId,second.id);
  const fresh=store.import([{...source[0],'客户单需求':2}],'程序',undefined,{newCapture:true});
  assert.notEqual(fresh.id,second.id);
  assert.equal(store.latestItems().length,1);
 }finally{store.close();}
});

test('历史纠正优先于按AI建议整批通过的示例',()=>{
 assert.ok(feedbackPriority({name:'A',decision:'transfer',reviewBasis:'keep'})>feedbackPriority({name:'B',decision:'keep',reviewBasis:'keep'}));
 assert.equal(feedbackPriority({name:'A',decision:'pending',proposedDecision:'transfer',reviewBasis:'keep'}),0);
});

test('采购员修改仅显示审核完成的转采购项，区分回读结果',()=>{
 const rows=[{name:'线材',sku:'1',customSku:'A',decision:'transfer',transferState:'not_executed'},{name:'风扇',sku:'2',customSku:'B',decision:'transfer',transferState:'executed'},{name:'工具',sku:'3',decision:'pending',proposedDecision:'transfer'},{name:'芯片',sku:'4',decision:'keep'}];
 assert.deepEqual(filterBuyerRows(rows,{status:'pending'}).map(r=>r.sku),['1']);
 assert.deepEqual(filterBuyerRows(rows,{status:'executed'}).map(r=>r.sku),['2']);
 assert.deepEqual(filterBuyerRows(rows,{query:'B'}).map(r=>r.sku),['2']);
});

test('网页操作记录只返回拉取、修改采购员、正能量执行',()=>{
 const store=new Store(':memory:');
 try{
  for(const action of ['审核需求','点选采购归属','整批审核完成','开始Gemini分析','导入需求','已回读赛盒采购员','程序核实正能量已导入'])store.audit('测试',action,{});
  assert.deepEqual(store.logs().map(r=>r.action),['程序核实正能量已导入','已回读赛盒采购员','导入需求']);
  assert.equal(store.logs(true).length,7);
 }finally{store.close();}
});

test('清空支持保留采购员历史，默认完整清空全部测试数据',()=>{
 const store=new Store(':memory:');
 try{
  const batch=store.import([{'系统SKU':'123','产品名称':'工具 (1pcs)','客户单需求':1}],'甲');let row=store.items(batch.id)[0];
  store.review(row.id,row.version,{decision:'transfer'},'甲');row=store.items(batch.id)[0];store.recordTransfer(batch.id,[{sku:row.sku,version:row.version,buyer:'郑景月3'}],'程序');
  store.resetForManualTest({preserveBuyers:true});
  assert.equal(store.batches().length,0);assert.equal(store.latestItems().length,0);assert.equal(store.plans().length,0);assert.equal(store.logs(true).length,0);
  assert.equal(store.buyers('all').length,1);assert.equal(store.buyers('history')[0].sku,'123');assert.equal(store.buyers('history')[0].transferState,'executed');
  const fresh=store.import([{'系统SKU':'124','产品名称':'ABC (1pcs)','客户单需求':1}],'乙');assert.equal(store.buyers(String(fresh.id)).length,0);assert.equal(store.buyers('all').length,1);
  store.resetForManualTest();assert.equal(store.buyers('all').length,0);assert.equal(store.buyers('history').length,0);assert.equal(store.batches().length,0);
 }finally{store.close();}
});
