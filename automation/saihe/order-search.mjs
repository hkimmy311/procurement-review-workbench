// Wait for the visible search result, including delayed AJAX and stale initial zero.
export function orderSearchState(){
 // A full form postback briefly creates a document without a body.
 // Treat that navigation window as loading instead of a failed search.
 if(!document.body)return {count:null,busy:true};
 const text=document.body.innerText||'';
 const match=text.match(/总记录\s*[（(]\s*(\d+)\s*[）)]/);
 const visible=el=>Boolean(el.getClientRects().length)&&getComputedStyle(el).visibility!=='hidden';
 const loading=[...document.querySelectorAll('.datagrid-mask,.datagrid-mask-msg,.blockUI,.loading')].some(visible);
 const ajax=Number(window.jQuery?.active||0)>0;
 const partial=window.Sys?.WebForms?.PageRequestManager?.getInstance()?.get_isInAsyncPostBack()||false;
 return {count:match?Number(match[1]):null,busy:document.readyState!=='complete'||loading||ajax||partial};
}
export async function waitForOrderSearch(frame,{timeoutMs=60000,zeroGraceMs=10000,stabilityMs=500,pollMs=250}={}){
 const start=Date.now();let previous=null,stableSince=start;
 while(Date.now()-start<timeoutMs){
  let state;
  try{state=await frame.evaluate(orderSearchState);}catch(error){
   if(!/Execution context was destroyed|Cannot find context|navigation/i.test(error.message))throw error;
   previous=null;stableSince=Date.now();
   await frame.waitForTimeout(pollMs);continue;
  }
  if(state.busy||state.count===null){previous=null;stableSince=Date.now();}
  else {
   if(previous!==state.count){previous=state.count;stableSince=Date.now();}
   if(Date.now()-stableSince>=stabilityMs&&(state.count>0||Date.now()-start>=zeroGraceMs))return state.count;
  }
  await frame.waitForTimeout(pollMs);
 }
 throw new Error('订单查询仍在加载或未返回完整结果，请稍后重试订单匹配');
}
