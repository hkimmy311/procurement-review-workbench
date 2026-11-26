"""Pure validation for a two-column price patch; does not operate the desktop."""
import hashlib
import json

TARGET_FIELDS={'客户接受价','客户备注'}

def verify_identity(rows,expected):
    actual=row_map(rows);wanted={str(r['sku']):r for r in expected}
    if len(wanted)!=len(expected) or actual.keys()!=wanted.keys():raise RuntimeError('补价原BOM物料集合与已登记单据不一致，等待页面加载或人工查单')
    for sku,old in wanted.items():
        row=actual[sku]
        if row.get('型号','').upper()!=str(old['model']).strip().upper():raise RuntimeError('补价原BOM型号与登记数据不一致：'+sku)
        for key,field in [('quantity','需求量'),('unit','单位')]:
            try:valid=abs(float(row[field].replace(',',''))-float(old[key]))<1e-8
            except Exception:valid=False
            if not valid:raise RuntimeError('补价原BOM数量或单位与登记数据不一致：'+sku)

def row_map(rows):
    result={}
    for row in rows:
        sku=str(row.get('客户料号','')).strip()
        if not sku or sku in result:raise RuntimeError('补价核对发现空白或重复客户料号')
        result[sku]={k:str(v).strip() for k,v in row.items() if k and k!='云价格 / 库存' and any(c.isalnum() for c in k)}
    return result

def verify_patch(before,after,updates):
    original,current=row_map(before),row_map(after)
    if original.keys()!=current.keys():raise RuntimeError('补价核对发现物料增删，已停止')
    changes={u['sku']:u for u in updates}
    if len(changes)!=len(updates) or not changes.keys()<=original.keys():raise RuntimeError('补价目标客户料号不唯一或不存在')
    protected=[]
    for sku,old in original.items():
        new=current[sku]
        if old.keys()!=new.keys():raise RuntimeError('补价前后物料列发生变化')
        for key,value in old.items():
            if sku in changes and key in TARGET_FIELDS:continue
            if value!=new[key]:raise RuntimeError('补价保护核对失败：'+sku+' 的 '+key+' 发生变化')
        if sku in changes:
            wanted=changes[sku]
            try:price=float(new['客户接受价'].replace(',',''))
            except Exception:raise RuntimeError('补价后客户接受价不是有效数字：'+sku)
            if abs(price-float(wanted['price']))>1e-8 or new['客户备注']!=str(wanted['comment']).strip():raise RuntimeError('补价后价格或客户备注不一致：'+sku)
        protected.append((sku,{k:v for k,v in old.items() if not(sku in changes and k in TARGET_FIELDS)}))
    return hashlib.sha256(json.dumps(sorted(protected),sort_keys=True,ensure_ascii=False).encode()).hexdigest()
