"""Bounded UI observation and durable save checkpoints (no ERP writes)."""
import hashlib
import json
import os
import time
from pathlib import Path
from contextlib import contextmanager


def wait_for(read, accept, timeout=20, interval=.3, transient=(), clock=time.monotonic, sleep=time.sleep):
    deadline=clock()+timeout
    while True:
        try:
            value=read()
            if accept(value):return value
        except transient:pass
        if clock()>=deadline:raise RuntimeError('等待正能量界面刷新超时，未重复执行写入')
        sleep(interval)


def collect_pages(snapshot, turn, transient=()):
    """Each turn is issued once; retries only observe, never double-click next."""
    page=wait_for(snapshot,lambda p:bool(p['rows']),transient=transient)
    for _ in range(200):
        if page['index']==1:break
        old=page;turn('previous')
        page=wait_for(snapshot,lambda p:p['index']==old['index']-1 and p['signature']!=old['signature'],transient=transient)
    else:raise RuntimeError('正能量无法回到第一页')
    rows=[];seen=set();total=page['total']
    for index in range(1,total+1):
        if page['index']!=index or page['total']!=total:raise RuntimeError('正能量分页范围发生变化')
        for row in page['rows']:
            sku=row['客户料号']
            if not sku or sku in seen:raise RuntimeError('正能量分页出现重复或空SKU')
            seen.add(sku);rows.append(row)
        if index==total:return rows
        old=page;turn('next')
        page=wait_for(snapshot,lambda p:p['index']==index+1 and p['signature']!=old['signature'],transient=transient)
    raise RuntimeError('正能量分页范围无效')


class SaveCheckpoint:
    def __init__(self,directory,plan):
        self.directory=Path(directory)
        self.path=self.directory/(hashlib.sha256(plan['id'].encode()).hexdigest()+'.json')
        self.digest=hashlib.sha256(plan['data']['text'].encode()).hexdigest()
        self.plan_id=plan['id']

    def read(self):
        if not self.path.exists():return None
        value=json.loads(self.path.read_text(encoding='utf-8'))
        if value['digest']!=self.digest:raise RuntimeError('已保存任务内容变化，禁止重新建单')
        return value

    def write(self,name,receipt=None):
        self.directory.mkdir(parents=True,exist_ok=True)
        value={'planId':self.plan_id,'digest':self.digest,'name':name,'receipt':receipt,'saveStarted':True}
        temporary=self.path.with_suffix('.tmp')
        with temporary.open('w',encoding='utf-8') as output:
            json.dump(value,output,ensure_ascii=False);output.flush();os.fsync(output.fileno())
        os.replace(temporary,self.path)


@contextmanager
def desktop_lock(directory):
    """One local worker owns ERP mouse/keyboard; OS releases lock after a crash."""
    import msvcrt
    path=Path(directory)/'desktop.lock';path.parent.mkdir(parents=True,exist_ok=True)
    with path.open('a+b') as handle:
        if path.stat().st_size==0:handle.write(b'0');handle.flush()
        handle.seek(0)
        try:msvcrt.locking(handle.fileno(),msvcrt.LK_NBLCK,1)
        except OSError:raise RuntimeError('正能量已有执行程序占用，未启动重复任务')
        try:yield
        finally:handle.seek(0);msvcrt.locking(handle.fileno(),msvcrt.LK_UNLCK,1)
