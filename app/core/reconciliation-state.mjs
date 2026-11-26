export const RECONCILIATION_REASONS=[
 ['sku_mismatch','订单备注SKU不一致'],['missing_price','备注缺少有效价格'],
 ['no_order','未匹配到订单备注'],['multiple_prices','同一SKU多个接受价'],
 ['pending','待审核'],['blank_name','空名称跳过'],['missing_unit','缺少包装数量'],
 ['missing_model','缺少型号'],['transfer_pending','等待修改采购员'],['transferred','已转采购员，不进入正能量'],
 ['pending_receipt','已有草稿，等待核实保存结果'],['price_unresolved','价格待核对'],
 ['ready','可导入，等待执行'],['awaiting_price','已录入，等待补客户接受价'],['no_delta','今日需求已足量录入或无新增数量']
];
export const RECONCILIATION_LABELS=Object.fromEntries(RECONCILIATION_REASONS);
export const IMPORT_LABELS={not_imported:'尚未录入',partial:'部分录入',imported:'已足量录入'};
export function filterReconciliationRows(rows,{importStatus='all',reason='all',query=''}={}){
 query=query.trim().toLowerCase();
 return rows.filter(row=>(importStatus==='all'||row.importStatus===importStatus)&&
  (reason==='all'||row.reasonCodes.includes(reason))&&
  (!query||[row.sku,row.name,row.customSku].join(' ').toLowerCase().includes(query)));
}
