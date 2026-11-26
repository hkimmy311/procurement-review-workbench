import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {join} from 'node:path';

test('分页等待页码和内容更新，保存检查点阻止重复建单',()=>{
 const script=String.raw`
import sys,tempfile,importlib.util
from pathlib import Path
sys.path.insert(0,'automation/znl')
from reliability import collect_pages,wait_for,SaveCheckpoint,desktop_lock
def page(i,skus):return dict(index=i,total=3,rows=[{'客户料号':s} for s in skus],signature=tuple(skus))
current=1;old=1;delay=0;turns=[]
def read():
 global delay
 if delay:
  delay-=1
  if delay==2:return page(current,[str(old)]) # Page number updated before rows.
  if delay==1:raise ValueError('stale COM')
  return page(old,[str(old)])
 return page(current,[str(current)])
def turn(direction):
 global current,old,delay
 turns.append(direction);old=current;current+=1 if direction=='next' else -1;delay=3
assert len(collect_pages(read,turn,transient=(ValueError,)))==3
assert turns==['next','next']
position=[1]
def duplicate_read():
 p=page(position[0],['A','B'] if position[0]==1 else ['B','C']);p['total']=2;return p
try:collect_pages(duplicate_read,lambda _:position.__setitem__(0,2))
except RuntimeError:pass
else:raise AssertionError('cross-page duplicate must fail')
ticks=[0]
def clock():return ticks[0]
def sleep(v):ticks[0]+=v
try:wait_for(lambda:None,bool,timeout=1,clock=clock,sleep=sleep)
except RuntimeError:pass
else:raise AssertionError('must time out')
spec=importlib.util.spec_from_file_location('worker','automation/znl/uia-worker.py');m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
class Fake(m.Desktop):
 def __init__(self):self.saved=False;self.calls=[]
 def raise_system_error(self):pass
 def find_saved_receipt(self,name):return None
 def execute_once(self,plan,validate_only=False,verify_only=False):
  self.calls.append(verify_only);return plan['receipt']
with tempfile.TemporaryDirectory() as tmp:
 m.ROOT=Path(tmp);plan={'id':'test','name':'11-17','state':'prepared','data':{'text':'header\nrow'}}
 checkpoint=SaveCheckpoint(m.ROOT/'data'/'znl-checkpoints',plan);checkpoint.write('11-17')
 a=Fake()
 try:a.execute(plan)
 except RuntimeError:pass
 else:raise AssertionError('uncertain save must not create')
 assert a.saved and a.calls==[]
 recovered=Fake();recovered.find_saved_receipt=lambda name:'RQ456'
 assert recovered.execute(plan)=='RQ456' and recovered.calls==[True]
 with desktop_lock(tmp):
  try:
   with desktop_lock(tmp):raise AssertionError('must not acquire twice')
  except RuntimeError:pass
 with desktop_lock(tmp):pass
 checkpoint.write('11-17','RQ123');a=Fake();assert a.execute(plan)=='RQ123' and a.calls==[True]
 b=Fake();assert b.execute({**plan,'state':'confirmed','receipt':'RQ123'})=='RQ123' and b.calls==[True]
 class Flaky(Fake):
  def __init__(self):super().__init__();self.restarts=[]
  def execute_once(self,p,validate_only=False,verify_only=False):
   self.calls.append(verify_only)
   if len(self.calls)==1:raise m.ERPSystemError('system error')
   return 'ok'
  def restart(self,read_only=False):self.restarts.append(read_only)
 c=Flaky();assert c.execute(plan)=='ok' and c.calls==[True,True] and c.restarts==[True]
 c=Flaky();assert c.execute({**plan,'id':'unsaved'})=='ok' and c.calls==[False,False] and c.restarts==[False]
 try:SaveCheckpoint(checkpoint.directory,{**plan,'data':{'text':'changed'}}).read()
 except RuntimeError:pass
 else:raise AssertionError('changed saved plan must not create')
print('ok')
`;
 const python=join(process.env.USERPROFILE,'.cache/codex-runtimes/codex-primary-runtime/dependencies/python/python.exe');
 const r=spawnSync(python,['-c',script],{encoding:'utf8',windowsHide:true,env:{...process.env,PYTHONIOENCODING:'utf-8'}});
 assert.equal(r.status,0,r.stderr);assert.match(r.stdout,/ok/);
});
