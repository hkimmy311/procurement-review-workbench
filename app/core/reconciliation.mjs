import {createHash} from 'node:crypto';
import {parseTSV,inspectOrderPrices,priceComment} from './domain.mjs';
import {RECONCILIATION_LABELS} from './reconciliation-state.mjs';

function reconcileRow(store,r,sent,prepared,pendingPrices=new Set()){
 const cached=store.db.prepare('SELECT data FROM orders WHERE sku=?').get(r.sku);
 const priceDetails=inspectOrderPrices(r.sku,cached?JSON.parse(cached.data):[]);
 const total=r.unit==null?null:r.demand*r.unit,imported=sent.get(r.sku)||0;
 const remaining=total===null?null:Math.max(0,total-imported);
 const importStatus=total>0&&imported>=total?'imported':imported>0?'partial':'not_imported';
 const reasonCodes=[];
 if(!r.name)reasonCodes.push('blank_name');
 else if(r.decision==='pending')reasonCodes.push('pending');
 else if(r.decision==='transfer')reasonCodes.push(r.transferState==='executed'?'transferred':'transfer_pending');
 else if(remaining===0)reasonCodes.push('no_delta');
 else if(r.decision==='keep'){
  if(!r.unit)reasonCodes.push('missing_unit');
  if(!r.model)reasonCodes.push('missing_model');
  reasonCodes.push(...priceDetails.codes);
  if(prepared.has(r.sku))reasonCodes.push('pending_receipt');
  if(!reasonCodes.some(c=>['missing_unit','missing_model','pending_receipt'].includes(c)))reasonCodes.push('ready');
 }
 if(pendingPrices.has(r.sku))reasonCodes.push('awaiting_price');
 return {sku:r.sku,name:r.name,customSku:r.customSku,decision:r.decision,demand:r.demand,unit:r.unit,
  total,imported,remaining,importStatus,reasonCodes,issue:reasonCodes.map(code=>RECONCILIATION_LABELS[code]).join('；'),transferState:r.transferState,
  price:r.price,priceChecked:Boolean(r.priceChecked),otherPrices:r.otherPrices||[],comment:priceComment(r),priceDetails};
}

export function batchReconciliation(store,batchId){
 const batch=store.batches().find(b=>b.id===batchId);
 if(!batch)throw new Error('需求批次不存在');
 const items=store.items(batchId);
 const allPlans=store.plans(batch.day),plans=allPlans.filter(p=>p.state==='confirmed');
 const batchPlans=plans.filter(p=>p.data.batchId===batchId);
 const prepared=new Set(allPlans.filter(p=>p.state==='prepared').flatMap(p=>p.data.rows.map(r=>r.sku)));
 const sent=new Map();
 for(const plan of plans)for(const row of plan.data.rows)sent.set(row.sku,(sent.get(row.sku)||0)+row.quantity);
 const count=predicate=>items.filter(predicate).length;
 const pendingPrices=new Set(plans.flatMap(p=>p.data.rows.filter(r=>r.price==null).map(r=>r.sku)));
 const rows=items.map(r=>{const {priceDetails,...row}=reconcileRow(store,r,sent,prepared,pendingPrices);return row;});
 return {
  batchId,day:batch.day,capturedAt:batch.created,skuCount:items.length,
  customerDemand:items.reduce((sum,r)=>sum+r.demand,0),
  pending:count(r=>r.decision==='pending'),keep:count(r=>r.decision==='keep'),transfer:count(r=>r.decision==='transfer'),
  transferred:count(r=>r.transferState==='executed'),blankNames:count(r=>!r.name),
  classified:count(r=>Boolean(r.ai)),uncertain:count(r=>r.suggestion==='unknown'),
  priceIssues:count(r=>r.decision==='keep'&&r.priceIssue&&!r.priceChecked),
  missingUnits:count(r=>r.decision==='keep'&&!r.unit),
  importedLines:plans.reduce((sum,p)=>sum+p.data.rows.length,0),
  importedPieces:plans.reduce((sum,p)=>sum+p.data.rows.reduce((n,r)=>n+r.quantity,0),0),
  batchImportedLines:batchPlans.reduce((sum,p)=>sum+p.data.rows.length,0),
  batchImportedPieces:batchPlans.reduce((sum,p)=>sum+p.data.rows.reduce((n,r)=>n+r.quantity,0),0),
  reasonCounts:Object.fromEntries(Object.keys(RECONCILIATION_LABELS).map(code=>[code,rows.filter(r=>r.reasonCodes.includes(code)).length])),
  rows,
  plans:plans.map(p=>({id:p.id,name:p.name,receipt:p.receipt,count:p.data.rows.length,
   pieces:p.data.rows.reduce((sum,r)=>sum+r.quantity,0),contentHash:createHash('sha256').update(p.data.text).digest('hex')}))
 };
}

