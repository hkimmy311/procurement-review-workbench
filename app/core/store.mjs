import {DatabaseSync} from 'node:sqlite';
import {randomUUID,createHash} from 'node:crypto';
import {dayKey,parseName,classify,priceFromOrders,priceComment,toTSV,applyProcurementRule,sortDemandRows} from './domain.mjs';
export class Store {
 constructor(path){this.db=new DatabaseSync(path);this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
 CREATE TABLE IF NOT EXISTS batches(id INTEGER PRIMARY KEY, day TEXT NOT NULL, created TEXT NOT NULL, hash TEXT UNIQUE, source TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS items(id INTEGER PRIMARY KEY,batch_id INTEGER REFERENCES batches(id),sku TEXT NOT NULL, data TEXT NOT NULL,version INTEGER NOT NULL DEFAULT 1, UNIQUE(batch_id,sku));
 CREATE TABLE IF NOT EXISTS orders(sku TEXT PRIMARY KEY,data TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS routing_queue(batch_id INTEGER PRIMARY KEY REFERENCES batches(id),confirmed TEXT NOT NULL,actor TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS plans(id TEXT PRIMARY KEY,day TEXT NOT NULL,name TEXT NOT NULL,state TEXT NOT NULL,data TEXT NOT NULL,receipt TEXT,created TEXT NOT NULL,UNIQUE(day,name));
 CREATE TABLE IF NOT EXISTS audit(id INTEGER PRIMARY KEY,created TEXT NOT NULL,actor TEXT NOT NULL,action TEXT NOT NULL,data TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS buyer_history(sku TEXT PRIMARY KEY,data TEXT NOT NULL);`); }
 tx(fn){this.db.exec('BEGIN IMMEDIATE');try{const r=fn();this.db.exec('COMMIT');return r;}catch(e){this.db.exec('ROLLBACK');throw e;}}
 audit(actor,action,data){this.db.prepare('INSERT INTO audit(created,actor,action,data) VALUES(?,?,?,?)').run(new Date().toISOString(),actor,action,JSON.stringify(data));}
 import(rows,actor,day=dayKey(),{newCapture=false}={}){
  const seen=new Set();const normalized=rows.map(r=>{const sku=String(r['系统SKU']??r['系统sku']??'').trim(),name=String(r['产品名称']??'').trim(),demand=Number(r['客户单需求']);if(!/^\d+$/.test(sku))throw new Error('系统SKU必须是数字文本');if(seen.has(sku))throw new Error(`SKU ${sku} 重复：请先确认导出是否含展开子行，禁止自动重复相加`);seen.add(sku);if(r['客户单需求']===''||r['客户单需求']==null||!Number.isSafeInteger(demand)||demand<0)throw new Error(`SKU ${sku} 客户单需求无效`);const parsed=parseName(name);return {sku,name,customSku:r['自定义SKU']??r['自定义sku']??'',image:/^https?:\/\//i.test(r['产品图片']??'')?r['产品图片']:'',demand,...parsed,...classify(name),decision:name?'pending':'skipped',price:null,priceIssue:'未匹配到订单备注',comment:'',reviewer:'',transferState:'not_executed'};});
  if(!normalized.length)throw new Error('没有需求行');
  const hash=createHash('sha256').update(day+JSON.stringify([...normalized].sort((a,b)=>a.sku.localeCompare(b.sku)))).digest('hex');
  return this.tx(()=>{
   const latest=this.db.prepare('SELECT id,hash FROM batches WHERE day=? ORDER BY id DESC LIMIT 1').get(day);
   if(latest?.hash===hash&&!newCapture)return {id:latest.id,duplicate:true};
   const previous=new Map((latest?this.items(latest.id):[]).map(item=>[item.sku,item]));
   // A previous set of quantities can recur after an intervening snapshot.
   const prior=this.db.prepare('SELECT id FROM batches WHERE hash=?').get(hash);
   if(prior)this.db.prepare('UPDATE batches SET hash=NULL WHERE id=?').run(prior.id);
   const b=this.db.prepare('INSERT INTO batches(day,created,hash,source) VALUES(?,?,?,?)').run(day,new Date().toISOString(),hash,'人工粘贴');
   for(const r of normalized){
    const o=this.db.prepare('SELECT data FROM orders WHERE sku=?').get(r.sku);
    if(o){const p=priceFromOrders(r.sku,JSON.parse(o.data));r.price=p.price;r.priceIssue=p.issue;r.otherPrices=p.otherPrices;}
    const old=previous.get(r.sku);
    if(old?.name===r.name&&r.name&&old.customSku===r.customSku){
     if(old.ai){r.ai=old.ai;r.suggestion=old.ai.suggestion;r.reason=old.ai.reason;}
     if(old.proposedDecision){r.proposedDecision=old.proposedDecision;r.proposedBy=old.proposedBy;r.reviewBasis=old.reviewBasis||old.suggestion;}
     if(old.reviewer&&['keep','transfer'].includes(old.decision)){
      for(const key of ['model','brand','packaging','unit','comment','reviewer','decision','transferState','priceChecked'])r[key]=old[key];
      for(const key of ['reviewBasis','reviewedAt','reviewedBatchId','fieldsChecked'])if(old[key]!==undefined)r[key]=old[key];
      r.reviewSourceBatchId=old.reviewSourceBatchId||old.reviewedBatchId||old.batchId;
      if(!o||old.priceChecked){r.price=old.price;r.priceIssue=old.priceIssue;r.otherPrices=old.otherPrices||[];}
     }
    }
    if(r.decision==='keep'&&(!r.model||!r.unit)){r.decision='pending';delete r.fieldsChecked;}
    this.db.prepare('INSERT INTO items(batch_id,sku,data) VALUES(?,?,?)').run(b.lastInsertRowid,r.sku,JSON.stringify(r));
   }
   if(latest)this.db.prepare('INSERT INTO routing_queue(batch_id,confirmed,actor) SELECT ?,confirmed,actor FROM routing_queue WHERE batch_id=?').run(b.lastInsertRowid,latest.id);
   this.audit(actor,'导入需求',{batch:b.lastInsertRowid,count:rows.length});
   return {id:Number(b.lastInsertRowid),duplicate:false};
  });
 }
 importOrders(rows,actor,{batchId,replace=false}={}){const grouped=new Map();for(const r of rows){const sku=String(r['发货产品SKU']??'').trim();if(!/^\d+$/.test(sku))throw new Error('发货产品SKU缺失或不是单个数字SKU，请检查导出模板');if(!grouped.has(sku))grouped.set(sku,[]);grouped.get(sku).push({sku,note:r['订单备注']??''});}
  return this.tx(()=>{
   if(replace)this.db.prepare('DELETE FROM orders WHERE sku IN (SELECT sku FROM items WHERE batch_id=?)').run(batchId);
   for(const [sku,os] of grouped)this.db.prepare('INSERT INTO orders(sku,data) VALUES(?,?) ON CONFLICT(sku) DO UPDATE SET data=excluded.data').run(sku,JSON.stringify(os));
   const items=batchId?this.db.prepare('SELECT * FROM items WHERE batch_id=?').all(batchId):this.db.prepare('SELECT * FROM items').all();
   for(const item of items){const r=JSON.parse(item.data);if(!['keep','pending'].includes(r.decision)||r.priceChecked||(!replace&&!grouped.has(r.sku)))continue;const p=priceFromOrders(r.sku,grouped.get(r.sku)||[]);r.price=p.price;r.priceIssue=p.issue;r.otherPrices=p.otherPrices;this.db.prepare('UPDATE items SET data=?,version=version+1 WHERE id=?').run(JSON.stringify(r),item.id);}
   this.audit(actor,'匹配订单备注',{count:rows.length,batchId,replace});return {count:rows.length};
  });
 }
 replaceOrders(rows,batchId,actor){return this.importOrders(rows,actor,{batchId,replace:true});}
 repriceCached(){return this.tx(()=>{
  let changed=0;
  for(const item of this.db.prepare('SELECT * FROM items').all()){
   const r=JSON.parse(item.data);if(r.priceChecked||!['keep','pending'].includes(r.decision))continue;
   const cached=this.db.prepare('SELECT data FROM orders WHERE sku=?').get(r.sku),p=priceFromOrders(r.sku,cached?JSON.parse(cached.data):[]);
   if(r.price===p.price&&r.priceIssue===p.issue&&JSON.stringify(r.otherPrices||[])===JSON.stringify(p.otherPrices))continue;
   Object.assign(r,{price:p.price,priceIssue:p.issue,otherPrices:p.otherPrices});this.db.prepare('UPDATE items SET data=?,version=version+1 WHERE id=?').run(JSON.stringify(r),item.id);changed++;
  }
  return changed;
 });}
 batches(){return this.db.prepare('SELECT * FROM batches ORDER BY id DESC LIMIT 100').all();}
 hydrate(item,batch){
  const r=applyProcurementRule({...JSON.parse(item.data),id:item.id,batchId:item.batch_id,version:item.version,batchDay:batch?.day,batchCreated:batch?.created});
  if(['keep','transfer'].includes(r.decision)&&!r.reviewSourceBatchId){
   const first=this.db.prepare("SELECT MIN(i.batch_id) id FROM items i JOIN batches b ON b.id=i.batch_id WHERE b.day=? AND i.sku=? AND json_extract(i.data,'$.decision')=? AND json_extract(i.data,'$.reviewer')=? AND json_extract(i.data,'$.name')=?").get(batch.day,r.sku,r.decision,r.reviewer,r.name);
   r.reviewSourceBatchId=first?.id||item.batch_id;
  }
  return r;
 }
 items(batch){const b=this.db.prepare('SELECT * FROM batches WHERE id=?').get(batch);return this.db.prepare('SELECT * FROM items WHERE batch_id=? ORDER BY id').all(batch).map(r=>this.hydrate(r,b));}
 latestItems(){const batches=new Map(this.batches().map(b=>[b.id,b]));return this.db.prepare('SELECT * FROM items WHERE id IN (SELECT MAX(id) FROM items GROUP BY sku) ORDER BY id DESC').all().map(r=>this.hydrate(r,batches.get(r.batch_id)||this.db.prepare('SELECT * FROM batches WHERE id=?').get(r.batch_id)));}
 buyers(batch='all'){
  const history=this.db.prepare('SELECT data FROM buyer_history ORDER BY sku').all().map(r=>JSON.parse(r.data));
  if(batch==='history')return history;
  const current=(batch==='all'?this.latestItems():this.items(Number(batch))).filter(r=>r.decision==='transfer');
  if(batch!=='all')return current;
  return [...new Map([...history,...current].map(r=>[r.sku,r])).values()];
 }
 resetForManualTest({preserveBuyers=false}={}){return this.tx(()=>{
  const preserved=preserveBuyers?this.buyers('all').filter(r=>r.transferState==='executed'):[];
  this.db.exec('DELETE FROM buyer_history');
  for(const r of preserved)this.db.prepare('INSERT INTO buyer_history(sku,data) VALUES(?,?) ON CONFLICT(sku) DO UPDATE SET data=excluded.data').run(r.sku,JSON.stringify({...r,id:'history-'+r.sku,historical:true}));
  for(const table of ['routing_queue','items','batches','orders','plans','audit','ai_jobs','workflow_runs','price_sync_runs']){
   if(this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table))this.db.exec('DELETE FROM '+table);
  }
  return {retainedBuyers:preserved.length};
 });}
 review(id,version,patch,actor){return this.tx(()=>{const item=this.db.prepare('SELECT * FROM items WHERE id=?').get(id);if(!item)throw new Error('条目不存在');if(item.version!==version)throw new Error('同事已修改此条，请刷新后重试');const r=JSON.parse(item.data);const neededFields=!r.model||!r.unit;const stage=patch.stageForBatch===true&&r.decision==="pending";if(!['keep','transfer','pending'].includes(patch.decision))throw new Error('审核状态无效');if(!r.name)throw new Error('空产品名暂时跳过，请从源系统补充后重新采集');for(const k of ['model','brand','packaging','comment'])if(k in patch)r[k]=String(patch[k]).trim();if(neededFields&&(!['keep','transfer'].includes(patch.decision)))throw new Error('核对资料时请选择保留或修改采购员');if('unit'in patch){r.unit=Number(patch.unit);if(!Number.isSafeInteger(r.unit)||r.unit<=0)throw new Error('单位必须是正整数');}if('price'in patch){r.priceChecked=true;r.price=patch.price===''?null:Number(patch.price);if(r.price!==null&&(!Number.isFinite(r.price)||r.price<0))throw new Error('价格无效');}if((patch.decision==='keep')&&(!r.model||!r.unit))throw new Error('保留前请填写型号及单位');r.reviewBasis??=applyProcurementRule(r).suggestion;if(neededFields&&r.model&&r.unit)r.fieldsChecked=true;r.decision=stage?"pending":patch.decision;r.reviewer=actor;if(['keep','transfer'].includes(r.decision)){r.reviewedAt=new Date().toISOString();r.reviewedBatchId=item.batch_id;r.reviewSourceBatchId=item.batch_id;}if(stage&&patch.decision!=='pending'){r.proposedDecision=patch.decision;r.proposedBy=actor;}else{delete r.proposedDecision;delete r.proposedBy;}this.db.prepare('UPDATE items SET data=?,version=version+1 WHERE id=?').run(JSON.stringify(r),id);this.audit(actor,'审核需求',{id,sku:r.sku,before:JSON.parse(item.data),after:r});return {ok:true};});}
 assertCurrentBatch(batch,day=dayKey()){
  const current=this.db.prepare('SELECT id FROM batches WHERE day=? ORDER BY id DESC LIMIT 1').get(day);
  if(current?.id!==batch)throw new Error('请刷新并使用今天最新的需求批次');
 }
 selectRouting(batch,id,version,choice,actor){
  return this.tx(()=>{
   this.assertCurrentBatch(batch);
   if(!['keep','transfer'].includes(choice))throw new Error('采购归属无效');
   const item=this.db.prepare('SELECT data,version FROM items WHERE id=? AND batch_id=?').get(id,batch);
   if(!item||item.version!==version)throw new Error('该行已更新，请刷新后核对');
   const r=JSON.parse(item.data);
   if(!r.name||r.transferState==='executed')throw new Error('当前行无法更改归属');
   r.reviewBasis??=applyProcurementRule(r).suggestion;
   r.proposedDecision=choice;r.proposedBy=actor;r.decision='pending';
   this.db.prepare('UPDATE items SET data=?,version=version+1 WHERE id=?').run(JSON.stringify(r),id);
   this.audit(actor,'点选采购归属',{id,sku:r.sku,choice});
   return {ok:true};
  });
 }
 confirmRouting(batch,versions,actor,{confirmedOnly=false,sourceDay}={}){
  return this.tx(()=>{
   this.assertCurrentBatch(batch,sourceDay||dayKey());
   const items=this.items(batch);
   if(!Array.isArray(versions)||items.length!==versions.length||items.some((r,i)=>versions[i]?.id!==r.id||versions[i]?.version!==r.version))throw new Error('批次在核对期间发生变化，请刷新再确认');
   const counts={keep:0,transfer:0,pending:0};
   for(const row of items){
    if(row.decision!=='pending')continue;
    if(confirmedOnly){counts.pending++;continue;}
    const choice=row.proposedDecision||((row.ai||row.rule)&&row.suggestion);
    if((choice==='keep'&&(!row.model||!row.unit))||!['keep','transfer'].includes(choice)){counts.pending++;continue;}
    const r=JSON.parse(this.db.prepare('SELECT data FROM items WHERE id=?').get(row.id).data);
    r.reviewBasis??=row.suggestion;
    r.decision=choice;r.reviewer=actor;r.reviewedAt=new Date().toISOString();r.reviewedBatchId=batch;r.reviewSourceBatchId=batch;
    delete r.proposedDecision;delete r.proposedBy;
    this.db.prepare('UPDATE items SET data=?,version=version+1 WHERE id=?').run(JSON.stringify(r),row.id);
    this.audit(actor,'确认采购归属',{batch,id:row.id,sku:r.sku,decision:choice});
    counts[choice]++;
   }
   this.db.prepare('INSERT INTO routing_queue(batch_id,confirmed,actor) VALUES(?,?,?) ON CONFLICT(batch_id) DO UPDATE SET confirmed=excluded.confirmed,actor=excluded.actor').run(batch,new Date().toISOString(),actor);
   this.audit(actor,confirmedOnly?'仅提交已审核需求':'整批审核完成',{batch,...counts});
   return counts;
  });
 }
 queue(batchId){
  const latest=batchId?this.db.prepare('SELECT id,day FROM batches WHERE id=?').get(batchId):this.db.prepare('SELECT id,day FROM batches WHERE day=? ORDER BY id DESC LIMIT 1').get(dayKey());
  if(!latest||!this.db.prepare('SELECT 1 FROM routing_queue WHERE batch_id=?').get(latest.id))return null;
  const items=this.items(latest.id);
  const sent=new Map();
  for(const plan of this.plans(latest.day).filter(p=>p.state==='confirmed'))for(const r of plan.data.rows)sent.set(r.sku,(sent.get(r.sku)||0)+r.quantity);
  return {batch:latest.id,transfer:items.filter(r=>r.decision==='transfer'&&r.transferState!=='executed').map(r=>({id:r.id,sku:r.sku,name:r.name,version:r.version})),ready:items.filter(r=>r.decision==='keep'&&r.unit&&r.model&&r.demand*r.unit>(sent.get(r.sku)||0)).length};
 }
 recordTransfer(batch,rows,actor){
  return this.tx(()=>{
   this.assertCurrentBatch(batch);
   if(!Array.isArray(rows)||!rows.length)throw new Error('请选择已在赛盒核实的产品');
   for(const result of rows){
    const item=this.db.prepare('SELECT data,version FROM items WHERE batch_id=? AND sku=?').get(batch,String(result.sku));
    if(!item||result.buyer!=='郑景月3')throw new Error('采购员或系统SKU未通过核对');
    const r=JSON.parse(item.data);
    if(r.transferState==='executed')continue;
    if(r.decision!=='transfer'||item.version!==result.version)throw new Error('审核决定已更新，请重新核对');
    r.transferState='executed';r.transferAt=new Date().toISOString();r.transferBuyer=result.buyer;
    this.db.prepare('UPDATE items SET data=?,version=version+1 WHERE batch_id=? AND sku=?').run(JSON.stringify(r),batch,r.sku);
    this.audit(actor,'已回读赛盒采购员',{sku:r.sku,buyer:result.buyer,batch});
   }
   return {ok:true};
  });
 }
 plans(day=dayKey()){return this.db.prepare('SELECT * FROM plans WHERE day=? ORDER BY created DESC').all(day).map(p=>({...p,data:JSON.parse(p.data)}));}
 prepare(actor,day=dayKey()) {return this.tx(()=>{
  if(this.plans(day).some(p=>p.state==='prepared'))throw new Error('存在待核对的导入草稿，请先确认已导入或撤销未使用草稿');
  const b=this.db.prepare('SELECT id FROM batches WHERE day=? ORDER BY id DESC LIMIT 1').get(day);if(!b)throw new Error('今天没有需求快照');
  const sent=new Map();for(const p of this.plans(day).filter(p=>p.state==='confirmed'))for(const r of p.data.rows)sent.set(r.sku,(sent.get(r.sku)||0)+r.quantity);
  const rows=[];for(const r of this.items(b.id)){if(r.decision!=='keep'||!r.model||!r.unit)continue;const total=r.demand*r.unit;if(!Number.isSafeInteger(total))throw new Error('数量超出有效范围');const quantity=Math.max(0,total-(sent.get(r.sku)||0));if(quantity)rows.push({...r,quantity,comment:priceComment(r)});}
  if(!rows.length)throw new Error('当前最新快照没有已审核的新增需求');
  const sortedRows=sortDemandRows(rows);const text=toTSV(sortedRows);const prefix=day.slice(5).split('-').map(Number).join('-');let n=1,name=prefix;const names=new Set(this.plans(day).filter(p=>p.state!=='cancelled').map(p=>p.name));while(names.has(name))name=prefix+'-'+(++n);
  const cancelled=this.db.prepare("SELECT id FROM plans WHERE day=? AND name=? AND state='cancelled'").get(day,name);
  if(cancelled)this.db.prepare('UPDATE plans SET name=? WHERE id=?').run(name+'（已撤销草稿 '+cancelled.id.slice(0,8)+'）',cancelled.id);
  const plan={id:randomUUID(),day,name,state:'prepared',data:{rows:sortedRows,text,batchId:b.id},created:new Date().toISOString()};this.db.prepare('INSERT INTO plans(id,day,name,state,data,created) VALUES(?,?,?,?,?,?)').run(plan.id,day,name,plan.state,JSON.stringify(plan.data),plan.created);this.audit(actor,'准备粘贴草稿',{id:plan.id,name,count:rows.length});return plan;
 });}
 finish(id,state,receipt,actor,manualDone=false){return this.tx(()=>{const p=this.db.prepare('SELECT * FROM plans WHERE id=?').get(id);if(!p||p.state!=='prepared')throw new Error('草稿不存在或已处理，请刷新');if(!['confirmed','cancelled'].includes(state))throw new Error('操作无效');if(state==='confirmed'&&!manualDone&&!String(receipt??'').trim())throw new Error('请输入实际正能量需求单号');if(state==='confirmed'&&receipt&&this.db.prepare("SELECT id FROM plans WHERE receipt=? AND day<>? AND state='confirmed'").get(String(receipt).trim(),p.day))throw new Error('此单号已经登记，请核对');this.db.prepare('UPDATE plans SET state=?,receipt=? WHERE id=?').run(state,String(receipt??'').trim(),id);this.audit(actor,state==='confirmed'?(actor==='执行程序'?'程序核实正能量已导入':'人工核实正能量已导入'):'撤销未使用草稿',{id,receipt});return {ok:true};});}
 logs(details=false){return this.db.prepare(details?'SELECT * FROM audit ORDER BY id DESC LIMIT 300':"SELECT * FROM audit WHERE action IN ('创建定时批次','重新采集本时段','导入需求','匹配订单备注','已回读赛盒采购员','准备粘贴草稿','程序核实正能量已导入','人工核实正能量已导入','正能量逐行核对','撤销未使用草稿','解除查单待核实状态','任务异常','已回读正能量补价','客户接受价补充异常') ORDER BY id DESC LIMIT 100").all().map(x=>({...x,data:JSON.parse(x.data)}));}
 close(){this.db.close();}
}
