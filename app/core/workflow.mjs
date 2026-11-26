import {randomUUID} from 'node:crypto';
import {readConfig} from './settings.mjs';
import {nativeStage} from './native-stage.mjs';
import {PriceSync} from './price-sync.mjs';
import {dayKey} from './domain.mjs';
import {notifyRobot} from '../notifications/dingtalk.mjs';
import {compareZnl} from './reconciliation.mjs';

export function beijingSlot(now=new Date()){
 const parts=Object.fromEntries(new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(now).map(p=>[p.type,p.value]));
 if(Number(parts.hour)*60+Number(parts.minute)<9*60+30)return null;
 return {day:dayKey(now),slot:Number(parts.hour)>=12?'12:00':'09:30'};
}
function noticeKey(run,title){return title==='采购流程需要处理'?'exception:'+run.state+':'+(run.error||''):(run.batchId||'collect')+':'+(title==='采购员修改已核实'?'buyer':run.state+(run.state==='completed'?':'+(run.planId||'empty'):''));}
export class Workflow{
 constructor(store,gemini,{runStage,configReader=readConfig,notify=notifyRobot}={}){
  this.store=store;this.gemini=gemini;this.stage=runStage||nativeStage;this.configReader=configReader;this.notify=notify;this.active=false;this.timer=null;
  this.priceSync=new PriceSync(store,{runStage:this.stage,configReader,notify});
  store.db.exec('CREATE TABLE IF NOT EXISTS workflow_runs(id TEXT PRIMARY KEY,day TEXT NOT NULL,slot TEXT NOT NULL,state TEXT NOT NULL,batch_id INTEGER,data TEXT NOT NULL,created TEXT NOT NULL,UNIQUE(day,slot));');
  for(const run of this.runs().filter(r=>['collecting','orders','executing','saving'].includes(r.state))){
   this.save({...run,failedStage:run.state,state:run.state==='saving'?'check_receipt':'interrupted',error:'服务重启，请核实上次执行状态后继续'});
  }
  for(const run of this.runs().filter(r=>['failed','check_receipt'].includes(r.state)&&r.error)){
   const old=run.notices?.[(run.batchId||'collect')+':'+run.state];
   if(old?.state==='sent'&&!run.notices[noticeKey(run,'采购流程需要处理')]){run.notices[noticeKey(run,'采购流程需要处理')]=old;this.save(run);}
  }
 }
 runs(){return this.store.db.prepare('SELECT * FROM workflow_runs ORDER BY created DESC LIMIT 30').all().map(r=>({...JSON.parse(r.data),id:r.id,day:r.day,slot:r.slot,state:r.state,batchId:r.batch_id,created:r.created}));}
 save(run){const {id,day,slot,state,batchId,created,...data}=run;this.store.db.prepare('INSERT INTO workflow_runs(id,day,slot,state,batch_id,data,created) VALUES(?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET state=excluded.state,batch_id=excluded.batch_id,data=excluded.data').run(id,day,slot,state,batchId??null,JSON.stringify(data),created);}
 status(){const config=this.configReader();return {active:this.active||this.priceSync.active,runs:this.runs(),priceSync:this.priceSync.status(),enabled:config.schedule?.enabled===true,notificationsConfigured:Boolean(config.dingtalk?.webhook)};}
 assertEditable(){if(this.runs().some(run=>['queued_execute','executing','saving'].includes(run.state)))throw new Error('批次已提交执行，审核资料暂时锁定，请等执行完成后再修改');}
 resumeAnalysis(batchId,actor){
  const run=this.runs().find(r=>r.batchId===batchId&&r.state==='failed'&&!r.planId&&!r.reviewedAt&&(r.failedStage==='classifying'||r.error?.startsWith('Gemini分析未完成')));
  if(!run)return;
  run.state='classifying';run.error='';run.notice=null;this.save(run);this.store.audit(actor,'续跑未完成AI分析',{id:run.id,batchId});
 }
 start(actor,now=new Date(),{refresh=false,retry=true}={}){
  const time=beijingSlot(now)||{day:dayKey(now),slot:'09:30'};
  const old=this.runs().find(r=>r.day===time.day&&r.slot===time.slot);
  if(old){
   if(refresh){
    const completed=old.state==='completed';
    if(this.active||this.priceSync.active||this.gemini.active||(!completed&&(old.planId||old.reviewedAt))||!['completed','awaiting_review','failed','interrupted'].includes(old.state))throw new Error('当前任务已进入执行或已有未决单据，不能重新拉取覆盖，请先核对执行结果');
    if(completed){
     old.previousCaptures=[...(old.previousCaptures||[]),{batchId:old.batchId,planId:old.planId,receipt:old.receipt,externalName:old.externalName,imported:old.imported,reviewedAt:old.reviewedAt,refreshedAt:now.toISOString()}];
     for(const key of ['planId','receipt','externalName','imported','reviewedAt','supplement','failedStage','orders','collection','count'])delete old[key];
    }
    old.state='queued_collect';old.error='';old.notice=null;this.save(old);this.store.audit(actor,'重新采集本时段',{id:old.id,previousBatchId:old.batchId});
    return old;
   }
   if(retry&&['failed','interrupted'].includes(old.state)&&!old.reviewedAt&&!old.planId){old.state=old.failedStage==='orders'&&old.batchId?'queued_orders':'queued_collect';old.error='';this.save(old);}
   return old;
  }
  for(const previous of this.runs().filter(r=>r.day===time.day&&r.state==='awaiting_review')){
   this.save({...previous,state:'superseded',error:'未审核产品随下一批重新核对'});
  }
  const run={id:randomUUID(),...time,state:'queued_collect',batchId:null,created:now.toISOString(),actor,error:'',notice:null};
  this.save(run);this.store.audit(actor,'创建定时批次',{id:run.id,...time});return run;
 }
 continue(id,actor,versions,{confirmedOnly=false,manualImport=false}={}){
  if(this.active||this.priceSync.active)throw new Error('程序正在执行，请等待当前步骤完成');
  const run=this.runs().find(r=>r.id===id);
  if(!run)throw new Error('未找到采集任务');
  if(this.store.plans(run.day).some(p=>p.state==='prepared'&&p.data.batchId!==run.batchId))throw new Error('上一批草稿请选择点击录入正能量完毕或者撤销未使用的草稿');
  if(run.state==='completed'){
   if(this.store.batches()[0]?.id!==run.batchId)throw new Error('已有更新的采集批次，请使用最新批次');
   if(!this.store.queue(run.batchId)?.ready)return run;
   run.supplement=true;
   run.previousReceipts=[...(run.previousReceipts||[]),run.receipt].filter(Boolean);
   delete run.planId;delete run.receipt;delete run.imported;
  }
  if(run.state==='check_receipt')throw new Error('上次保存结果待查单，请先核实实际单据，避免重复建单');
  if(!['awaiting_review','failed','interrupted','completed'].includes(run.state)||!run.batchId)throw new Error('当前批次尚不能继续');
  if(run.state!=='awaiting_review'&&!run.reviewedAt)throw new Error('采集或分析尚未完成，请点击立即采集重试');
  this.store.confirmRouting(run.batchId,versions,actor,{confirmedOnly:run.supplement||confirmedOnly,sourceDay:run.supplement?run.day:undefined});
  run.manualImport=manualImport;run.state='queued_execute';run.error='';run.actor=actor;run.reviewedAt=new Date().toISOString();this.save(run);
  this.store.audit(actor,confirmedOnly?'已审核需求继续执行':'审核完成继续执行',{id,batchId:run.batchId,confirmedOnly});
  return run;
 }
 startTimer(){if(this.timer)return;this.timer=setInterval(()=>this.tick().catch(()=>{}),15000);this.timer.unref();setTimeout(()=>this.tick().catch(()=>{}),2000).unref();}
 stop(){clearInterval(this.timer);}
 finishPlan(id,state,receipt,actor,manualDone=false){
  const run=this.runs().find(r=>r.planId===id);
  if(run&&['queued_execute','executing','saving'].includes(run.state))throw new Error('正能量正在执行保存，请等待结果后查单，暂不能撤销或登记');
  const result=this.store.finish(id,state,receipt,actor,manualDone);
  if(run){
   if(state==='confirmed'){
    run.state='completed';run.receipt=String(receipt).trim();
    run.imported=this.store.plans(run.day).find(p=>p.id===id).data.rows.length;
   }else{
    run.state='awaiting_review';delete run.planId;delete run.reviewedAt;
   }
   run.error='';this.save(run);
   this.store.audit(actor,'解除查单待核实状态',{runId:run.id,planId:id,state,receipt});
  }
  return result;
 }
 async announce(run,title,lines){
  if(!['请审核采购需求','采购员修改已核实','采购流程需要处理','采购批次已执行'].includes(title))return;
  const key=noticeKey(run,title);
  run.notices??={};
  if(run.notices[key]?.state==='sent')return;
  try{run.notice=await this.notify(title,lines,{config:this.configReader().dingtalk||{}});}
  catch(e){run.notice={state:'failed',message:e.message};}
  run.notices[key]=run.notice;
  this.save(run);
 }
 async tick(){
  if(this.active||this.priceSync.active)return;
  const config=this.configReader();
  if(config.schedule?.enabled&&(!config.schedule.notBeforeDay||dayKey()>=config.schedule.notBeforeDay)){const time=beijingSlot();if(time)this.start('定时程序',new Date(),{retry:false});}
  if(this.gemini.active)return;
  let run=this.runs().find(r=>r.state==='queued_execute')||this.runs().find(r=>['queued_collect','queued_orders','classifying'].includes(r.state));
  if(!run){await this.priceSync.tick();return;}
  this.active=true;
  try{
   if(run.state==='queued_collect'){
    run.state='collecting';this.save(run);
    const collected=await this.stage('collect',{runId:run.id});
    if(!Array.isArray(collected.rows))throw new Error('采集结果缺少完整需求列表');
    const batch=this.store.import(collected.rows,'定时采集',run.day,{newCapture:true});
    this.store.db.prepare("UPDATE batches SET source='程序采集' WHERE id=?").run(batch.id);
    run.batchId=batch.id;run.count=collected.rows.length;run.collection=collected.meta;run.state='queued_orders';this.save(run);
   }
   if(run.state==='queued_orders'){
    run.state='orders';this.save(run);
    const orders=await this.stage('orders',{runId:run.id,batchId:run.batchId});
    if(!Array.isArray(orders.rows))throw new Error('订单报告解析缺少数据，请重试采集');
    this.store.replaceOrders(orders.rows,run.batchId,'定时采集');
    run.orders=orders.meta;
    run.state='classifying';this.save(run);
    const pending=this.store.items(run.batchId).filter(r=>r.name&&r.decision==='pending');
    if(pending.length){try{this.gemini.start(run.batchId,'定时采集');}catch(e){if(!e.message.includes('没有尚需分析'))throw e;}}
   }
   if(run.state==='classifying'){
    if(this.gemini.active)return;
    const job=this.gemini.jobs().find(j=>j.batchId===run.batchId);
    if(job&&job.state!=='completed')throw new Error('Gemini分析未完成 '+job.error);
    run.state='awaiting_review';this.save(run);
    const items=this.store.items(run.batchId);
    if(items.some(r=>r.name&&r.decision==='pending'))await this.announce(run,'请审核采购需求',[
     run.day+' '+run.slot+' 批次，需要拉取 '+(run.collection?.displayedSkuCount??'未知')+' / 已拉取 '+items.length+' 个SKU',
     '待审核 '+items.filter(r=>r.name&&r.decision==='pending').length+' 条，审核完成 '+items.filter(r=>r.name&&['keep','transfer'].includes(r.decision)).length+' 条，空名称跳过 '+items.filter(r=>!r.name).length+' 条。',
    ]);
    else {
     this.store.confirmRouting(run.batchId,items.map(({id,version})=>({id,version})),'沿用同日审核',{confirmedOnly:true});
     run.manualImport=true;run.state='queued_execute';run.reviewedAt=new Date().toISOString();this.save(run);
    }
   }
   if(run.state==='queued_execute'){
    run.state='executing';this.save(run);
    const historical=run.day!==dayKey();
    if(historical&&this.store.queue(run.batchId)?.transfer.length)throw new Error('历史批次还有未执行采购员变更，请重新采集今天的需求后审核');
    const transferred=historical?{verified:[]}:await this.stage('transfer',{runId:run.id,batchId:run.batchId});
    if(transferred.verified?.length)this.store.recordTransfer(run.batchId,transferred.verified,'执行程序');
    const queue=this.store.queue(run.batchId);
    if(queue?.transfer.length)throw new Error('仍有采购员变更未核实，暂缓建单');
    const rows=this.store.items(run.batchId);
    const verifiedSkus=new Set((transferred.verified||[]).map(r=>r.sku));
    const changed=rows.filter(r=>verifiedSkus.has(r.sku)&&r.transferState==='executed');
    if(changed.length)await this.announce(run,'采购员修改已核实',[
     run.day+' '+run.slot+' 批次',
     '采集 '+rows.length+' 个SKU：待审核 '+rows.filter(r=>r.name&&r.decision==='pending').length+' · 保留 '+rows.filter(r=>r.decision==='keep').length+' · 转采购 '+rows.filter(r=>r.decision==='transfer').length+' · 空名称 '+rows.filter(r=>!r.name).length,
     '当天去重后可入单 '+queue.ready+' 个SKU；缺价或备注提示 '+rows.filter(r=>r.decision==="keep"&&r.priceIssue&&!r.priceChecked).length+'（允许空价入单）· 缺少包装数量 '+rows.filter(r=>r.decision==="keep"&&!r.unit).length+'。提示数不参与合计。',
     '采购员修改已核实：'+changed.length+' 个SKU已在赛盒改为郑景月3，并重新查询核实。',
     'SKU：'+changed.map(r=>r.sku).join('、')
    ]);
    if(queue?.ready){
     let plan=this.store.plans(run.day).find(p=>p.state==='prepared');
     if(plan&&plan.id!==run.planId)throw new Error('有上次未决正能量草稿，请先查单并登记');
     if(!plan)plan=this.store.prepare('执行程序',run.day);
     run.planId=plan.id;
     if(run.manualImport){
      run.state='manual_import';this.save(run);return;
     }
     run.state='saving';this.save(run);
     const result=await this.stage('znl',{runId:run.id,batchId:run.batchId,plan});
     if(!result.receipt||result.count!==plan.data.rows.length||result.verified!==true||!compareZnl(plan,result.actualText||'').passed)throw new Error('正能量保存逐行核对未通过，请先查单并核对实际数据');
     this.store.db.prepare('UPDATE plans SET data=? WHERE id=?').run(JSON.stringify({...plan.data,externalName:result.name||plan.name,verifiedAt:new Date().toISOString()}),plan.id);
     this.store.finish(plan.id,'confirmed',result.receipt,'执行程序');
     run.receipt=result.receipt;run.imported=result.count;
     run.externalName=result.name;
    }
    run.state='completed';this.save(run);
    await this.announce(run,'采购批次已执行',[
     run.day+' '+run.slot+' 批次执行完成。',
     run.receipt?'正能量需求单 '+run.receipt+'，'+run.imported+' 行。':'本批没有可入单的新增需求。',
     '缺价产品已允许空价入单；未审核或缺少型号、单位的产品留在审核台。'
    ]);
   }
  }catch(e){
   run.failedStage=run.state;
   run.state=run.state==='saving'&&!e.safeToRetry?'check_receipt':'failed';run.error=e.message.slice(0,600);this.save(run);
   this.store.audit('执行程序','任务异常',{id:run.id,state:run.state,error:run.error});
   await this.announce(run,'采购流程需要处理',[run.day+' '+run.slot,run.error,'[打开审核台]('+(config.dingtalk?.reviewUrl||'http://127.0.0.1:3210/')+')']);
  }finally{this.active=false;}
 }
}
