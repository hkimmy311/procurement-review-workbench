// Report pages can initially show a cached previous task. Bind to an ID newer
// than the pre-export snapshot, then wait for that exact task to finish.
export function reportTaskState(){
 if(!document.body)return {busy:true,tasks:[]};
 const visible=el=>Boolean(el.getClientRects().length)&&getComputedStyle(el).visibility!=='hidden';
 const busy=document.readyState!=='complete'||Number(window.jQuery?.active||0)>0||[...document.querySelectorAll('.datagrid-mask,.loading')].some(visible);
 const tasks=[...document.querySelectorAll('tr')].flatMap(row=>{
  const cells=[...row.children].filter(c=>c.tagName==='TD').map(c=>(c.innerText||'').trim());
  if(!/^\d+$/.test(cells[0]||''))return [];
  const title=cells.find(c=>/当前(?:搜索)?条件导出订单/.test(c));
  const created=cells.find(c=>/^\d{4}[/-]\d{1,2}[/-]\d{1,2}\s+\d{1,2}:\d{2}/.test(c));
  return [{id:cells[0],title:title||'',created:created||'',state:cells.includes('生成成功')?'completed':cells.some(c=>/生成失败/.test(c))?'failed':'pending'}];
 });
 return {busy,tasks};
}
export function selectNewReportTask(tasks,knownIds,requestedAt){
 const maximum=knownIds.reduce((n,id)=>BigInt(id)>n?BigInt(id):n,0n);
 const candidates=tasks.filter(task=>/^\d+$/.test(task.id)&&BigInt(task.id)>maximum&&/当前(?:搜索)?条件导出订单/.test(task.title)).filter(task=>{
  // With an established baseline the monotonically increasing ID is the
  // identity check; do not reject it for a few seconds of server clock skew.
  if(maximum>0n)return true;
  const match=task.created.match(/^(\d{4})[/-](\d{1,2})[/-](\d{1,2})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?/);
  if(!match)return false;
  const [,y,m,d,h,minute,s='00']=match;
  const createdAt=Date.parse(`${y}-${m.padStart(2,'0')}-${d.padStart(2,'0')}T${h.padStart(2,'0')}:${minute}:${s}+08:00`);
  return Number.isFinite(createdAt)&&createdAt>=requestedAt-30000;
 });
 const unique=[...new Map(candidates.map(t=>[t.id,t])).values()];
 if(unique.length>1)throw new Error('同时出现多条新订单导出任务，无法确认归属，已暂停匹配');
 return unique[0]||null;
}
export async function waitForOrderReport(frame,{knownIds,requestedAt,refresh,timeoutMs=180000,pollMs=300,refreshMs=3000}={}){
 const start=Date.now();let lastRefresh=0;
 while(Date.now()-start<timeoutMs){
  let state;
  try{state=await frame.evaluate(reportTaskState);}catch(error){
   if(!/Execution context was destroyed|Cannot find context|navigation/i.test(error.message))throw error;
   await frame.waitForTimeout(pollMs);continue;
  }
  if(!state.busy){
   const task=selectNewReportTask(state.tasks,knownIds,requestedAt);
   if(task?.state==='failed')throw new Error('本次订单报告生成失败，需求已保留');
   if(task?.state==='completed')return task;
   if(Date.now()-lastRefresh>=refreshMs){await refresh();lastRefresh=Date.now();}
  }
  await frame.waitForTimeout(pollMs);
 }
 throw new Error('等待本次订单导出报告超时，需求已保留；未使用旧报告');
}
