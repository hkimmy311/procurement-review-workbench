import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {join} from 'node:path';
test('物料格外层名称不刷新时，回读实际文字而不是旧价格',()=>{
 const py=join(process.env.USERPROFILE,'.cache/codex-runtimes/codex-primary-runtime/dependencies/python/python.exe');
 const script=`import runpy,json
read=runpy.run_path('automation/znl/uia-worker.py')['cached_cell_text']
class Collection:
 def __init__(self,items):self.items=items;self.Length=len(items)
 def GetElement(self,index):return self.items[index]
class Element:
 def __init__(self,name,kind,children=()):self.CachedName=name;self.CachedControlType=kind;self.children=children
 def GetCachedChildren(self):return Collection(self.children) if self.children else None
cell=Element('0.07',50029,[Element('',50025,[Element('88',50020)])])
empty=Element('旧备注',50029,[Element('',50025,[Element('',50020)])])
print(json.dumps({'price':read(cell),'cleared':read(empty)}))`;
 const r=spawnSync(py,['-c',script],{encoding:'utf8',windowsHide:true,env:{...process.env,PYTHONIOENCODING:'utf-8'}});assert.equal(r.status,0,r.stderr);assert.deepEqual(JSON.parse(r.stdout),{price:'88',cleared:''});
});
test('补价按物料页集中保存，人工已有价格不覆盖，验证模式不保存',()=>{
 const py=join(process.env.USERPROFILE,'.cache/codex-runtimes/codex-primary-runtime/dependencies/python/python.exe');
 const script=`import copy,runpy,json
ns=runpy.run_path('automation/znl/uia-worker.py');ns['time'].sleep=lambda _:None
class FakeDesktop(ns['Desktop']):
 def __init__(self):
  self.root=object();self.saved=False;self.save_count=0;self.page=0
  self.persisted=[{'客户料号':str(i),'型号':'ABC','需求量':'2','单位':'1','供应商报价(￥)':'7.5','客户接受价':'2.5' if i==4 else '','客户备注':'原备注'} for i in range(1,5)]
  self.working=copy.deepcopy(self.persisted)
 def find(self,name,scope=None,kind=None):return 'save' if name=='保存' and scope=='pager' else None
 def reload_saved(self,receipt):self.working=copy.deepcopy(self.persisted);return copy.deepcopy(self.persisted)
 def locate_material(self,sku):
  self.page=(int(sku)-1)//2
  return None,None,copy.deepcopy(self.working[self.page*2:self.page*2+2]),'pager'
 def table(self,form):return None,None
 def read_full_table(self,table,headers):return copy.deepcopy(self.working[self.page*2:self.page*2+2])
 def edit_cell(self,form,sku,header,value):next(r for r in self.working if r['客户料号']==sku)[header]=str(value)
 def invoke(self,control):assert control=='save';self.save_count+=1;self.persisted=copy.deepcopy(self.working)
changes=[{'sku':str(i),'price':5+i,'commentSuffix':'其他客户接受价：20'} for i in range(1,5)]
a=FakeDesktop();result=a.fill_prices({'receipt':'RQ-original','expectedRows':[{'sku':r['客户料号'],'model':r['型号'],'quantity':2,'unit':1} for r in a.persisted]},changes)
assert a.save_count==2 and len(result['updates'])==4 and result['protectedUnchanged']
assert a.persisted[3]['客户接受价']=='2.5' and a.persisted[3]['客户备注']=='原备注'
assert all(r['供应商报价(￥)']=='7.5' and r['需求量']=='2' for r in a.persisted)
b=FakeDesktop();before=copy.deepcopy(b.persisted);dry=b.fill_prices({'receipt':'RQ-original'},changes,True)
assert dry['validated'] and b.save_count==0 and b.persisted==before
print(json.dumps({'saves':a.save_count,'drySaves':b.save_count,'manualPrice':a.persisted[3]['客户接受价']}))`;
 const r=spawnSync(py,['-c',script],{encoding:'utf8',windowsHide:true,env:{...process.env,PYTHONIOENCODING:'utf-8'}});assert.equal(r.status,0,r.stderr);assert.deepEqual(JSON.parse(r.stdout),{saves:2,drySaves:0,manualPrice:'2.5'});
});
test('正能量补价保护供应商报价、数量、型号及非目标行',()=>{
 const py=join(process.env.USERPROFILE,'.cache/codex-runtimes/codex-primary-runtime/dependencies/python/python.exe');
 const script=`import sys,copy,json
sys.path.insert(0,'automation/znl')
from price_guard import verify_patch
before=[{'客户料号':'123','型号':'ABC','需求量':'2','供应商报价(￥)':'7.5','客户接受价':'','客户备注':'旧备注'},{'客户料号':'124','型号':'DEF','需求量':'3','供应商报价(￥)':'1','客户接受价':'4','客户备注':''}]
after=copy.deepcopy(before);after[0]['客户接受价']='9';after[0]['客户备注']='旧备注；其他客户接受价：10'
changes=[{'sku':'123','price':9,'comment':'旧备注；其他客户接受价：10'}]
digest=verify_patch(before,after,changes)
blocked=0
for index,field in [(0,'供应商报价(￥)'),(0,'需求量'),(0,'型号'),(1,'客户接受价'),(1,'客户备注')]:
 bad=copy.deepcopy(after);bad[index][field]='错误'
 try:verify_patch(before,bad,changes)
 except RuntimeError:blocked+=1
print(json.dumps({'passed':bool(digest),'blocked':blocked}))`;
 const r=spawnSync(py,['-c',script],{encoding:'utf8',windowsHide:true,env:{...process.env,PYTHONIOENCODING:'utf-8'}});assert.equal(r.status,0,r.stderr);assert.deepEqual(JSON.parse(r.stdout),{passed:true,blocked:5});
});
