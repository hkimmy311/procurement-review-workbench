import {createHash, randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {aiConfig,readPrompt} from '../core/settings.mjs';
import {feedbackPriority} from '../core/review-state.mjs';

export const CATEGORIES=['component','module','development_board','sensor','connector','accessory','finished_product','cable','tool','uncertain'];
const RULES={component:'keep',module:'keep',development_board:'keep',sensor:'keep',connector:'keep',finished_product:'transfer',cable:'transfer',tool:'transfer',uncertain:'unknown'};
export const resultSchema={type:'object',properties:{results:{type:'array',items:{type:'object',properties:{id:{type:'integer'},category:{type:'string',enum:CATEGORIES},suggestion:{type:'string',enum:['keep','transfer','unknown']},confidence:{type:'number'},reason:{type:'string'},needsReview:{type:'boolean'}},required:['id','category','suggestion','confidence','reason','needsReview'],additionalProperties:false}}},required:['results'],additionalProperties:false};

export function validateResults(value,products,threshold=0.85){
 if(!value||!Array.isArray(value.results)||value.results.length!==products.length)throw new Error('AI 返回数量不完整，本小批结果未保存');
 const expected=new Set(products.map(p=>p.id)),seen=new Set();
 return value.results.map(r=>{
  if(!r||!Number.isInteger(r.id)||!expected.has(r.id)||seen.has(r.id))throw new Error('AI 返回未知或重复的产品编号，本小批结果未保存');
  seen.add(r.id);
  if(!CATEGORIES.includes(r.category)||!['keep','transfer','unknown'].includes(r.suggestion)||typeof r.confidence!=='number'||!Number.isFinite(r.confidence)||r.confidence<0||r.confidence>1||typeof r.reason!=='string'||!r.reason.trim()||r.reason.length>800||typeof r.needsReview!=='boolean')throw new Error('AI 返回字段不符合约定，本小批结果未保存');
  const conflict=RULES[r.category]&&RULES[r.category]!==r.suggestion;
  const needsReview=Boolean(conflict||r.needsReview||r.confidence<threshold||r.suggestion==='unknown');
  if(conflict)r={...r,reason:'类别与建议不一致，请人工核对。'+r.reason};
  return {id:r.id,category:r.category,suggestion:needsReview?'unknown':r.suggestion,proposedSuggestion:r.suggestion,confidence:r.confidence,reason:r.reason.trim(),needsReview};
 });
}
export function makeRequest(products,feedback,prompt){
 // Whitelist the outbound fields. Never include order notes, prices, identities or image URLs.
 return {systemInstruction:{parts:[{text:prompt}]},contents:[{role:'user',parts:[{text:JSON.stringify({products:products.map(p=>({id:p.id,name:p.name})),humanFeedback:feedback.map(f=>({name:f.name,decision:f.decision}))})}]}],generationConfig:{responseMimeType:'application/json',responseJsonSchema:{...resultSchema,properties:{results:{...resultSchema.properties.results,minItems:products.length,maxItems:products.length}}},maxOutputTokens:8192}};
}
class GeminiError extends Error{constructor(message,status=0){super(message);this.status=status;}}
export async function classifyBatch(products,feedback,config,prompt,{fetchFn=fetch}={}){
 let response;
 try{response=await fetchFn(`https://generativelanguage.googleapis.com/v1beta/models/${config.model}:generateContent`,{method:'POST',headers:{'Content-Type':'application/json','x-goog-api-key':config.key},body:JSON.stringify(makeRequest(products,feedback,prompt)),signal:AbortSignal.timeout(60000),redirect:'error'});}
 catch(e){throw new GeminiError(e.name==='TimeoutError'?'Gemini 请求超过60秒，请稍后重试':'无法连接 Gemini，请检查本机网络/代理后重试');}
 if(!response.ok){const messages={400:'请求参数或密钥无效，请检查模型和密钥',401:'密钥验证失败',403:'密钥权限或地区访问受限',404:'当前账号无法使用所配置模型，请修改模型名称',429:'额度或速率受限；请检查 Google AI Studio 配额',500:'Gemini 服务暂时不可用',503:'Gemini 服务繁忙'};throw new GeminiError(`Gemini HTTP ${response.status}：${messages[response.status]||'请求失败'}`,response.status);}
 let data;try{data=await response.json();}catch{throw new GeminiError('Gemini 返回了非JSON响应');}
 const candidate=data.candidates?.[0];
 if(candidate?.finishReason!=='STOP')throw new GeminiError('Gemini 未完整返回分类结果（可能被截断或拦截），本小批未保存');
 const text=(candidate.content?.parts??[]).filter(p=>!p.thought).map(p=>p.text??'').join('');
 let parsed;try{parsed=JSON.parse(text);}catch{throw new GeminiError('Gemini 分类结果不是有效JSON，本小批未保存');}
 return {results:validateResults(parsed,products,config.confidenceThreshold),usage:{inputTokens:data.usageMetadata?.promptTokenCount??0,outputTokens:data.usageMetadata?.candidatesTokenCount??0}};
}

export class GeminiService{
 constructor(store,{configReader=aiConfig,promptReader=readPrompt,fetchFn=fetch,sleep=delay}={}){
  this.store=store;this.configReader=configReader;this.promptReader=promptReader;this.fetchFn=fetchFn;this.sleep=sleep;this.active=null;this.abortDelay=null;
  store.db.exec(`CREATE TABLE IF NOT EXISTS ai_jobs(id TEXT PRIMARY KEY,batch_id INTEGER,state TEXT,data TEXT,created TEXT);`);
  for(const job of this.jobs().filter(j=>j.state==='running'))this.save({...job,state:'interrupted',error:'服务重启，已保存的结果仍保留；点击继续分析未完成项'});
 }
 jobs(){return this.store.db.prepare('SELECT * FROM ai_jobs ORDER BY created DESC LIMIT 20').all().map(j=>({...JSON.parse(j.data),id:j.id,batchId:j.batch_id,state:j.state,created:j.created}));}
 save(job){const {id,batchId,state,created,...data}=job;this.store.db.prepare('INSERT INTO ai_jobs(id,batch_id,state,data,created) VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET state=excluded.state,data=excluded.data').run(id,batchId,state,JSON.stringify(data),created);}
 status(){const c=this.configReader();return {provider:'Gemini',configured:Boolean(c.key),enabled:c.enabled,model:c.model,fallbackModel:c.fallbackModel,batchSize:c.batchSize,confidenceThreshold:c.confidenceThreshold,feedbackLimit:c.feedbackLimit,active:this.active,jobs:this.jobs()};}
 start(batchId,actor,{force=false}={}){
  if(this.active)throw new Error('已有分析任务运行中，请等待或取消后重试');
  const c=this.configReader();if(!c.enabled)throw new Error('Gemini 已在本机配置中停用');if(!c.key)throw new Error('请先在项目 gemini.key.txt 中填写密钥并保存');
  const prompt=this.promptReader().trim();if(!prompt||prompt.length>30000)throw new Error('提示词为空或超过30000字');
  const promptHash=createHash('sha256').update(prompt).digest('hex');
  const items=this.store.items(batchId).filter(r=>r.name&&r.decision==='pending'&&(force||!r.ai||r.ai.promptHash!==promptHash||![c.model,c.fallbackModel].includes(r.ai.model)));
  if(!items.length)throw new Error('没有尚需分析的待审核条目；修改提示词或选择重新分析后再试');
  const feedback=this.feedback(c.feedbackLimit);
  const job={id:randomUUID(),batchId,state:'running',created:new Date().toISOString(),total:items.length,completed:0,applied:0,skipped:0,calls:0,inputTokens:0,outputTokens:0,model:c.model,promptHash,feedbackCount:feedback.length,error:'',actor};
  this.active=job.id;this.save(job);this.store.audit(actor,'开始Gemini分析',{jobId:job.id,batchId,total:job.total,model:c.model,promptHash,feedbackCount:feedback.length});
  this.running=this.run(job,items,feedback,c,prompt).finally(()=>{this.active=null;this.abortDelay=null;});
  return job;
 }
 feedback(limit){if(!limit)return [];const examples=[],seen=new Set();for(const row of this.store.db.prepare('SELECT data FROM items ORDER BY id DESC LIMIT 1000').all()){const r=JSON.parse(row.data);if(!r.reviewer||!r.name||!['keep','transfer'].includes(r.decision)||seen.has(r.name))continue;seen.add(r.name);examples.push(r);}return examples.sort((a,b)=>feedbackPriority(b)-feedbackPriority(a)).slice(0,limit).map(r=>({name:r.name,decision:r.decision}));}
 cancel(actor){if(!this.active)throw new Error('当前没有运行中的分析');this.cancelled=this.active;this.abortDelay?.abort();this.store.audit(actor,'请求停止Gemini分析',{jobId:this.active});return {ok:true};}
 async run(job,items,feedback,c,prompt){
  try{
   let model=c.model;
   let lastStart=0;
   let size=c.batchSize;
   chunks: for(let offset=0;offset<items.length;){
    if(this.cancelled===job.id)break;
    const pause=Math.max(0,c.minIntervalMs-(Date.now()-lastStart));
    if(pause){this.abortDelay=new AbortController();try{await this.sleep(pause,undefined,{signal:this.abortDelay.signal});}catch{if(this.cancelled===job.id)break;throw new Error('等待被中断');}}
    if(this.cancelled===job.id)break;
    const chunk=items.slice(offset,offset+size);lastStart=Date.now();job.calls++;this.save(job);
    // Only transient server failures retry; quota/authentication failures stop immediately.
    let output;
    for(let attempt=0;attempt<3;attempt++){
     try{output=await classifyBatch(chunk,feedback,{...c,model},prompt,{fetchFn:this.fetchFn});break;}
     catch(error){
      if(error.status===429 && c.fallbackModel && model!==c.fallbackModel){
       model=c.fallbackModel;job.model=model;job.calls++;this.save(job);
       this.store.audit(job.actor,'Gemini切换备用模型',{jobId:job.id,model});
       attempt=-1;continue;
      }
      if(error.message.includes('返回数量不完整') && chunk.length>1){size=Math.ceil(chunk.length/2);continue chunks;}
      if(![500,503].includes(error.status)||attempt===2)throw error;
      this.store.audit(job.actor,'Gemini临时故障重试',{jobId:job.id,status:error.status,retry:attempt+1});
      this.abortDelay=new AbortController();
      try{await this.sleep(Math.max(c.minIntervalMs,20000*(attempt+1)),undefined,{signal:this.abortDelay.signal});}
      catch(waitError){if(this.cancelled===job.id)break;throw waitError;}
      if(this.cancelled===job.id)break;
      job.calls++;this.save(job);
     }
    }
    if(this.cancelled===job.id)break;
    this.store.tx(()=>{
     for(const result of output.results){const original=chunk.find(r=>r.id===result.id),current=this.store.db.prepare('SELECT data,version FROM items WHERE id=?').get(result.id);if(!current||current.version!==original.version||JSON.parse(current.data).decision!=='pending'){job.skipped++;continue;}
      const r=JSON.parse(current.data);r.ai={...result,provider:'Gemini',model,promptHash:job.promptHash,analysedAt:new Date().toISOString()};r.suggestion=result.suggestion;r.reason=result.reason;
      this.store.db.prepare('UPDATE items SET data=?,version=version+1 WHERE id=?').run(JSON.stringify(r),result.id);job.applied++;
     }
     offset+=chunk.length;job.completed+=chunk.length;job.inputTokens+=output.usage.inputTokens;job.outputTokens+=output.usage.outputTokens;this.save(job);
    });
   }
   job.state=this.cancelled===job.id?'cancelled':'completed';
  }catch(e){job.state='failed';job.error=e.message;}
  this.save(job);this.store.audit(job.actor,'Gemini分析结束',{jobId:job.id,state:job.state,applied:job.applied,skipped:job.skipped,error:job.error});
 }
}
