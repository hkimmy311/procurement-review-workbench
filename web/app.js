import {sortDemandRows,priceComment} from '/domain.mjs';
import {RECONCILIATION_REASONS,RECONCILIATION_LABELS,IMPORT_LABELS,filterReconciliationRows} from '/reconciliation-state.mjs';
import {REVIEW_CATEGORIES,reviewFacet,filterReviewRows,filterBuyerRows,needsFields} from '/review-state.mjs';
const $=id=>document.getElementById(id),esc=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let state={},items=[],buyerItems=[],editing=null,reconciliationReport=null;
const names={keep:'保留',transfer:'转郑景月3',pending:'待审核',unknown:'无法判断',skipped:'空名称跳过',prepared:'待核对',confirmed:'已登记成功',cancelled:'已撤销'};
$('actor').value=localStorage.getItem('actor')||'';
const accessKeySlot='procurement.accessKey';
$('key').value=sessionStorage.getItem(accessKeySlot)||'';
async function api(path,body){
 const key=$('key').value.trim();
 const response=await fetch('/api/'+path,{
  method:body?'POST':'GET',
  headers:{'Content-Type':'application/json','X-Access-Key':key},
  body:body?JSON.stringify({...body,actor:$('actor').value}):undefined
 });
 const data=await response.json();
 if(!response.ok){
  if(response.status===401&&sessionStorage.getItem(accessKeySlot)===key)sessionStorage.removeItem(accessKeySlot);
  throw new Error(data.error);
 }
 if($('key').value.trim()===key){
  if(key)sessionStorage.setItem(accessKeySlot,key);
  else sessionStorage.removeItem(accessKeySlot);
 }
 localStorage.setItem('actor',$('actor').value);
 return data;
}
function notice(text){$('notice').textContent=text;}
async function run(fn){try{notice('');await fn();}catch(e){notice(e.message);}}
function view(id){for(const x of ['review','buyers','import','plans','logs','reconcile'])$(x).hidden=x!==id;document.querySelectorAll('[data-view]').forEach(b=>b.classList.toggle('active',b.dataset.view===id));}
async function loadLogs(){
 const logs=await api('logs');
 $('logList').innerHTML=logs.map(l=>`<div class="log"><b>${esc(l.actor)} · ${esc(l.action)}</b><small> ${esc(new Date(l.created).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'}))}</small><details><summary>查看详情</summary><pre>${esc(JSON.stringify(l.data,null,2))}</pre></details></div>`).join('')||'暂无操作记录';
}
document.querySelectorAll('[data-view]').forEach(b=>b.onclick=()=>run(async()=>{view(b.dataset.view);if(b.dataset.view==='reconcile')await loadReconciliation();if(b.dataset.view==='logs')await loadLogs();if(b.dataset.view==='buyers')await loadBuyers();}));
function batchLabel(batch){return batch?new Date(batch.created).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hourCycle:'h23'})+' 拉取 · #'+batch.id:'';}
function workflowBusy(){return state.workflow?.runs?.some(r=>['queued_execute','executing','saving'].includes(r.state));}
async function refresh(select){
 state=await api('state');
 const selected=select??$('batch').value;
 $('batch').innerHTML='<option value="all">全部批次 · 每SKU最新记录</option>'+state.batches.map(b=>`<option value="${b.id}">${esc(batchLabel(b))}</option>`).join('');
 $('batch').value=selected==='all'?'all':state.batches.some(b=>String(b.id)===String(selected))?String(selected):String(state.batches[0]?.id||'all');
 items=state.batches.length?await api('items?batch='+$('batch').value):[];
 const planDay=state.batches.find(b=>String(b.id)===$('batch').value)?.day||state.batches[0]?.day||state.today;
 if(planDay!==state.today)state.plans=await api('plans?day='+encodeURIComponent(planDay));
 render();renderPlans();renderPriceSync();renderAi();renderWorkflow();
 if(!$('buyers').hidden)await loadBuyers();
 if(!$('reconcile').hidden)await loadReconciliation();
}
async function loadBuyers(){
 const selected=$('buyerBatch').value||'all';
 $('buyerBatch').innerHTML='<option value="all">全部批次 · 每SKU最新记录</option>'+state.batches.map(b=>'<option value="'+b.id+'">'+esc(batchLabel(b))+'</option>').join('');
 $('buyerBatch').value=selected==='all'||state.batches.some(b=>String(b.id)===selected)?selected:'all';
 buyerItems=await api('buyers?batch='+$('buyerBatch').value);renderBuyers();
}
function renderBuyers(){
 const all=filterBuyerRows(buyerItems);
 $('buyerSummary').textContent='审核确认转采购员 '+all.length+' 条 · 未在赛盒修改 '+all.filter(r=>r.transferState!=='executed').length+' 条 · 已在赛盒修改 '+all.filter(r=>r.transferState==='executed').length+' 条';
 $('buyerRows').innerHTML=filterBuyerRows(buyerItems,{status:$('buyerFilter').value,query:$('buyerSearch').value}).map(r=>'<tr><td>'+(r.image?'<button class="thumbnail" data-image="'+r.id+'" aria-label="放大查看产品图片"><img src="'+esc(r.image)+'" alt="产品图片" loading="lazy" referrerpolicy="no-referrer"></button>':'无图片')+'</td><td><b>'+esc(r.name)+'</b><small>系统SKU '+esc(r.sku)+' · 自定义 '+esc(r.customSku)+'</small></td><td>'+esc(r.reviewer)+'<small>'+esc(batchLabel(state.batches.find(b=>b.id===r.batchId)||{created:r.batchCreated,id:r.batchId})+(r.historical?' · 保留历史':''))+'</small></td><td><span class="pill '+(r.transferState==='executed'?'completed':'pending')+'">'+(r.transferState==='executed'?'已在赛盒修改':'未在赛盒修改')+'</span><small>'+(r.transferState==='executed'?'采购员：郑景月3 · 已回读核实':'等待程序执行并核实')+'</small>'+(r.transferAt?'<small>'+esc(new Date(r.transferAt).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'}))+'</small>':'')+'</td></tr>').join('')||'<tr><td colspan="4" class="empty">当前筛选范围没有记录。</td></tr>';
}
$('buyerBatch').onchange=()=>run(loadBuyers);
$('buyerFilter').onchange=$('buyerSearch').oninput=renderBuyers;
$('refreshBuyers').onclick=()=>run(async()=>{state=await api('state');await loadBuyers();});
const reviewFilterGroups=[
 ['资料核对','fields',['needs_fields','checked_fields']],
 ['无法判断','unknown',['unknown','resolved_unknown']],
 ['修改采购员','transfer',['suggest_transfer','confirmed_transfer']],
 ['保留','keep',['suggest_keep','confirmed_keep']],
 ['人工改判','override',['override_transfer','override_keep']],
 ['跳过','skip',['skipped']]
];
function renderFilters(){
 const status=$('reviewStatus').value,selected=$('filter').value||'all';
 const source=filterReviewRows(items,{status});
 const labels=Object.fromEntries(REVIEW_CATEGORIES);
 const groups=reviewFilterGroups.map(([title,tone,keys])=>{
  const options=keys.map(key=>'<option value="'+key+'">'+labels[key]+'（'+filterReviewRows(source,{category:key}).length+'）</option>').join('');
  return '<optgroup label="'+title+'" data-tone="'+tone+'">'+options+'</optgroup>';
 });
 $('filter').innerHTML='<option value="all">全部分类（'+source.length+'）</option>'+groups.join('');
 $('filter').value=selected;
 $('filter').dataset.tone=$('filter').selectedOptions[0]?.parentElement.dataset.tone||'';

}
function render(){
 renderFilters();
 const pending=items.filter(r=>reviewFacet(r).status==='pending'&&r.name).length,completed=items.filter(r=>reviewFacet(r).status==='completed').length;
 const changed=items.filter(r=>r.proposedDecision).length,skipped=items.filter(r=>!r.name).length;
 const selectedBatch=$('batch').value==='all'?state.batches[0]?.id:Number($('batch').value);
 const capture=state.workflow?.runs.find(r=>r.batchId===selectedBatch)?.collection;
 const expected=capture?.displayedSkuCount;
 const actual=$('batch').value==='all'?capture?.skuCount:items.length;
 $('collectionProgress').textContent=(selectedBatch?'批次 #'+selectedBatch+' · ':'')+'需要拉取 '+(expected??'未记录')+' / 已拉取 '+(actual??'未记录')+' 个SKU'+(expected!=null&&actual!=null?(expected===actual?' · 数量核对一致':' · 数量不一致，请检查采集异常'):' · 赛盒总数未记录，无法确认数量一致')+'（当前采购账号本次加载的需求列表）';
 $('stats').innerHTML=[['待审核',pending],['审核完成',completed],['已点选待整批确认',changed],['空名称跳过',skipped]].map(([label,count])=>'<div class="stat"><span>'+label+'</span><b>'+count+'</b></div>').join('');
 const carry=items.filter(r=>reviewFacet(r).status==='completed'&&r.reviewSourceBatchId!==r.batchId).length;
 $('scopeHint').textContent=$('batch').value==='all'?'全部批次按SKU只显示最新记录；旧快照在批次下拉中查看。整批确认和继续执行需选择最新批次。':'本批 '+items.length+' 条；'+carry+' 条沿用之前批次的审核。待审核与审核完成互斥，点选后整批确认才完成审核。';
 const selected=sortDemandRows(filterReviewRows(items,{status:$('reviewStatus').value,category:$('filter').value,query:$('search').value}).map(r=>({...r,quantity:r.demand*(r.unit||0)})));
 const labels=Object.fromEntries(REVIEW_CATEGORIES);
 $('rows').innerHTML=selected.map(r=>{
  const facet=reviewFacet(r),source=state.batches.find(b=>b.id===r.reviewSourceBatchId);
  const history=r.batchId!==state.batches[0]?.id;
  const origin=facet.status==='completed'?(r.reviewSourceBatchId!==r.batchId?'沿用 '+(source?batchLabel(source):'#'+r.reviewSourceBatchId)+' 审核':'本批已确认'):(r.proposedDecision?'已点选，等待整批确认':'尚未完成审核');
  return `<tr><td>${r.image?`<button class="thumbnail" data-image="${r.id}" aria-label="放大查看 ${esc(r.name||r.sku)}" title="点击查看大图"><img src="${esc(r.image)}" alt="产品图片" loading="lazy" referrerpolicy="no-referrer"></button>`:'<span class="muted">无图片</span>'}</td><td><b>${esc(r.name||'（产品名称为空）')}</b><small>系统 SKU ${esc(r.sku)} · 自定义 ${esc(r.customSku)}</small></td><td><span class="pill ${facet.status}">${esc(labels[needsFields(r)?'needs_fields':r.fieldsChecked?'checked_fields':facet.category])}</span><small>${esc(aiLabel(r))}</small><small>${esc((r.reason||'').replace('AI 尚未接通','等待AI分析'))}</small></td><td>${esc(r.model||'—')}</td><td>${esc(r.brand||'—')}</td><td>${esc(r.packaging||'—')}</td><td><div>${r.unit===null?'待核对':r.demand*r.unit}</div><small>${r.demand} × ${r.unit??'?'} / 个</small></td><td>${r.price==null?'—':esc(r.price)}</td><td class="review-comment">${esc(priceComment(r)||'—')}</td><td><span class="pill ${facet.status}">${facet.status==='completed'?'审核完成':'待审核'}</span><small>${esc(origin)}</small><small>${esc(r.reviewer)}${r.decision==='transfer'?(r.transferState==='executed'?' · 赛盒已核实':' · 待赛盒执行'):''}</small>${needsFields(r)?'<small>入单前需核对型号或单位</small>':''}</td><td>${history?'<small>历史快照 · 只读</small>':routingButtons(r)}<button data-edit="${r.id}" ${history||r.decision==='skipped'||workflowBusy()?'disabled':''}>编辑资料</button></td></tr>`;
 }).join('')||'<tr><td colspan="11" class="empty">这个筛选范围内没有需求。</td></tr>';
 $('rows').querySelectorAll('[data-edit]').forEach(b=>b.onclick=()=>edit(Number(b.dataset.edit)));
}
function edit(id){editing=items.find(r=>r.id===id);$('editName').textContent=editing.name+' · '+editing.sku;$('editFields').innerHTML=[['model','型号'],['brand','品牌'],['packaging','封装'],['unit','单位（折算为件）'],['price','客户接受价'],['comment','客户备注']].map(([k,n])=>`<label>${n}<input id="edit-${k}" value="${esc(editing[k])}" ${['unit','price'].includes(k)?'type="number" min="0" step="any"':''}></label>`).join('');$('editIssues').textContent=[...editing.issues,editing.priceIssue].filter(Boolean).join('；');$('decision').value=editing.decision;$('editor').showModal();}
$('closeEdit').onclick=()=>$('editor').close();$('editForm').onsubmit=e=>{e.preventDefault();run(async()=>{const patch={decision:$('decision').value,stageForBatch:editing.decision==='pending'};for(const k of ['model','brand','packaging','unit','price','comment'])patch[k]=$('edit-'+k).value;if(patch.unit===''&&patch.decision!=='keep')delete patch.unit;await api('review',{id:editing.id,version:editing.version,patch});$('editor').close();await refresh();notice(patch.stageForBatch?'资料已保存，等待整批确认':'审核已保存');});};
function planCopyParts(text){
 const lines=String(text||'').replace(/\r\n/g,'\n').split('\n');
 while(lines.length&&lines.at(-1)==='')lines.pop();
 const header=lines.shift(),parts=[];
 for(let i=0;i<lines.length;i+=200)parts.push({start:i+1,end:Math.min(i+200,lines.length),text:[header,...lines.slice(i,i+200)].join('\r\n')});
 return parts;
}
function planCopyButtons(p){return `<div class="toolbar" style="flex-wrap:wrap">${planCopyParts(p.data.text).map((part,i)=>`<button data-copy="${p.id}" data-part="${i}">复制第${i+1}段：第${part.start}–${part.end}条（${part.end-part.start+1}条）</button>`).join('')}</div><p class="muted">每段均含八列表头，最多200条。逐段粘贴并点击“添加到表格”；追加前展开粘贴区、清空文本。复制不代表已导入，已经添加的段不要重复添加。</p><p data-copy-status="${p.id}" aria-live="polite"></p>`;}
function renderPlans(){$('executionList').innerHTML=(state.workflow?.runs||[]).map(r=>'<p>'+esc(r.day+' '+r.slot)+' · '+esc(({awaiting_review:'等待审核',completed:'执行完成',manual_import:'等待手工导入正能量',check_receipt:'保存结果待查单',failed:'执行失败',interrupted:'执行中断',superseded:'已留到下一批'})[r.state]||'程序处理中')+(r.receipt?' · '+esc(r.receipt):'')+(r.error?' · '+esc(r.error):'')+'</p>').join('');$('planList').innerHTML=state.plans.map(p=>`<article><h2>${p.state==='confirmed'?'正能量 BOM':'待执行草稿'}：${esc(p.data.externalName||p.name)} <span class="pill">${names[p.state]}</span></h2><p>${p.data.rows.length} 行 · ${p.data.rows.reduce((s,r)=>s+r.quantity,0)} 件 · 客户 ZB ${p.receipt?' · 正能量单号 '+esc(p.receipt):''}</p>${planCopyButtons(p)}${p.state==="confirmed"?`<button data-verify="${esc(p.id)}">核对这张单</button>`:""}<details><summary>查看本段八列数据与登记单号</summary><textarea readonly class="copytext" aria-label="正能量八列粘贴文本">${esc(planCopyParts(p.data.text)[0]?.text||'')}</textarea><p>型号 / 品牌 / 封装 / 需求量 / 客户料号 / 单位 / 客户接受价 / 客户备注</p>${p.state==='prepared'?` <button data-confirm="${p.id}" class="primary">登记实际已导入单号</button> <button data-cancel="${p.id}">撤销未使用草稿</button>`:''}</details></article>`).join('')||'<article class="empty">所选批次日期尚无导入记录</article>';document.querySelectorAll('[data-copy]').forEach(b=>b.onclick=()=>run(async()=>{
 const part=planCopyParts(state.plans.find(p=>p.id===b.dataset.copy).data.text)[Number(b.dataset.part)];
 const article=b.closest('article'),t=article.querySelector('textarea'),status=article.querySelector('[data-copy-status]');
 t.value=part.text;let copied=false;
 try{await navigator.clipboard.writeText(part.text);copied=true;}catch{
  article.querySelector('details').open=true;t.focus();t.select();
  try{copied=document.execCommand('copy');}catch{}
 }
 const message=`第${Number(b.dataset.part)+1}段，第${part.start}–${part.end}条：`+(copied?'已复制（含表头）。请在正能量添加到表格。':'已选中，请按 Ctrl+C 复制。');
 status.textContent=message;notice(message);
}));document.querySelectorAll('[data-verify]').forEach(button=>button.onclick=()=>run(async()=>{
 const plan=state.plans.find(p=>p.id===button.dataset.verify);
 view('reconcile');
 const picker=$('reconciliationBatch');
 picker.innerHTML=state.batches.map(b=>'<option value="'+b.id+'">'+esc(batchLabel(b))+'</option>').join('');
 picker.value=String(plan.data.batchId||state.batches.find(b=>b.day===plan.day)?.id);
 await loadReconciliation();
 $('comparePlan').value=plan.id;
 if($('comparePlan').value!==plan.id)throw new Error('未找到这张已登记单据');
 $('comparisonResult').textContent='';
 $('actualZnlData').value='';
 $('actualZnlData').focus();
}));document.querySelectorAll('[data-confirm]').forEach(b=>b.onclick=()=>run(async()=>{const receipt=prompt('请填写已在正能量实际保存成功的需求单号');if(!receipt)return;await api('finish',{id:b.dataset.confirm,state:'confirmed',receipt});await refresh();}));document.querySelectorAll('[data-cancel]').forEach(b=>b.onclick=()=>run(async()=>{if(!confirm('确认该草稿尚未在正能量保存？若已保存，请登记单号，避免重复导入。'))return;await api('finish',{id:b.dataset.cancel,state:'cancelled'});await refresh();}));}
$('refresh').onclick=()=>run(()=>refresh());$('batch').onchange=()=>run(()=>refresh());$('search').oninput=render;$('filter').onchange=render;$('reviewStatus').onchange=()=>{$('filter').value='all';render();};
$('importDemand').onclick=()=>run(async()=>{const result=await api('import',{text:$('demandText').value});await refresh(result.id);view('review');notice(result.duplicate?'相同完整快照已经存在，未重复保存。':'需求已解析，等待人工审核。');});
$('importOrders').onclick=()=>run(async()=>{const result=await api('orders',{text:$('orderText').value});await refresh();notice(`已处理 ${result.count} 行订单备注。缺价或冲突项请在审核时核对。`);});
$('prepare').onclick=()=>run(async()=>{await api('prepare',{});await refresh();notice('草稿已生成。请核对正能量是否已有同名BOM；实际导入成功后再登记单号。');});
const categories={component:'元器件',module:'模块',development_board:'开发板',sensor:'传感器',connector:'连接器',accessory:'配件',finished_product:'成品',cable:'线材',tool:'工具',uncertain:'类别待定'};
function aiLabel(row){
 if(!row.name)return '';
 if(row.rule)return (row.ai?'Gemini已分析 · ':'')+'公司规则 · '+row.rule;
 if(!row.ai)return '本地规则';
 return ['Gemini',categories[row.ai.category],Math.round(row.ai.confidence*100)+'%',row.ai.needsReview?'需重点核对':''].filter(Boolean).join(' · ');
}
let workflowPoll;
function renderWorkflow(){
 clearTimeout(workflowPoll);
 const workflow=state.workflow;
 if(!workflow){$('workflowStatus').textContent='服务正在更新，请稍后刷新';return;}
 const labels={manual_import:'等待手工录入，完成后点击「录入正能量完毕」',queued_collect:'等待采集',queued_orders:'等待继续订单匹配',collecting:'正在采集赛盒',orders:'正在匹配订单价格',classifying:'正在分类',awaiting_review:'等待同事审核',queued_execute:'已提交，等待执行',executing:'正在修改采购员',saving:'正在保存正能量',check_receipt:'保存结果待查单',completed:'已执行完成',failed:'执行异常',interrupted:'上次执行中断',superseded:'未审核项已留到下一批'};
 const selected=Number($('batch').value);
 const run=selected?workflow.runs.find(r=>r.batchId===selected):workflow.runs[0];
 const batch=state.batches.find(b=>b.id===(selected||run?.batchId));
 const prefix=batch?'批次 #'+batch.id+' · '+batchLabel(batch).split(' 拉取')[0]+' 拉取':run?.day+' '+run?.slot;
 $('workflowStatus').textContent=run
  ?prefix+' · '+labels[run.state]+(run.receipt?' · 单号 '+run.receipt:'')+(run.error?' · '+run.error:'')+(run.notice?.state==='failed'?' · 钉钉发送失败，请检查机器人配置':'')
  :batch?prefix+' · 历史批次':'本时段尚未采集';
 const supplement=run?.state==='completed'&&state.routingQueue?.batch===run.batchId&&state.routingQueue.ready>0;
 $('continueWorkflow').textContent='审核完成，继续修改采购员+录入正能量'+(supplement?'（补录'+state.routingQueue.ready+'条）':'');
 $('continueWorkflow').disabled=!run||run.batchId!==Number($('batch').value)||(!supplement&&!['awaiting_review','failed','interrupted'].includes(run.state))||workflow.active;
 const done=$('manualDone');
 done.disabled=!run||run.batchId!==selected||run.state!=='manual_import'||!run.planId||workflow.active;
 done.onclick=()=>window.confirm('确认本批草稿已全部录入正能量？确认后将按草稿数量计入当天去重。')&&windowManualDone(run.planId);
 $('manualWorkflow').disabled=$('continueWorkflow').disabled;
 $('collectNow').disabled=workflow.active;
 if(workflow.active||workflow.priceSync?.queued||run&&['queued_collect','queued_orders','collecting','orders','classifying','queued_execute','executing','saving'].includes(run.state))workflowPoll=setTimeout(()=>runRefresh(),5000);
}
function runRefresh(){run(()=>refresh());}
let reconciliationRequest=0;
async function loadReconciliation(){
 const picker=$('reconciliationBatch'),previous=picker.value;
 const fallback=$('batch').value==='all'?state.batches[0]?.id:$('batch').value;
 picker.innerHTML=state.batches.map(b=>'<option value="'+b.id+'">'+esc(batchLabel(b))+'</option>').join('');
 picker.value=state.batches.some(b=>String(b.id)===previous)?previous:String(fallback||'');
 const selected=picker.value,request=++reconciliationRequest;
 if(!selected){reconciliationReport=null;$('reconciliationSummary').textContent='暂无可核对的批次';$('comparePlan').innerHTML='';renderReconciliation();return;}
 const report=await api('reconcile?batch='+selected);
 if(request!==reconciliationRequest||picker.value!==selected)return;
 reconciliationReport=report;
 $('reconciliationSummary').textContent='采集分析审核情况：'+[
  '采集 '+report.skuCount+' 个SKU',
  '待审核 '+report.pending,'保留 '+report.keep,'转采购 '+report.transfer,
  '空名称 '+report.blankNames,'已核实采购员 '+report.transferred,
  '缺价或备注提示 '+report.priceIssues+'（允许空价入单）','缺少包装数量 '+report.missingUnits
 ].join(' · ')+'\n录入正能量情况：本批已录入 '+(report.batchImportedLines??'—')+' 行';
 renderReconciliation();
 $('comparePlan').innerHTML=report.plans.map(p=>'<option value="'+esc(p.id)+'">'+esc(p.name)+' · '+esc(p.receipt)+' · '+p.count+' 行</option>').join('');
}
function renderReconciliation(){
 const rows=reconciliationReport?.rows||[],importStatus=$('reconciliationImport').value,query=$('reconciliationSearch').value;
 const reason=$('reconciliationReason').value||'all';
 const scope=filterReconciliationRows(rows,{importStatus,query});
 $('reconciliationReason').innerHTML='<option value="all">全部状态或原因（'+scope.length+'）</option>'+RECONCILIATION_REASONS.map(([code,label])=>'<option value="'+code+'">'+esc(label)+'（'+scope.filter(r=>r.reasonCodes.includes(code)).length+'）</option>').join('');
 $('reconciliationReason').value=reason;
 const selected=filterReconciliationRows(rows,{importStatus,reason,query});
 $('reconciliationFilterSummary').textContent='显示 '+selected.length+' / '+rows.length+' 个SKU · 尚未录入 '+rows.filter(r=>r.importStatus==='not_imported').length+' · 部分录入 '+rows.filter(r=>r.importStatus==='partial').length+' · 已足量录入 '+rows.filter(r=>r.importStatus==='imported').length+'。同一SKU可能有多项待核对原因。';
 $('reconciliationRows').innerHTML=selected.map(r=>'<tr><td><b>'+esc(r.sku)+'</b><small>'+esc(r.name||'（产品名称为空）')+'</small><small>自定义SKU '+esc(r.customSku)+'</small></td><td>'+r.demand+' × '+(r.unit??'?')+'</td><td>'+r.imported+'</td><td>'+(r.remaining??'?')+'</td><td><span class="pill '+(r.importStatus==='imported'?'completed':'pending')+'">'+IMPORT_LABELS[r.importStatus]+'</span><small>'+esc(r.issue)+'</small></td><td><button data-reconcile-sku="'+esc(r.sku)+'">备注 / 详情</button></td></tr>').join('')||'<tr><td colspan="6" class="empty">当前筛选范围没有记录。</td></tr>';
}
$('reconciliationImport').onchange=$('reconciliationReason').onchange=$('reconciliationSearch').oninput=renderReconciliation;
$('reconciliationBatch').onchange=()=>run(async()=>{
 if($('reconciliationDetail').open)$('reconciliationDetail').close();
 $('comparisonResult').textContent='';$('actualZnlData').value='';
 await loadReconciliation();
});
let reconciliationDetailRequest=0;
$('reconciliationRows').addEventListener('click',event=>{
 const button=event.target.closest('[data-reconcile-sku]');if(!button||!reconciliationReport)return;
 const seq=++reconciliationDetailRequest,batchId=reconciliationReport.batchId;
 $('reconciliationDetailTitle').textContent='SKU '+button.dataset.reconcileSku+' · 备注与未导入原因';
 $('reconciliationDetailBody').textContent='正在读取本条详情…';$('reconciliationDetail').showModal();
 run(async()=>{
  try{
   const r=await api('reconcile/detail?batch='+batchId+'&sku='+encodeURIComponent(button.dataset.reconcileSku));
   if(seq!==reconciliationDetailRequest)return;
   const field=(label,value)=>'<div><dt>'+esc(label)+'</dt><dd>'+esc(value??'—')+'</dd></div>';
   $('reconciliationDetailBody').innerHTML='<h3>'+esc(r.issue)+'</h3><dl class="reconciliationFields">'+[
    field('产品名称',r.name||'（空名称）'),field('系统SKU / 自定义SKU',r.sku+' / '+(r.customSku||'—')),
    field('型号 / 品牌 / 封装',[r.model,r.brand,r.packaging].map(v=>v||'—').join(' / ')),
    field('需求折算',r.demand+' × '+(r.unit??'?')+' = '+(r.total??'?')+'件'),
    field('今日录入 / 剩余',r.imported+' / '+(r.remaining??'?')+'件'),
    field('审核决定 / 审核人',(names[r.decision]||r.decision)+' / '+(r.reviewer||'—')),
    field('当前客户接受价',r.price==null?'暂时留空，允许入单后补价':r.price+(r.priceChecked?'（人工确认）':'（有效价格中最低值）')),
    field('客户备注',r.comment||'（空）')].join('')+'</dl>'+
    (r.plans.length?'<h3>本SKU的正能量记录</h3>'+r.plans.map(p=>'<p>'+esc(p.name)+' · '+esc(p.receipt||'尚无单号')+' · '+esc(names[p.state]||p.state)+' · '+p.quantity+'件</p>').join(''):'<p>今日没有此SKU的正能量草稿或导入记录。</p>')+
    '<h3>匹配到的订单备注（'+r.priceDetails.orders.length+'条）</h3><p>'+esc(r.orderSource)+'。从各条备注中匹配“本系统SKU-价格”，采用最低有效价格，其他价格用分号写入客户备注。空备注和其他SKU的价格不会覆盖有效价格；没有价格也允许入单。</p>'+
    (r.priceDetails.codes.length?'<p class="reconciliationWarning">备注提示：'+esc(r.priceDetails.codes.map(c=>RECONCILIATION_LABELS[c]).join('；'))+(r.priceChecked?'；当前已使用人工确认的价格。':r.priceDetails.price!==null?'；已有本SKU有效价格，可正常入单。':'；暂时空价入单，后续自动检查补价。')+'</p>':'')+
    (r.priceDetails.orders.map((o,i)=>'<div class="orderNote"><b>备注记录 '+(i+1)+'</b><p>发货产品SKU '+esc(o.sku)+' · 备注开头SKU '+esc(o.noteSku||'未识别')+' · 匹配本SKU的价格 '+esc(o.matchedPrices?.length?o.matchedPrices.join('；'):'未识别')+'</p><p>'+esc(o.codes.length?o.codes.map(c=>RECONCILIATION_LABELS[c]).join('；'):'本条已匹配本SKU有效价格')+'</p><pre>'+esc(o.note||'（订单备注为空）')+'</pre></div>').join('')||'<p>本次匹配数据中没有该SKU的订单备注，暂时空价入单，后续自动检查补价。</p>');
  }catch(error){if(seq===reconciliationDetailRequest)$('reconciliationDetailBody').textContent='读取失败：'+error.message;throw error;}
 });
});
$('reconciliationDetailClose').onclick=()=>$('reconciliationDetail').close();
$('reconciliationDetail').addEventListener('close',()=>{reconciliationDetailRequest++;});
$('loadReconciliation').onclick=()=>run(loadReconciliation);
$('compareZnl').onclick=()=>run(async()=>{
 if(!$('comparePlan').value)throw new Error('请先选择已成功的需求单');
 const result=await api('reconcile/znl',{planId:$('comparePlan').value,day:reconciliationReport?.day,text:$('actualZnlData').value});
 $('comparisonResult').textContent=result.passed
  ?'逐行核对通过，共 '+result.actual+' 行，所核对的字段一致。'
  :['核对存在差异','应有 '+result.expected+' 行，实际 '+result.actual+' 行',
    '缺少 '+result.missing.join('、'),'多出 '+result.extra.join('、'),
    '重复 '+result.duplicates.join('、'),
    ...result.different.map(r=>r.sku+' · '+r.fields.join('、')+' 不一致')].filter(Boolean).join('\n');
});
$('collectNow').onclick=()=>run(async()=>{const current=state.workflow?.runs?.find(r=>r.day===state.today&&['completed','awaiting_review','failed','interrupted'].includes(r.state));const retryOrders=current&&['failed','interrupted'].includes(current.state)&&current.failedStage==='orders'&&current.batchId&&current.state!=='completed';const again=current&&!retryOrders&&(current.state==='completed'||(!current.planId&&!current.reviewedAt));if(again&&!confirm('重新拉取当前时段的完整需求？已保存单据、当天去重及同日审核结果会保留；新增需求按现有审核流程处理。'))return;const started=await api('workflow/start',{refresh:Boolean(again)});await refresh();notice(['queued_collect','collecting'].includes(started.state)?'本时段采集已排队或正在进行':started.state==='queued_orders'?'原批次订单匹配已排队重试':started.state==='completed'?'本时段已经完成，请刷新页面后重新采集':'当前任务状态：'+started.state);});
function windowManualDone(id){return run(async()=>{
 await api('manual-done',{id});await refresh();notice('已确认手工录入，已计入当天去重');
});}
function submitReviewed(manualImport){return run(async()=>{
 const current=state.workflow.runs.find(r=>r.batchId===Number($('batch').value));
 if(!current)throw new Error('请先采集本时段需求');
 try{
  await api('workflow/continue',{id:current.id,manualImport,versions:items.map(({id,version})=>({id,version}))});
 }catch(error){
  if(error.message!==$('pendingDraftTitle').textContent)throw error;
  $('pendingDraftNotice').showModal();return;
 }
 await refresh();notice(manualImport?'已提交。采购员核实后，请到正能量执行记录复制草稿。':'审核已提交，程序将按本批确认结果继续执行');
});}
$('continueWorkflow').onclick=()=>submitReviewed(false);
$('manualWorkflow').onclick=()=>submitReviewed(true);
function routingButtons(row){
 if(workflowBusy())return '<small>正在执行，审核已锁定</small>';
 if(!row.name||row.transferState==='executed')return '';
 const current=row.proposedDecision||(row.decision==='pending'?row.suggestion:row.decision);
 return '<div class="routing">'+['keep','transfer'].map(choice=>
  '<button data-choice="'+choice+'" data-row="'+row.id+'" aria-pressed="'+(current===choice)+'">'+names[choice]+'</button>'
 ).join('')+'</div>';
}
$('rows').addEventListener('click',event=>{
 const button=event.target.closest('[data-choice]');
 if(!button)return;
 const row=items.find(r=>r.id===Number(button.dataset.row));
 button.disabled=true;
 run(async()=>{try{
  await api('routing/select',{batch:row.batchId,id:row.id,version:row.version,choice:button.dataset.choice});
  await refresh();
  notice('已保存点选，整批确认后生效');
 }finally{button.disabled=false;}});
});
$('confirmBatch').onclick=()=>run(async()=>{
 const versions=items.map(({id,version})=>({id,version}));
 const result=await api('routing/confirm',{batch:Number($('batch').value),versions});
 await refresh();
 const queue=await api('routing/queue');
 notice('已确认本批。待赛盒统一改采购 '+(queue?.transfer.length??0)+' 条，可进入正能量的新增需求 '+(queue?.ready??0)+' 条，另有 '+result.pending+' 条待选择。');
});
let aiPoll;
function renderAi(){
 clearTimeout(aiPoll);
 const ai=state.gemini;
 const batch=Number($('batch').value);
 const job=ai.jobs.find(j=>j.batchId===batch);
 const count=items.filter(row=>row.ai).length;
 const eligible=items.filter(row=>row.name).length;
 const pending=items.filter(r=>r.decision==='pending');
 const withChoice=pending.filter(r=>{const choice=r.proposedDecision||((r.rule||r.ai)&&r.suggestion);return choice==='transfer'||(choice==='keep'&&r.model&&r.unit);});
 $('confirmSummary').textContent='整批可确认 '+withChoice.length+' 条 · 待人工选择 '+(pending.length-withChoice.length)+' 条（含未分析）';
 $('confirmBatch').disabled=workflowBusy()||!withChoice.length||batch!==state.batches[0]?.id||state.batches[0]?.day!==state.today||Boolean(ai.active);
 const stages={running:'分析中',completed:'已完成',failed:'中断',cancelled:'已停止',interrupted:'中断'};
 const finished=eligible>0&&count===eligible;
 $('aiProgress').textContent=(finished?'Gemini AI已完成 ':'Gemini AI已分析 ')+count+' / '+eligible+(job&&!(finished&&job.state==='completed')?' · '+stages[job.state]+(job.error?' · '+job.error:''):'')+(finished&&pending.length?' · 等待人工审核确认':'');
 const batchRun=state.workflow?.runs.find(r=>r.batchId===batch);
 if(!finished&&!job&&batchRun?.failedStage==='orders'&&['failed','interrupted'].includes(batchRun.state))$('aiProgress').textContent+=' · 订单匹配异常，AI自动分析尚未开始';
 $('startAi').disabled=workflowBusy()||!batch||batch!==state.batches[0]?.id||Boolean(ai.active)||!ai.configured||!ai.enabled;
 $('cancelAi').hidden=!ai.active||ai.active!==job?.id;
 if(ai.active)aiPoll=setTimeout(()=>run(()=>refresh()),5000);
}
$('startAi').onclick=()=>run(async()=>{
 await api('ai/start',{batch:Number($('batch').value)});
 await refresh();
});
$('cancelAi').onclick=()=>run(async()=>{await api('ai/cancel',{});await refresh();});
function originalPhoto(source){
 const url=new URL(source,location.href);
 const resize=url.searchParams.get('x-oss-process')||'';
 if(url.hostname.endsWith('.aliyuncs.com')&&/^image\/resize[,/]/.test(resize)&&[...url.searchParams].length===1){
  url.searchParams.delete('x-oss-process');
 }
 return url.href;
}
const photo=$('photo'), photoImage=$('photoImage'), photoArea=$('photoArea');
let smallPhoto='', photoRequest=0;
function zoomPhoto(zoom){
 photoArea.classList.toggle('zoomed',zoom);
 $('photoZoom').textContent=zoom?'适应窗口':'放大细看';
 $('photoZoom').setAttribute('aria-pressed',String(zoom));
 photoArea.scrollTo(0,0);
}
function viewPhoto(event){
 const button=event.target.closest('[data-image]');
 if(!button)return;
 const row=[...items,...buyerItems].find(item=>String(item.id)===button.dataset.image);
 if(!row?.image)return;
 const sequence=++photoRequest;
 smallPhoto=row.image;
 const original=originalPhoto(smallPhoto);
 $('photoTitle').textContent=[row.name,row.sku].filter(Boolean).join(' · ');
 $('photoStatus').textContent='正在加载产品图…';
 $('photoZoom').disabled=true;
 zoomPhoto(false);
 photoImage.hidden=true;
 photoImage.alt=row.name||'产品图片';
 photoImage.onload=()=>{
  if(sequence!==photoRequest)return;
  photoImage.hidden=false;
  $('photoZoom').disabled=false;
  $('photoStatus').textContent=(photoImage.currentSrc===smallPhoto&&smallPhoto!==original?'原图无法加载，当前为缩略图 · ':'')+photoImage.naturalWidth+' × '+photoImage.naturalHeight+' 像素';
 };
 photoImage.onerror=()=>{
  if(sequence!==photoRequest)return;
  if(photoImage.src!==smallPhoto){photoImage.src=smallPhoto;return;}
  $('photoStatus').textContent='这张产品图暂时无法加载。';
 };
 photo.showModal();
 photoImage.src=original;
}
$('rows').addEventListener('click',viewPhoto);
$('buyerRows').addEventListener('click',viewPhoto);
$('photoZoom').onclick=photoImage.onclick=()=>zoomPhoto(!photoArea.classList.contains('zoomed'));
$('photoClose').onclick=()=>photo.close();
photo.addEventListener('click',event=>{if(event.target===photo){const r=photo.getBoundingClientRect();if(event.clientX<r.left||event.clientX>r.right||event.clientY<r.top||event.clientY>r.bottom)photo.close();}});
photo.addEventListener('close',()=>{photoRequest++;photoImage.onload=null;photoImage.onerror=null;photoImage.removeAttribute('src');});
function renderPriceSync(){
 const sync=state.workflow?.priceSync;
 if(!sync){$('priceSyncSummary').textContent='等待补价服务状态';$('checkPrices').disabled=true;return;}
 const labels={running:'正在查询订单备注',saving:'正在补充并核对正能量',completed:'检查完成',failed:'执行异常',check_receipt:'保存结果待核实',interrupted:'上次检查中断'};
 const last=sync.jobs[0];
 $('priceSyncSummary').textContent=(sync.enabled?'每'+sync.intervalMinutes+'分钟检查一次':'自动检查未启用')+' · 待补接受价 '+sync.pendingRows+' 条 / '+sync.pendingBoms+' 张BOM'+(sync.queued?' · 检查已排队':'')+(last?' · '+(labels[last.state]||last.state)+'，本次核实 '+last.updated+' 条':'')+(last?.error?' · '+last.error:'')+(sync.nextAt?' · 下次检查 '+new Date(sync.nextAt).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'}):'');
 $('checkPrices').disabled=!sync.enabled||sync.active||state.workflow.active||!sync.pendingRows||sync.jobs.some(j=>j.state==='check_receipt');
}
$('checkPrices').onclick=()=>run(async()=>{await api('price-sync/start',{});await refresh();notice('缺价检查已排队；只补接受价和客户备注，其他字段会核对保护。');});
function workflowSignature(workflow){
 return JSON.stringify({active:workflow?.active,enabled:workflow?.enabled,
  runs:workflow?.runs?.map(r=>[r.id,r.batchId,r.state,r.error,r.receipt,r.notice?.state]),
  priceSync:workflow?.priceSync&&[workflow.priceSync.enabled,workflow.priceSync.active,workflow.priceSync.queued,workflow.priceSync.pendingRows,workflow.priceSync.jobs[0]?.id,workflow.priceSync.jobs[0]?.state]});
}
let observingWorkflow=false;
async function syncBackgroundWorkflow(){
 if(observingWorkflow||document.hidden||!state.workflow||state.workflow.active||state.gemini?.active||$('editor').open)return;
 observingWorkflow=true;
 try{
  const next=await api('workflow');
  if(workflowSignature(next)!==workflowSignature(state.workflow)){
   const previousLatest=state.batches[0]?.id;
   await refresh();
   if(state.batches[0]?.id!==previousLatest&&$('batch').value!==String(state.batches[0]?.id))notice('发现新的采集批次，请在批次下拉中选择最新日期和时间查看。');
  }
 }catch{/* Preserve the current review screen on a temporary network failure. */}
 finally{observingWorkflow=false;}
}
// Failed and completed screens also observe backend recovery/new scheduled runs.
// Fetch only workflow metadata while idle; do not repeatedly fetch all products.
setInterval(syncBackgroundWorkflow,15000);
document.addEventListener('visibilitychange',()=>{if(!document.hidden)syncBackgroundWorkflow();});
run(()=>refresh());
