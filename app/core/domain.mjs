export const HEADERS = ['型号','品牌','封装','需求量','客户料号','单位','客户接受价','客户备注'];
export function dayKey(date = new Date()) { return new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(date); }
export function parseName(input) {
  const name = String(input ?? '').trim();
  if (!name) return {model:'',brand:'',packaging:'',unit:null,issues:['产品名称为空，跳过']};
  const normalized = name.replace(/（/g,'(').replace(/）/g,')');
  const counts = [...normalized.matchAll(/\(\s*(\d+)\s*(pcs?|pieces?|pairs?|对|个|只|件)\s*\)/gi)];
  let unit = null, body = normalized, issues=[];
  if(counts.length===1) { const m=counts[0];unit=Number(m[1])*(/pair|对/i.test(m[2])?2:1);body=normalized.replace(m[0],'').trim(); }
  else if (/\(\s*一对\s*\)/.test(normalized)) {unit=2;body=normalized.replace(/\(\s*一对\s*\)/,'').trim();}
  else issues.push('包装数量无法唯一识别');
  if(unit!==null && (!Number.isSafeInteger(unit)||unit<=0)) {unit=null;issues.push('包装数量无效');}
  const firstSpace=body.search(/\s/); let model=firstSpace<0?body:body.slice(0,firstSpace);
  const tail=firstSpace<0?'':body.slice(firstSpace).trim();
  let packaging=tail,brand='';const slash=tail.lastIndexOf('/');
  if(slash>=0){packaging=tail.slice(0,slash).trim();brand=tail.slice(slash+1).trim();}
  if(/[\u4e00-\u9fff]/.test(model)){
    const candidate=body.split(/\s+/).find(token=>/^[A-Za-z0-9][A-Za-z0-9+_.-]*$/.test(token)&&/[A-Za-z]/.test(token)&&/\d/.test(token)&&!/^\d+(?:\.\d+)?(?:V|A|W|MHz|GHz|M|mm)$/i.test(token));
    if(candidate)model=candidate;
    else issues.push('产品名称缺少明确型号，请核对');
  }
  const brands=body.match(/\b(?:MITSUBISHI|INTEL|FUJI|Pepperl\+Fuchs|Carlo Gavazzi|PANASONIC|TOSHIBA|XILINX|ANALOG DEVICES|GENESIS|MOSTEK|LINFINITY|Hitachi|Burr Brown|Brooktree)\b/i);
  if(!brand&&brands)brand=brands[0];
  const packageMatch=tail.match(/\b(?:[A-Z]*SOP|[A-Z]*DIP|[A-Z]*QFP|[A-Z]*QFN|[A-Z]*BGA|SOT|SOD|CAN|GBPC|TO|DO|MT|SC|HZIP)[- ]?\d*(?:[-xX]\d+)*(?:[A-Za-z]*)\b/i);
  if(packageMatch)packaging=packageMatch[0];
  else if(/[\u4e00-\u9fff]/.test(packaging)||packaging===brand)packaging='';
  if(!model) issues.push('型号缺失');
  if(/\s|[\u4e00-\u9fff]/.test(packaging)) issues.push('封装包含描述文字，请核对');
  return {model,brand,packaging,unit,issues};
}
export function isCoolingFan(name) {
  const fan=/(?:风扇|散热扇|\bfans?\b)\s*/i.exec(name);
  if(!fan)return false;
  return !/网罩|防护罩|防尘网|风扇罩|风扇支架|风扇控制器|风扇叶片|风扇用|风扇专用|散热扇罩|\b(?:guard|grille|filter|bracket|controller|blade)s?\b/i.test(name)
    && !/^(?:的|专用)?(?:罩|支架|网|叶片|控制器|固定螺丝)/.test(name.slice(fan.index+fan[0].length));
}
export function applyProcurementRule(row) {
  if(isCoolingFan(row.name))return {...row,suggestion:'keep',rule:'风扇保留',reason:'公司最新分类规则：风扇保留原采购员，不因风扇本体转采购。'};
  return row;
}
export function classify(name) {
  const keep=/模块|开发板|传感器|连接器|集成电路|电阻|电容|二极管|三极管|晶体管|芯片|\b(?:BGA|SOP|DIP|QFP|SOT|TO-?\d+)\b/i.test(name);
  const transfer=/线材|电线|连接线|数据线|电缆|工具|螺丝刀|扳手|钳子|剥线|焊台|烙铁|\b(?:cable|screwdriver|wrench|pliers)\b/i.test(name);
  return keep&&transfer?{suggestion:'unknown',reason:'同时命中保留与转采购关键词，需要人工判断'}:transfer?{suggestion:'transfer',reason:'名称命中线材或工具规则，建议转郑景月3'}:keep?{suggestion:'keep',reason:'名称命中元器件、模块、开发板、传感器或连接器规则'}:{suggestion:'unknown',reason:'固定规则无法判断，等待AI分析或人工审核'};
}
// Quoted TSV supports Excel multiline cells; no intermediate spreadsheet files.
export function parseTSV(text) {
  let rows=[],row=[],cell='',quoted=false;
  text=String(text).replace(/^\uFEFF/,'');
  for(let i=0;i<text.length;i++){const c=text[i];if(c==='"' && (quoted || !cell)){if(quoted&&text[i+1]==='"'){cell+='"';i++;}else quoted=!quoted;}else if(!quoted&&(c==='\t'||c==='\n'||c==='\r')){row.push(cell);cell='';if(c!=='\t'){if(c==='\r'&&text[i+1]==='\n')i++;if(row.some(x=>x.trim()))rows.push(row);row=[];}}else cell+=c;}
  if(quoted) throw new Error('粘贴内容有未闭合的双引号');
  row.push(cell);if(row.some(x=>x.trim()))rows.push(row);
  if(rows.length<2)throw new Error('请粘贴包含表头和数据行的 TAB 分隔内容');
  const headers=rows.shift().map(x=>x.trim());if(new Set(headers).size!==headers.length)throw new Error('表头重复，请检查');
  return {headers,rows:rows.map((r,i)=>{if(r.length!==headers.length)throw new Error(`第 ${i+2} 行列数与表头不符`);return Object.fromEntries(headers.map((h,j)=>[h,r[j].trim()]));})};
}
export const PRICE_ISSUE_LABELS={sku_mismatch:'订单备注SKU不一致',missing_price:'备注缺少有效价格',multiple_prices:'同一SKU多个接受价',no_order:'未匹配到订单备注'};
export function inspectOrderPrices(sku,orders){
  const matching=orders.filter(o=>String(o.sku)===String(sku));
  const details=matching.map(o=>{
   const note=String(o.note??''),text=note.trim();
   const prefix=text.match(/^(\d+)\s*[-－—]/);
   const matches=[...text.matchAll(/(?:^|[；;\r\n])\s*(\d+)\s*[-－—]\s*(\d+(?:\.\d+)?)\s*(?=[；;\r\n]|$)/g)].filter(m=>Number.isFinite(Number(m[2])));
   const own=matches.filter(m=>m[1]===String(sku));
   const codes=[];
   if(!own.length&&(matches.length||(prefix&&prefix[1]!==String(sku))))codes.push('sku_mismatch');
   if(!matches.length)codes.push('missing_price');
   return {sku:String(o.sku),note,noteSku:prefix?.[1]??null,parsedPrice:own[0]?Number(own[0][2]):matches[0]?Number(matches[0][2]):null,matchedPrices:own.map(m=>Number(m[2])),codes};
  });
  const codes=[...new Set(details.flatMap(r=>r.codes))];
  if(!matching.length)codes.push('no_order');
  const prices=[...new Set(details.flatMap(r=>r.matchedPrices))].sort((a,b)=>a-b);
  if(prices.length>1)codes.push('multiple_prices');
  return {price:prices[0]??null,otherPrices:prices.slice(1),prices,issue:prices.length?null:codes.map(code=>PRICE_ISSUE_LABELS[code]).join('；'),codes,orders:details};
}
export function priceFromOrders(sku,orders){
  const {price,issue,otherPrices}=inspectOrderPrices(sku,orders);return {price,issue,otherPrices};
}
export function priceComment(row){
 const base=String(row.comment??'').trim(),others=[...new Set(row.otherPrices||[])].filter(p=>p!==row.price).sort((a,b)=>a-b);
 const suffix=others.length?'其他客户接受价：'+others.join('；'):'';
 return !suffix||base.endsWith(suffix)?base:[base,suffix].filter(Boolean).join('；');
}
export function sortDemandRows(rows){
 const largest=new Map();
 const key=row=>String(row.model).trim().toUpperCase();
 for(const row of rows)largest.set(key(row),Math.max(largest.get(key(row))??0,row.quantity));
 return [...rows].sort((a,b)=>largest.get(key(b))-largest.get(key(a))||key(a).localeCompare(key(b),'en',{numeric:true})||b.quantity-a.quantity||a.sku.localeCompare(b.sku));
}
export function toTSV(rows){
  const clean=x=>{const s=String(x??'').replace(/[\t\r\n]+/g,' ').trim();if(/^[=+@]/.test(s)||/^-\D/.test(s))throw new Error('存在可能被表格当作公式的字段，请人工修正');return s;};
  rows=sortDemandRows(rows);
  return [HEADERS.join('\t'),...rows.map(r=>[r.model,r.brand,r.packaging,r.quantity,r.sku,r.unit,r.price,r.comment].map(clean).join('\t'))].join('\r\n');
}
