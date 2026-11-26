export const REVIEW_CATEGORIES=[
 ['needs_fields','待核对（型号或单位）'],['checked_fields','已核对（型号或单位）'],['unknown','无法判断待确认'],['suggest_transfer','建议修改采购员'],['suggest_keep','建议保留'],
 ['skipped','空名称跳过'],['resolved_unknown','无法判断修改后'],
 ['override_transfer','已确定改成修改采购员'],['override_keep','已确定改成保留'],
 ['confirmed_keep','已确定保留'],['confirmed_transfer','已确定修改采购员']
];
export function reviewFacet(row){
 if(!row.name||row.decision==='skipped')return {status:'pending',category:'skipped'};
 const complete=['keep','transfer'].includes(row.decision);
 const choice=row.proposedDecision||(complete?row.decision:null);
 const basis=row.reviewBasis||row.suggestion||'unknown';
 let category;
 if(choice&&basis==='unknown')category='resolved_unknown';
 else if(choice==='transfer'&&basis==='keep')category='override_transfer';
 else if(choice==='keep'&&basis==='transfer')category='override_keep';
 else if(complete)category='confirmed_'+row.decision;
 else category=row.suggestion==='keep'?'suggest_keep':row.suggestion==='transfer'?'suggest_transfer':'unknown';
 return {status:complete?'completed':'pending',category};
}
export function filterReviewRows(rows,{status='all',category='all',query=''}={}){
 query=query.toLowerCase();
 return rows.filter(row=>{
  const facet=reviewFacet(row);
  return (status==='all'||(status==='needs_fields'?needsFields(row):status==='checked_fields'?row.fieldsChecked===true&&row.decision==='keep'&&!needsFields(row):facet.status===status))&&(category==='all'||(category==='needs_fields'?needsFields(row):category==='checked_fields'?row.fieldsChecked&&!needsFields(row):(status==='needs_fields'||(!needsFields(row)&&!row.fieldsChecked))&&facet.category===category))&&
   (!query||(row.name+' '+row.sku+' '+row.customSku).toLowerCase().includes(query));
 });
}
export function needsFields(row){
 return (row.proposedDecision||row.suggestion)!=='transfer'&&Boolean(row.name)&&['keep','pending'].includes(row.decision)&&(!row.model||!row.unit);
}
export function feedbackPriority(row){
 const facet=reviewFacet(row);
 if(facet.status!=='completed'||!row.name)return 0;
 return ['resolved_unknown','override_transfer','override_keep'].includes(facet.category)?2:1;
}
export function filterBuyerRows(rows,{status='all',query=''}={}){
 query=query.toLowerCase();
 return rows.filter(row=>row.decision==='transfer'&&row.name&&
  (status==='all'||(row.transferState==='executed'?'executed':'pending')===status)&&
  (!query||(row.name+' '+row.sku+' '+(row.customSku||'')).toLowerCase().includes(query)));
}