export function reconciliationDetail(store,batchId,sku){
 const batch=store.batches().find(b=>b.id===batchId);if(!batch)throw new Error('需求批次不存在');
 const item=store.items(batchId).find(r=>r.sku===String(sku));if(!item)throw new Error('本批没有这个SKU');
 const allPlans=store.plans(batch.day),plans=allPlans.filter(p=>p.state==='confirmed');
 const sent=new Map();for(const p of plans)for(const r of p.data.rows)sent.set(r.sku,(sent.get(r.sku)||0)+r.quantity);
 const prepared=new Set(allPlans.filter(p=>p.state==='prepared').flatMap(p=>p.data.rows.map(r=>r.sku)));
 const pendingPrices=new Set(plans.flatMap(p=>p.data.rows.filter(r=>r.price==null).map(r=>r.sku)));
 return {...reconcileRow(store,item,sent,prepared,pendingPrices),batchId,capturedAt:batch.created,
  model:item.model,brand:item.brand,packaging:item.packaging,reviewer:item.reviewer,comment:priceComment(item),
  analysis:item.reason,sourcePriceIssue:item.priceIssue,
  orderSource:batchId===store.batches()[0]?.id?'最近一次匹配的订单备注':'最近一次匹配的订单备注；历史批次的价格以当时记录为准',
  plans:allPlans.filter(p=>p.data.rows.some(r=>r.sku===item.sku)).map(p=>({name:p.data.externalName||p.name,receipt:p.receipt,state:p.state,quantity:p.data.rows.find(r=>r.sku===item.sku).quantity}))};
}

export function compareZnl(plan,text){
 const parsed=parseTSV(text);
 const alias={'客户接':'客户接受价','客户接受价格':'客户接受价'};
 const headers=parsed.headers.map(h=>alias[h]||h);
 for(const name of ['客户料号','型号','需求量','单位','客户接受价'])if(!headers.includes(name))throw new Error('核对表缺少列 '+name);
 const actual=new Map(),duplicates=[];
 for(const source of parsed.rows){
  const row=Object.fromEntries(Object.entries(source).map(([k,v])=>[alias[k]||k,v]));
  const sku=row['客户料号'].trim();
  if(!actual.has(sku))actual.set(sku,[]);
  actual.get(sku).push(row);
 }
 const missing=[],extra=[],different=[];
 function differences(row,wanted){
  const problems=[];
  for(const [field,value] of [['型号',wanted.model],['品牌',wanted.brand],['封装',wanted.packaging],['客户备注',wanted.comment]]){
   if(headers.includes(field)&&String(row[field]??'').trim().toUpperCase()!==String(value??'').trim().toUpperCase())problems.push(field);
  }
  for(const [field,value] of [['需求量',wanted.quantity],['单位',wanted.unit],['客户接受价',wanted.price]]){
   const raw=String(row[field]??'').trim();
   if(raw===''&&value===null)continue;
   const number=Number(raw);
   if(value===null||raw===''||!Number.isFinite(number)||Math.abs(number-Number(value))>1e-6)problems.push(field);
  }
  return problems;
 }
 const expected=new Set(plan.data.rows.map(r=>r.sku));
 const pending=[];
 for(const wanted of plan.data.rows){
  const rows=actual.get(wanted.sku)||[];
  const index=rows.findIndex(row=>!differences(row,wanted).length);
  if(index>=0)rows.splice(index,1);else pending.push(wanted);
 }
 for(const wanted of pending){
  const row=actual.get(wanted.sku)?.shift();
  if(row)different.push({sku:wanted.sku,fields:differences(row,wanted)});else missing.push(wanted.sku);
 }
 for(const [sku,rows] of actual){if(!expected.has(sku))extra.push(sku);else duplicates.push(...rows.map(()=>sku));}
 return {passed:!missing.length&&!extra.length&&!different.length&&!duplicates.length,expected:plan.data.rows.length,actual:parsed.rows.length,missing,extra,different,duplicates,checkedAt:new Date().toISOString()};
}
