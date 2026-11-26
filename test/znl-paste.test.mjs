import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {join} from 'node:path';

test('粘贴区折叠时操作展开文字的父控件，等待输入区；已展开不再折叠',()=>{
 const script=`import runpy,json
ns=runpy.run_path('automation/znl/uia-worker.py')
class Label:
 IsOffscreen=False
 def GetParentControl(self):return 'expand-parent'
class Bounds:
 def width(self):return 400
 def height(self):return 100
class Input:
 IsOffscreen=False
 BoundingRectangle=Bounds()
field=Input()
class Fake(ns['Desktop']):
 def __init__(self):self.open=False;self.clicks=[]
 def bind(self):pass
 def dialog(self,*args):return 'form'
 def find(self,name,scope=None,kind=None):
  if name==ns['PASTE_FIELD']:return field # Hidden textarea remains in CEF tree.
  if name=='展开':return Label() if not self.open else None
 def invoke(self,c):assert c=='expand-parent';self.clicks.append(c);self.open=True
 def click_native(self,c):self.invoke(c)
 def wait(self,name,scope=None,timeout=20,kind=None):assert self.open;return 'input'
a=Fake();assert a.paste_area('form') is field;assert a.paste_area('form') is field;assert len(a.clicks)==1
class ImportFake(ns['Desktop']):
 def __init__(self):self.texts=[];self.actions=[]
 def bind(self):return None
 def dialog(self,*args):return 'form'
 def paste_area(self,form):return 'input'
 def set(self,field,text,clipboard_first=False):assert field=='input' and clipboard_first==bool(self.texts);self.texts.append(text)
 def wait(self,name,scope=None,timeout=20,kind=None):return name
 def all(self,kind,scope=None,name=None):return ns['HEADERS']
 def value(self,field):return field
 def invoke(self,c):self.actions.append(c)
 def wait_staged(self,skus):assert len(skus)==sum(len(t.splitlines())-1 for t in self.texts)
b=ImportFake();lines=['客户料号']+[str(i) for i in range(274)];b.import_paste('form',lines)
assert len(b.texts)==2 and [len(t.splitlines()) for t in b.texts]==[201,75]
assert b.actions==['自动匹配列名','添加到表格','自动匹配列名','添加到表格']
class Populated(Fake):
 def __init__(self):super().__init__();self.open=True
 def find(self,*args,**kwargs):return None
 def all(self,*args):return [field]
 def value(self,c):return '\\t'.join(ns['HEADERS'])+'\\nprevious'
assert Populated().paste_area('form') is field
for count in [1,199,200,201,400,401,1001]:
 c=ImportFake();c.import_paste('form',['客户料号']+[str(i) for i in range(count)])
 assert sum(len(t.splitlines())-1 for t in c.texts)==count
 assert all(len(t.splitlines())<=201 for t in c.texts)
class Pattern:
 def SetValue(self,v):pass
class Old:
 Element=1
 Name=ns['PASTE_FIELD']
 def SetFocus(self):pass
 def GetPattern(self,p):return Pattern()
class Fresh:Name='粘贴后的输入框'
class Replaced(ns['Desktop']):
 def __init__(self):self.fresh=Fresh();self.client=type('Client',(),{'CompareElements':staticmethod(lambda a,b:a==b)})()
 def click_native(self,c):pass
 def bind(self):return None
 def wait(self,name,scope=None,timeout=20,kind=None):raise AssertionError('CEF按占位提示精确查询失败')
 def all(self,kind,scope=None,name=None):return [self.fresh]
 def value(self,c):
  if c is not self.fresh:return ''
  return '内容'
sent=[]
ns['auto'].SetClipboardText=lambda text:sent.append(text) or True
ns['auto'].SendKeys=lambda text,**kw:sent.append(text)
ns['auto'].GetClipboardText=lambda:'内容'
sequence=iter([10,11]);ns['u'].GetClipboardSequenceNumber=lambda:next(sequence)
ns['auto'].GetFocusedControl=lambda:Old()
Replaced().set(Old(),'内容');assert sent==['内容','{Ctrl}v']
ns['auto'].GetFocusedControl=lambda:None
try:Replaced().set(Old(),'内容');raise AssertionError('焦点错误时必须停止')
except RuntimeError:pass
assert sent==['内容','{Ctrl}v']
print(json.dumps({'ok':True}))`;
 const py=join(process.env.USERPROFILE,'.cache/codex-runtimes/codex-primary-runtime/dependencies/python/python.exe');
 const r=spawnSync(py,['-c',script],{encoding:'utf8',windowsHide:true,env:{...process.env,PYTHONIOENCODING:'utf-8'}});
 assert.equal(r.status,0,r.stderr);assert.equal(JSON.parse(r.stdout).ok,true);
});
