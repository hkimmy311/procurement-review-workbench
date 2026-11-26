import {randomUUID} from 'node:crypto';
import {dayKey,inspectOrderPrices,priceComment,toTSV} from './domain.mjs';
import {readConfig} from './settings.mjs';
import {nativeStage} from './native-stage.mjs';
import {notifyRobot} from '../notifications/dingtalk.mjs';

export function priceOrderWindows(plans,now=new Date()){
 const dayMs=86400000,end=Date.parse(dayKey(now)+'T00:00:00+08:00');
 const earliest=Math.min(...plans.map(p=>Date.parse(p.day+'T00:00:00+08:00')));
 const result=[];for(let start=earliest-29*dayMs;start<=end;start+=30*dayMs)result.push({start:dayKey(new Date(start)),end:dayKey(new Date(Math.min(end,start+29*dayMs)))});
 return result;
}

export class PriceSync{
 constructor(store,{runStage=nativeStage,configReader=readConfig,notify=notifyRobot}={}){
  Object.assign(this,{store,stage:runStage,configReader,notify,active:false,requested:false});
  store.db.exec('CREATE TABLE IF NOT EXISTS price_sync_runs(id TEXT PRIMARY KEY,created TEXT NOT NULL,state TEXT NOT NULL,data TEXT NOT NULL)');
  for(const job of this.jobs().filter(j=>['running','saving'].includes(j.state)))this.save({...job,state:job.state==='saving'?'check_receipt':'interrupted',error:'补价服务重启，请核实最后一次保存状态'});
 }
 jobs(){return this.store.db.prepare('SELECT * FROM price_sync_runs ORDER BY created DESC LIMIT 30').all().map(j=>({...JSON.parse(j.data),id:j.id,created:j.created,state:j.state}));}
 save(job){const {id,created,state,...data}=job;this.store.db.prepare('INSERT INTO price_sync_runs(id,created,state,data) VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET state=excluded.state,data=excluded.data').run(id,created,state,JSON.stringify(data));}
 pending(now=new Date()){
  const cfg=this.configReader().priceSync||{},days=Math.max(0,Number(cfg.lookbackDays)||0),since=days?dayKey(new Date(now.getTime()-(days-1)*86400000)):'0000-01-01';
  return this.store.db.prepare("SELECT * FROM plans WHERE state='confirmed' AND day>=? ORDER BY created").all(since).map(p=>({...p,data:JSON.parse(p.data)})).map(p=>({...p,targets:p.data.rows.filter(r=>r.price==null&&!r.priceSyncBlocked)})).filter(p=>p.receipt&&p.targets.length);
 }
 status(){const cfg=this.configReader().priceSync||{},jobs=this.jobs(),intervalMinutes=Math.max(1,Number(cfg.intervalMinutes)||30),pending=this.pending();const base=jobs[0]?.created||pending[0]?.created;return {enabled:cfg.enabled===true,active:this.active,queued:this.requested,intervalMinutes,pendingRows:pending.reduce((n,p)=>n+p.targets.length,0),pendingBoms:pending.length,jobs,nextAt:cfg.enabled===true&&base&&pending.length?new Date(Date.parse(base)+intervalMinutes*60000).toISOString():null};}
 request(){if(this.configReader().priceSync?.enabled!==true)throw new Error('补价尚未启用，需要先完成正能量单元格写入验证');if(this.active)throw new Error('客户接受价正在检查中');if(this.jobs().some(j=>j.state==='check_receipt'))throw new Error('上次补价保存结果待核实，暂停重复写入');this.requested=true;return this.status();}
 async tick(now=new Date()){
  if(this.active)return;
  const config=this.configReader(),cfg=config.priceSync||{},last=this.jobs()[0];
  if(!this.requested&&cfg.enabled!==true)return;
  if(this.jobs().some(j=>j.state==='check_receipt'))return;
  if(!this.requested&&last&&now.getTime()-Date.parse(last.created)<Math.max(1,Number(cfg.intervalMinutes)||30)*60000)return;
  const plans=this.pending(now);
  if(!this.requested&&!last&&plans[0]&&now.getTime()-Date.parse(plans[0].created)<Math.max(1,Number(cfg.intervalMinutes)||30)*60000)return;
  this.requested=false;if(!plans.length)return;
  const job={id:randomUUID(),created:now.toISOString(),state:'running',targets:plans.reduce((n,p)=>n+p.targets.length,0),updated:0,results:[],error:''};this.active=true;this.save(job);
  try{
   const skus=[...new Set(plans.flatMap(p=>p.targets.map(r=>r.sku)))];
   const orders={rows:[]};
   for(const window of priceOrderWindows(plans,now)){
    const part=await this.stage('orders',{skus,...window,allowEmpty:true,reason:'补充客户接受价'});
    if(!Array.isArray(part.rows))throw new Error('补价订单报告没有完整返回');orders.rows.push(...part.rows);
   }
   const grouped=new Map(skus.map(sku=>[sku,[]]));
   for(const r of orders.rows){const sku=String(r['发货产品SKU']);if(!grouped.has(sku))throw new Error('补价订单报告出现非目标SKU');grouped.get(sku).push({sku,note:String(r['订单备注']||'')});}
   this.store.tx(()=>{for(const [sku,rows] of grouped)this.store.db.prepare('INSERT INTO orders(sku,data) VALUES(?,?) ON CONFLICT(sku) DO UPDATE SET data=excluded.data').run(sku,JSON.stringify(rows));});
   this.store.repriceCached();
   for(const plan of plans){
    const changes=plan.targets.map(r=>({row:r,price:inspectOrderPrices(r.sku,grouped.get(r.sku)||[])})).filter(r=>r.price.price!==null).map(({row,price})=>({sku:row.sku,price:price.price,otherPrices:price.otherPrices,commentSuffix:priceComment({...price,comment:''}),expectedComment:row.comment||''}));
    if(!changes.length)continue;
    job.state='saving';job.currentReceipt=plan.receipt;this.save(job);
    const result=await this.stage('znl_price',{plan:{id:plan.id,day:plan.day,name:plan.data.externalName||plan.name,receipt:plan.receipt,expectedRows:plan.data.rows.map(({sku,model,quantity,unit})=>({sku,model,quantity,unit}))},changes});
    if(result.receipt!==plan.receipt||result.verified!==true||result.protectedUnchanged!==true||!Array.isArray(result.updates))throw new Error('正能量补价没有通过完整字段保护核对');
    const seen=new Set();for(const update of result.updates){const wanted=changes.find(c=>c.sku===update.sku);if(!wanted||seen.has(update.sku)||!Number.isFinite(update.price)||update.price<0)throw new Error('正能量补价回读SKU或价格无效');seen.add(update.sku);
     if(!update.adopted&&(update.price!==wanted.price||update.comment!==priceComment({price:wanted.price,otherPrices:wanted.otherPrices,comment:update.previousComment})))throw new Error('正能量补价回读与计划价格或备注不一致');}
    this.store.tx(()=>{
     const current=this.store.db.prepare("SELECT * FROM plans WHERE id=? AND state='confirmed' AND receipt=?").get(plan.id,plan.receipt);if(!current)throw new Error('补价时本地单据状态发生变化');
     const data=JSON.parse(current.data);
     for(const update of result.updates){const row=data.rows.find(r=>r.sku===update.sku);if(!row||row.price!=null)throw new Error('本地客户接受价已被其他操作更新，请核实');row.price=update.price;row.comment=update.comment;row.priceSyncedAt=new Date().toISOString();row.priceSource=update.adopted?'正能量已有人工价格':'订单备注补价';}
     data.text=data.rows.length?this.toText(data.rows):data.text;data.lastPriceSync=new Date().toISOString();
     this.store.db.prepare('UPDATE plans SET data=? WHERE id=?').run(JSON.stringify(data),plan.id);
     this.store.audit('执行程序','已回读正能量补价',{receipt:plan.receipt,updates:result.updates.map(r=>({sku:r.sku,price:r.price,adopted:Boolean(r.adopted)})),protectedUnchanged:true});
    });
    job.updated+=result.updates.length;job.results.push({receipt:plan.receipt,updated:result.updates.length});job.state='running';delete job.currentReceipt;this.save(job);
   }
   job.state='completed';this.save(job);
   if(job.updated)await this.send(job,'正能量客户接受价已补充',[job.updated+'条客户接受价已核实。',...job.results.map(r=>r.receipt+'：'+r.updated+'条。'),'供应商报价、数量及其他字段已核对保持一致。']);
  }catch(error){job.state=job.state==='saving'&&!error.safeToRetry?'check_receipt':'failed';job.error=error.message;this.save(job);this.store.audit('执行程序','客户接受价补充异常',{id:job.id,receipt:job.currentReceipt,error:job.error});
   if(!this.jobs().some(j=>j.id!==job.id&&j.error===job.error&&j.notice?.state==='sent'))await this.send(job,'采购流程需要处理',['客户接受价补充：'+job.error,'原采购需求和数量记录保留。']);
  }finally{this.active=false;}
 }
 async send(job,title,lines){try{job.notice=await this.notify(title,lines,{config:this.configReader().dingtalk||{}});}catch(error){job.notice={state:'failed',message:error.message};}this.save(job);}
 toText(rows){return toTSV(rows);}
}
