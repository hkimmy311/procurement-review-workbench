import http from 'node:http';
import {readFileSync,writeFileSync,mkdirSync,existsSync,openSync,closeSync,unlinkSync} from 'node:fs';
import {ROOT,readConfig} from './core/settings.mjs';
import {fileURLToPath} from 'node:url';
import {join,dirname} from 'node:path';
import {networkInterfaces} from 'node:os';
import {Store} from './core/store.mjs';
import {GeminiService} from './ai/gemini.mjs';
import {Workflow} from './core/workflow.mjs';
import {batchReconciliation,reconciliationDetail,compareZnl} from './core/reconciliation.mjs';
import {parseTSV,dayKey} from './core/domain.mjs';
const root=ROOT;
const config=readConfig();
// Local preview needs no key. LAN mode requires a deliberately configured shared key.
const host=config.accessKey?config.host||'0.0.0.0':'127.0.0.1',port=config.port||3210;
mkdirSync(join(root,'data'),{recursive:true});
const lockFile=join(root,'data','server.lock');
if(existsSync(lockFile)){
 let alive=false;
 try{const owner=JSON.parse(readFileSync(lockFile,'utf8'));process.kill(owner.pid,0);alive=true;}catch{}
 if(alive){console.log('采购审核服务已经运行');process.exit(0);}
 unlinkSync(lockFile);
}
const lock=openSync(lockFile,'wx');writeFileSync(lock,JSON.stringify({pid:process.pid}));closeSync(lock);
process.on('exit',()=>{try{unlinkSync(lockFile);}catch{}});
const store=new Store(join(root,'data','procurement.sqlite'));
store.repriceCached();
const gemini = new GeminiService(store);
const workflow=new Workflow(store,gemini);
const files={'/':'index.html','/app.js':'app.js','/style.css':'style.css'};
const send=(res,status,value)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(value));};
const server=http.createServer(async(req,res)=>{try{
 res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','no-referrer');res.setHeader('X-Frame-Options','DENY');
 res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' https: http:; connect-src 'self'; frame-ancestors 'none'");
 const url=new URL(req.url,'http://localhost');
 if(req.method==='GET'&&url.pathname==='/review-state.mjs'){res.writeHead(200,{'Content-Type':'text/javascript; charset=utf-8','Cache-Control':'no-store'});return res.end(readFileSync(join(root,'app/core/review-state.mjs')));}
 if(req.method==='GET'&&url.pathname==='/domain.mjs'){res.writeHead(200,{'Content-Type':'text/javascript; charset=utf-8','Cache-Control':'no-store'});return res.end(readFileSync(join(root,'app/core/domain.mjs')));}
 if(req.method==='GET'&&url.pathname==='/reconciliation-state.mjs'){res.writeHead(200,{'Content-Type':'text/javascript; charset=utf-8','Cache-Control':'no-store'});return res.end(readFileSync(join(root,'app/core/reconciliation-state.mjs')));}
 if(req.method==='GET'&&files[url.pathname]){res.writeHead(200,{'Content-Type':url.pathname.endsWith('.js')?'text/javascript; charset=utf-8':url.pathname.endsWith('.css')?'text/css; charset=utf-8':'text/html; charset=utf-8'});return res.end(readFileSync(join(root,'web',files[url.pathname])));}
 if(!url.pathname.startsWith('/api/'))return send(res,404,{error:'不存在'});
 const localRequest=['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress)&&['127.0.0.1','localhost','[::1]'].some(name=>req.headers.host===name+':'+port);
 if(config.accessKey&&!localRequest&&req.headers['x-access-key']!==config.accessKey)return send(res,401,{error:'请填写内网访问口令后刷新'});
 if(req.method==='GET'){
  if(url.pathname==='/api/health')return send(res,200,{service:'zb-procurement',ok:true});
  if(url.pathname==='/api/ai')return send(res,200,gemini.status());
  if(url.pathname==='/api/workflow')return send(res,200,workflow.status());
  if(url.pathname==='/api/price-sync')return send(res,200,workflow.priceSync.status());
  if(url.pathname==='/api/plans'){const day=url.searchParams.get('day')||dayKey();if(!/^\d{4}-\d{2}-\d{2}$/.test(day))throw new Error('单据日期格式无效');return send(res,200,store.plans(day));}
  if(url.pathname==='/api/plan'){const p=store.db.prepare('SELECT * FROM plans WHERE id=?').get(url.searchParams.get('id'));return p?send(res,200,{...p,data:JSON.parse(p.data)}):send(res,404,{error:'草稿不存在'});}
  if(url.pathname==='/api/reconcile')return send(res,200,batchReconciliation(store,Number(url.searchParams.get('batch'))));
  if(url.pathname==='/api/reconcile/detail')return send(res,200,reconciliationDetail(store,Number(url.searchParams.get('batch')),url.searchParams.get('sku')));
  if(url.pathname==='/api/routing/queue')return send(res,200,store.queue());
  if(url.pathname==='/api/state'){
   const ai=gemini.status();
   return send(res,200,{today:dayKey(),batches:store.batches(),plans:store.plans(),routingQueue:store.queue(store.batches()[0]?.id),gemini:ai,workflow:workflow.status(),status:{saihe:'本机程序采集',znl:'按审核结果执行',ai:ai.enabled&&ai.configured?ai.model:'待配置',schedule:workflow.status().enabled?'每天 09:30、12:00':'待启用',lan:host!=='127.0.0.1'}});
  }
  if(url.pathname==='/api/items')return send(res,200,url.searchParams.get('batch')==='all'?store.latestItems():store.items(Number(url.searchParams.get('batch'))));
  if(url.pathname==='/api/buyers')return send(res,200,store.buyers(url.searchParams.get('batch')||'all'));
  if(url.pathname==='/api/logs')return send(res,200,store.logs(url.searchParams.get('detail')==='1'));
 }
 if(req.method!=='POST')return send(res,405,{error:'不支持的方法'});
 const origin=req.headers.origin;if(origin&&new URL(origin).host!==req.headers.host)return send(res,403,{error:'拒绝跨站请求'});
 if(!String(req.headers['content-type']).startsWith('application/json'))return send(res,415,{error:'需要JSON内容'});
 let chunks=[],length=0;for await(const chunk of req){length+=chunk.length;if(length>5*1024*1024)throw new Error('粘贴内容超过5MB，请分批处理');chunks.push(chunk);}
 const body=JSON.parse(Buffer.concat(chunks).toString('utf8'));const actor=String(body.actor??'').trim();if(!actor||actor.length>50)throw new Error('请先填写审核人姓名（50字以内）');
 if(['/api/import','/api/orders','/api/review','/api/routing/select','/api/routing/confirm','/api/prepare','/api/ai/start'].includes(url.pathname))workflow.assertEditable();
 if(url.pathname==='/api/import'||url.pathname==='/api/orders'){
  const parsed=parseTSV(body.text);const required=url.pathname==='/api/import'?['产品名称','客户单需求']:['发货产品SKU','订单备注'];for(const h of required)if(!parsed.headers.includes(h))throw new Error(`缺少表头：${h}`);
  if(url.pathname==='/api/import'&&!parsed.headers.some(h=>h.toLowerCase()==='系统sku'))throw new Error('缺少表头：系统SKU');
  return send(res,200,url.pathname==='/api/import'?store.import(parsed.rows,actor):store.importOrders(parsed.rows,actor));
 }
 if(url.pathname==='/api/review')return send(res,200,store.review(Number(body.id),Number(body.version),body.patch,actor));
 if(url.pathname==='/api/workflow/start')return send(res,202,workflow.start(actor,new Date(),{refresh:body.refresh===true}));
 if(url.pathname==='/api/workflow/continue')return send(res,202,workflow.continue(body.id,actor,body.versions,{manualImport:true,confirmedOnly:body.confirmedOnly===true}));
 if(url.pathname==='/api/price-sync/start')return send(res,202,workflow.priceSync.request());
 if(url.pathname==='/api/reconcile/znl'||url.pathname==='/api/reconcile/plan'){
  const plan=store.plans(body.day||dayKey()).find(p=>p.id===body.planId&&(p.state==='confirmed'||url.pathname==='/api/reconcile/plan'&&p.state==='prepared'));
  if(!plan)throw new Error('请选择已经登记成功的正能量需求单');
  const related=plan.receipt&&url.pathname==='/api/reconcile/znl'
   ?store.plans(plan.day).filter(p=>p.state==='confirmed'&&p.receipt===plan.receipt):[plan];
  const result=compareZnl({data:{rows:related.flatMap(p=>p.data.rows)}},body.text);
  store.audit(actor,'正能量逐行核对',{planId:plan.id,receipt:plan.receipt,phase:body.phase,...result});
  return send(res,200,result);
 }
 if(url.pathname==='/api/routing/select')return send(res,200,store.selectRouting(Number(body.batch),Number(body.id),Number(body.version),body.choice,actor));
 if(url.pathname==='/api/routing/confirm')return send(res,200,store.confirmRouting(Number(body.batch),body.versions,actor));
 if(url.pathname==='/api/routing/receipt')return send(res,200,store.recordTransfer(Number(body.batch),body.rows,actor));
 if(url.pathname==='/api/ai/start'){
  const job=gemini.start(Number(body.batch),actor,{force:body.force===true});workflow.resumeAnalysis(Number(body.batch),actor);return send(res,202,job);
 }
 if(url.pathname==='/api/ai/cancel')return send(res,200,gemini.cancel(actor));
 if(url.pathname==='/api/prepare')return send(res,200,store.prepare(actor));
 if(url.pathname==='/api/manual-done'){
  const run=workflow.runs().find(r=>r.planId===body.id&&r.state==='manual_import');
  if(!run)throw new Error('请选择等待手工录入的草稿');
  return send(res,200,workflow.finishPlan(body.id,'confirmed','',actor,true));
 }
 if(url.pathname==='/api/finish')return send(res,200,workflow.finishPlan(body.id,body.state,body.receipt,actor));
 return send(res,404,{error:'不存在'});
 }catch(e){send(res,400,{error:e.message});}});
server.listen(port,host,()=>{workflow.startTimer();console.log(`采购审核站：http://127.0.0.1:${port}`);if(host==='0.0.0.0')for(const n of Object.values(networkInterfaces()).flat().filter(x=>x.family==='IPv4'&&!x.internal))console.log(`内网地址：http://${n.address}:${port}`);});
server.on('error',e=>{console.error(e.message);process.exitCode=1;});
for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>{workflow.stop();server.close(()=>{store.close();process.exit();});});
