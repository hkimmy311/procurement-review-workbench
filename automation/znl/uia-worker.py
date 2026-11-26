"""ZNL desktop workflow through Windows accessibility patterns, without a chat model."""
import csv
import ctypes
from ctypes import wintypes
import io
import json
from pathlib import Path
import subprocess
import sys
import time
import re
from _ctypes import COMError
sys.path.insert(0,str(Path(__file__).resolve().parent))
from price_guard import verify_patch,verify_identity
from reliability import wait_for,collect_pages,SaveCheckpoint,desktop_lock
from urllib.request import Request, urlopen

ROOT=Path(__file__).resolve().parents[2]
sys.coinit_flags=0
sys.path.insert(0,str(ROOT/'data/python-packages'))
import uiautomation as auto

u=ctypes.windll.user32
u.FindWindowW.argtypes=[wintypes.LPCWSTR,wintypes.LPCWSTR]
u.FindWindowW.restype=wintypes.HWND
u.WindowFromPoint.argtypes=[wintypes.POINT]
u.WindowFromPoint.restype=wintypes.HWND
u.GetForegroundWindow.restype=wintypes.HWND
HEADERS=['型号','品牌','封装','需求量','客户料号','单位','客户接受价','客户备注']
CLIENT_FIELD='请输入客户简称或拼音字母,并按回车键查询'
PASTE_FIELD='请粘贴要导入到表格的数据 (如下所示)型号 品牌 数量LM358 ST 5000'

class ERPSystemError(RuntimeError):pass

def api(path,body=None):
    data=json.dumps({'actor':'本机执行程序',**body},ensure_ascii=False).encode() if body is not None else None
    return json.load(urlopen(Request('http://127.0.0.1:3210/api/'+path,data=data,headers={'Content-Type':'application/json'}),timeout=20))

def cached_children(element):
    elements=element.GetCachedChildren()
    return [elements.GetElement(i) for i in range(elements.Length)] if elements else []

def cached_cell_text(element):
    # The grid keeps its original aria/name on the data item after editing.
    # Descendant text reflects the value actually rendered in the cell.
    children=cached_children(element)
    if element.CachedControlType==50020:return element.CachedName
    if children:return ' '.join(value for child in children if (value:=cached_cell_text(child)))
    return '' if element.CachedControlType in (50029,50025,50026) else element.CachedName

class Desktop:
    def __init__(self):
        self.client=auto.uiautomation._AutomationClient.instance().IUIAutomation
        self.saved=False
        self.owned=False
        self.root=None
        self.ensure_application()

    def bind(self):
        handle=next((h for title in ['正能量ERP','正能量ERP - 用户登录'] if (h:=u.FindWindowW(None,title)) and u.IsWindowVisible(h)),None)
        if handle and u.IsIconic(handle):u.ShowWindow(handle,9);time.sleep(.3)
        self.root=auto.ControlFromHandle(handle) if handle else None
        return self.root

    def find(self,name,scope=None,kind=None):
        root=scope or self.root
        if root is None:return None
        condition=self.client.CreatePropertyCondition(30005,name)
        if name in ['展开','收起']:
            condition=self.client.CreateOrCondition(condition,self.client.CreatePropertyCondition(30005,' '+name))
        if kind:condition=self.client.CreateAndCondition(condition,self.client.CreatePropertyCondition(30003,kind))
        return auto.Control.CreateControlFromElement(root.Element.FindFirst(4,condition))

    def all(self,kind,scope=None,name=None):
        root=scope or self.root
        condition=self.client.CreatePropertyCondition(30003,kind)
        if name is not None:condition=self.client.CreateAndCondition(condition,self.client.CreatePropertyCondition(30005,name))
        elements=root.Element.FindAll(4,condition)
        return [auto.Control.CreateControlFromElement(elements.GetElement(i)) for i in range(elements.Length)]

    def wait(self,name,scope=None,timeout=20,kind=None):
        deadline=time.monotonic()+timeout
        while time.monotonic()<deadline:
            control=self.find(name,scope,kind)
            if control:return control
            time.sleep(.2)
        raise RuntimeError('正能量等待超时：'+name)

    def invoke(self,control):
        if isinstance(control,str):control=self.wait(control)
        pattern=control.GetPattern(auto.PatternId.InvokePattern)
        if pattern:pattern.Invoke();return
        legacy=control.GetLegacyIAccessiblePattern()
        if legacy and legacy.DefaultAction:
            legacy.DoDefaultAction();return
        if control.NativeWindowHandle:
            self.click_native(control);return
        raise RuntimeError('正能量控件没有可执行的点击动作：'+control.Name)

    def click_native(self,control,double=False):
        handle=self.root.NativeWindowHandle
        bounds=control.BoundingRectangle
        if control.IsOffscreen or bounds.width()<=0 or bounds.height()<=0:raise RuntimeError('正能量控件不可见，已停止点击')
        x,y=int((bounds.left+bounds.right)/2),int((bounds.top+bounds.bottom)/2)
        try:
            u.SetWindowPos(handle,ctypes.c_void_p(-1),0,0,0,0,0x13)
            u.SetForegroundWindow(handle);time.sleep(.15)
            u.SetCursorPos(x,y)
            hit=u.WindowFromPoint(wintypes.POINT(x,y))
            actual,expected=wintypes.DWORD(),wintypes.DWORD()
            u.GetWindowThreadProcessId(hit,ctypes.byref(actual));u.GetWindowThreadProcessId(handle,ctypes.byref(expected))
            if not actual.value or actual.value!=expected.value:raise RuntimeError('正能量操作区域被其他程序遮挡，已停止点击')
            for _ in range(2 if double else 1):
                u.mouse_event(2,0,0,0,0);time.sleep(.05);u.mouse_event(4,0,0,0,0);time.sleep(.08)
            time.sleep(.2)
        finally:u.SetWindowPos(handle,ctypes.c_void_p(-2),0,0,0,0,0x13)

    def value(self,control):
        return control.GetPattern(auto.PatternId.ValuePattern).Value

    def set(self,control,value,clipboard_first=False):
        name=control.Name
        if name!=PASTE_FIELD and '\n' not in str(value):
            control.GetPattern(auto.PatternId.ValuePattern).SetValue(str(value))
        else:
            if not clipboard_first:
                try:
                    control.GetPattern(auto.PatternId.ValuePattern).SetValue(str(value))
                    if self.value(control).replace('\r\n','\n')==str(value).replace('\r\n','\n'):return
                except (COMError,ValueError,AttributeError):pass
            self.click_native(control)
            focused=auto.GetFocusedControl()
            if not focused or not self.client.CompareElements(focused.Element,control.Element):
                raise RuntimeError('实际焦点未落在正能量粘贴框，已停止输入')
            previous=self.value(control)
            if not auto.SetClipboardText(str(value)):raise RuntimeError('写入粘贴板失败，尚未导入')
            keys='{Ctrl}a{Ctrl}v' if previous else '{Ctrl}v'
            auto.SendKeys(keys,charMode=False,waitTime=1)
        deadline=time.monotonic()+8
        observed=[]
        while time.monotonic()<deadline:
            self.bind();observed=[]
            try:fields=self.all(50004)
            except ValueError:time.sleep(.2);continue
            for field in fields:
                try:
                    text=self.value(field)
                    observed.append({'name':field.Name[:55],'lines':len(text.splitlines()),'length':len(text)})
                    if (not name or name==PASTE_FIELD or field.Name==name) and text.replace('\r\n','\n')==str(value).replace('\r\n','\n'):return
                except (AttributeError,ValueError):pass
            time.sleep(.2)
        (ROOT/'data'/'temporary'/'znl-paste-fields.json').write_text(json.dumps({'expectedLines':len(str(value).splitlines()),'fields':observed},ensure_ascii=False),encoding='utf-8')
        raise RuntimeError('正能量文本完整回读失败：'+name+'，尚未保存')

    def dialog(self,title,required):
        from _ctypes import COMError
        deadline=time.monotonic()+20
        while time.monotonic()<deadline:
            try:
                self.bind();control=self.find(title)
                self.raise_system_error()
                for _ in range(8):
                    if control is None:break
                    if self.find(required,control):return control
                    control=control.GetParentControl()
            except (COMError,ValueError):pass
            time.sleep(.3)
        raise RuntimeError('正能量弹窗结构不一致：'+title)

    def raise_system_error(self):
        if self.find('系统错误，请联系管理员!') or self.find('系统错误，请联系管理员！'):
            raise ERPSystemError('正能量系统错误，请联系管理员')

    def ensure_application(self):
        config=json.loads((ROOT/'config.local.json').read_text(encoding='utf-8-sig'))
        if not self.bind():
            executable=config.get('znl',{}).get('executable','')
            if not executable or not Path(executable).is_file():raise RuntimeError('请配置正能量程序路径znl.executable')
            running=subprocess.run(['tasklist','/FI','IMAGENAME eq '+Path(executable).name,'/FO','CSV','/NH'],capture_output=True,encoding='utf-8',errors='replace',creationflags=subprocess.CREATE_NO_WINDOW).stdout
            if Path(executable).name.lower() not in running.lower():
                subprocess.Popen([executable],cwd=str(Path(executable).parent),creationflags=subprocess.CREATE_NO_WINDOW)
        deadline=time.monotonic()+60
        submitted=False
        while time.monotonic()<deadline:
            for window in auto.GetRootControl().GetChildren():
                if window.Name!='提示':continue
                text=''.join(control.Name for control in self.all(50020,window))
                if '正能量ERP' in text and '运行' in text and '程序' in text:
                    confirm=self.find('确定',window,50000)
                    if confirm:self.invoke(confirm)
            if not self.bind():time.sleep(.3);continue
            skip=next((self.find(name) for name in ['暂不绑定','跳过','暂时跳过'] if self.find(name)),None)
            if skip:self.invoke(skip);time.sleep(.3);continue
            if self.root.Name=='正能量ERP':
                if self.find('添加新需求'):return
                top=self.root.BoundingRectangle.top
                button=next((c for c,_ in auto.WalkControl(self.root,maxDepth=5) if c.Name=='配单' and c.ControlTypeName=='ButtonControl' and not c.IsOffscreen and c.BoundingRectangle.top<top+70),None)
                if button:
                    self.click_native(button);self.wait('添加新需求',timeout=30);return
                if self.find('添加新需求'):return
            else:
                skip=next((self.find(name) for name in ['暂不绑定','跳过','暂时跳过'] if self.find(name)),None)
                if skip:self.invoke(skip)
                elif not submitted:
                    login=next((button for button in self.all(50000) if button.Name.replace(' ','')=='登录'),None)
                    if login:self.invoke(login);submitted=True
            time.sleep(.4)
        raise RuntimeError('正能量未进入配单页；请检查客户端登录或系统错误')

    def close_owned(self):
        if not self.owned or self.saved:return
        for _ in range(3):
            title='选择客户' if self.find('选择客户') else '新增客户需求' if self.find('新增客户需求') else None
            if not title:break
            scope=self.dialog(title,'确认' if title=='选择客户' else '保存并关闭')
            close=self.find('Close',scope,50000)
            if not close:break
            self.invoke(close)
        self.owned=False

    def table(self,scope,staged=False):
        pending=None
        for table in self.all(50036,scope):
            grid=table.GetGridPattern()
            if not grid:continue
            if grid.RowCount==1 and grid.ColumnCount>=8:
                rows=table.GetChildren()
                names=[cell.Name.lstrip('*') for cell in rows[0].GetChildren() if cell.ControlTypeName=='HeaderControl'] if rows else []
                if all(name in names for name in HEADERS):pending=names;continue
            if pending:
                if grid.ColumnCount>=8:return table,pending
                if grid.RowCount==1 and grid.ColumnCount==1:continue
        raise RuntimeError('正能量完整物料表未找到')

    def read_table(self,table,headers):
        cache=self.client.CreateCacheRequest();cache.TreeScope=7
        cache.AddProperty(30005);cache.AddProperty(30003)
        rows=cached_children(table.Element.BuildUpdatedCache(cache));result=[]
        for row in rows:
            values=[cached_cell_text(cell) for cell in cached_children(row)]
            if not values or not any(values):continue
            if len(values)<max(headers.index(name) for name in HEADERS)+1:raise RuntimeError('正能量物料列数不足')
            record={name:values[headers.index(name)] for name in HEADERS}
            if not record['客户料号']:raise RuntimeError('正能量出现未完整录入的客户料号')
            result.append(record)
        return result

    def read_full_table(self,table,headers):
        cache=self.client.CreateCacheRequest();cache.TreeScope=7;cache.AddProperty(30005);cache.AddProperty(30003)
        result=[]
        for row in cached_children(table.Element.BuildUpdatedCache(cache)):
            values=[cached_cell_text(cell) for cell in cached_children(row)]
            if not values or not any(values):continue
            record={header:values[i] for i,header in enumerate(headers) if header and i<len(values)}
            if not record.get('客户料号'):raise RuntimeError('完整物料快照缺少客户料号')
            result.append(record)
        return result

    def cell_text(self,control):
        cache=self.client.CreateCacheRequest();cache.TreeScope=7;cache.AddProperty(30005);cache.AddProperty(30003)
        return cached_cell_text(control.Element.BuildUpdatedCache(cache))

    def data_item(self,control):
        for _ in range(8):
            if control.ControlType==50029:return control
            control=control.GetParentControl()
        raise RuntimeError('正能量可见文字没有对应表格单元格')

    def text(self,rows):
        output=io.StringIO(newline='');writer=csv.DictWriter(output,fieldnames=HEADERS,delimiter='\t',lineterminator='\r\n')
        writer.writeheader();writer.writerows(rows);return output.getvalue()

    def check(self,plan,rows,phase):
        result=api('reconcile/plan',{'planId':plan['id'],'day':plan['day'],'text':self.text(rows),'phase':phase})
        if not result['passed']:raise RuntimeError('正能量'+phase+'逐行核对不一致，请查看数据核对记录')
        return result

    def check_local(self,plan,rows):
        actual={r['客户料号']:r for r in rows}
        if len(actual)!=len(rows) or len(rows)!=len(plan['data']['rows']):raise RuntimeError('未保存验证的物料行数或客户料号不一致')
        for wanted in plan['data']['rows']:
            found=actual.get(wanted['sku'])
            if not found:raise RuntimeError('未保存验证缺少客户料号')
            for name,key in [('型号','model'),('品牌','brand'),('封装','packaging'),('客户备注','comment')]:
                if found[name].strip().upper()!=str(wanted.get(key) or '').strip().upper():raise RuntimeError('未保存验证字段不一致：'+name)
            for name,key in [('需求量','quantity'),('单位','unit'),('客户接受价','price')]:
                value=wanted.get(key);raw=found[name].strip()
                if value is None and raw=='':continue
                if value is None or not raw or abs(float(raw)-float(value))>1e-8:raise RuntimeError('未保存验证数值不一致：'+name)

    def select_receipt(self,receipt):
        self.bind()
        search=self.wait('输入BOM名称 、客户名称 、单号',kind=50004)
        self.set(search,receipt);self.invoke('搜索')
        wait_for(lambda:self.find(receipt,kind=50020),bool,transient=(COMError,ValueError))
        all_material=self.find('所有物料',kind=50002)
        if all_material and all_material.GetTogglePattern().ToggleState:all_material.GetTogglePattern().Toggle()
        model=self.find('请输入型号',kind=50004)
        if model and self.value(model):self.set(model,'')
        self.invoke(self.wait(receipt,kind=50020))
        time.sleep(1)

    def material_pager(self):
        # Start from the small material toolbar, not the entire 100-row grid.
        self.bind();parent=self.find('请输入型号',kind=50004)
        if not parent:raise ValueError('物料查询栏尚未就绪')
        for _ in range(12):
            parent=parent.GetParentControl();buttons=self.all(50000,parent)
            next_button=next((b for b in buttons if b.Name=='\ue6e0'),None)
            if next_button:return next_button.GetParentControl()
        raise RuntimeError('正能量物料分页器未找到')

    def page_number(self):
        pager=self.material_pager()
        text=''.join(c.Name for c in self.all(50020,pager))
        match=re.fullmatch(r'\s*(\d+)\s*/\s*(\d+)\s*',text)
        if not match:raise ValueError('物料页码尚未就绪')
        index,total=map(int,match.groups())
        if not 1<=index<=total<=200:raise ValueError('物料页码无效')
        return index,total

    def page_snapshot(self,full=False):
        self.raise_system_error()
        before=self.page_number();table,headers=self.table(self.root)
        rows=self.read_full_table(table,headers) if full else self.read_table(table,headers)
        if self.page_number()!=before:raise ValueError('读取时分页发生变化')
        return {'index':before[0],'total':before[1],'rows':rows,'signature':tuple(r['客户料号'] for r in rows)}

    def turn_material_page(self,direction):
        pager=wait_for(self.material_pager,bool,transient=(COMError,ValueError))
        button=self.find('\ue6de' if direction=='previous' else '\ue6e0',pager,50000)
        if not button or not button.IsEnabled:raise RuntimeError('物料翻页按钮未就绪')
        self.invoke(button)

    def read_saved(self,receipt,full=False):
        self.select_receipt(receipt)
        return collect_pages(lambda:self.page_snapshot(full),self.turn_material_page,transient=(COMError,ValueError))

    def edit_cell(self,form,sku,header,value):
        if any(c in str(value) for c in ['\t','\r','\n']):raise RuntimeError('补价备注包含换行或制表符，请人工核对该行')
        table,headers=self.table(form);target=None
        sku_cell=self.find(sku,table,50020)
        if sku_cell:
            sku_cell=self.data_item(sku_cell)
            cells=sku_cell.GetParentControl().GetChildren()
            if self.cell_text(cells[headers.index('客户料号')])==sku:target=cells[headers.index(header)]
        if target is None:raise RuntimeError('编辑表中没有补价SKU：'+sku)
        scrolling=target.GetPattern(auto.PatternId.ScrollItemPattern)
        if scrolling:scrolling.ScrollIntoView();time.sleep(.1)
        self.click_native(target,double=True)
        bounds=target.BoundingRectangle;deadline=time.monotonic()+4;editor=None
        while time.monotonic()<deadline:
            candidates=[]
            for field in self.all(50004,form):
                rect=field.BoundingRectangle;pattern=field.GetPattern(auto.PatternId.ValuePattern)
                if field.IsOffscreen or not pattern:continue
                if bounds.left<=(rect.left+rect.right)/2<=bounds.right and bounds.top<=(rect.top+rect.bottom)/2<=bounds.bottom:candidates.append(field)
            if len(candidates)==1:editor=candidates[0];break
            time.sleep(.1)
        if editor is None:raise RuntimeError('双击后没有找到对应单元格的编辑框：'+sku+' '+header)
        # Double-click already focuses the inline editor. UIA SetFocus on this
        # CEF control can instead focus the document and close the editor.
        input_focus=auto.GetFocusedControl().ControlTypeName
        escaped=''.join('{{}' if c=='{' else '{}}' if c=='}' else c for c in str(value))
        auto.SendKeys('{Ctrl}a{Back}',charMode=False,interval=.02,waitTime=.1)
        if escaped:auto.SendKeys(escaped,charMode=True,interval=.01,waitTime=.1)
        value_pattern=editor.GetPattern(auto.PatternId.ValuePattern)
        typed_value=value_pattern.Value if value_pattern else '编辑框已提交'
        if value_pattern:auto.SendKeys('{Enter}',waitTime=.2)
        self.click_native(self.wait('请输入型号',kind=50004))
        deadline=time.monotonic()+4;raw=''
        while time.monotonic()<deadline:
            raw=self.cell_text(target).strip()
            if header=='客户接受价':
                try:
                    if abs(float(raw)-float(value))<1e-8:return
                except ValueError:pass
            elif raw==str(value).strip():return
            time.sleep(.1)
        self.root.CaptureToImage(str(ROOT/'data/temporary/znl-price-editor.png'),captureCursor=True)
        (ROOT/'data/temporary/znl-price-editor.json').write_text(json.dumps({'wanted':str(value),'actual':raw,'typed':typed_value,'inputFocus':input_focus,'targetTree':[{'name':c.Name,'type':c.ControlTypeName,'depth':d,'value':c.GetPattern(auto.PatternId.ValuePattern).Value if c.GetPattern(auto.PatternId.ValuePattern) else None} for c,d in auto.WalkControl(target,maxDepth=4)],'focus':{'name':auto.GetFocusedControl().Name,'type':auto.GetFocusedControl().ControlTypeName}},ensure_ascii=False),encoding='utf-8')
        raise RuntimeError('正能量补价单元格回读不一致：'+sku+' '+header)

    def locate_material(self,sku):
        table,headers=self.table(self.root);parent=table;pager=None
        for _ in range(12):
            parent=parent.GetParentControl()
            if any(b.Name=='\ue6e0' for b in self.all(50000,parent)):pager=parent;break
        if pager is None:raise RuntimeError('正能量物料分页器未找到')
        def button(name):return next(b for b in self.all(50000,pager) if b.Name==name)
        for _ in range(200):
            previous=button('\ue6de')
            if not previous.IsEnabled:break
            self.invoke(previous);time.sleep(.25)
        for _ in range(200):
            table,headers=self.table(self.root)
            rows=self.read_full_table(table,headers)
            if any(r['客户料号']==sku for r in rows):return table,headers,rows,pager
            nxt=button('\ue6e0')
            if not nxt.IsEnabled:break
            self.invoke(nxt);time.sleep(.35)
        raise RuntimeError('正能量物料表没有目标SKU：'+sku)

    def reload_saved(self,receipt):
        search=self.find('输入BOM名称 、客户名称 、单号',kind=50004)
        if search:self.set(search,receipt);self.invoke('搜索');time.sleep(.8)
        return self.read_saved(receipt,full=True)

    def fill_prices(self,plan,changes,validate_only=False):
        if not changes:raise RuntimeError('补价没有目标行')
        if self.find('新增客户需求') or self.find('修改客户需求'):raise RuntimeError('正能量存在未保存编辑，暂停补价')
        before=self.reload_saved(plan['receipt']);verify_patch(before,before,[])
        if plan.get('expectedRows'):verify_identity(before,plan['expectedRows'])
        elif not validate_only:raise RuntimeError('补价缺少已登记原BOM的物料清单，已停止')
        lookup={r['客户料号']:r for r in before};saved=[];adopted=[];pending={c['sku']:c for c in changes}
        if len(pending)!=len(changes) or not pending.keys()<=lookup.keys():raise RuntimeError('补价目标客户料号重复或不在原BOM中')
        while pending:
            sku=next(iter(pending))
            table,headers,page,pager=self.locate_material(sku)
            page_updates=[]
            try:
                for row in page:
                    sku=row['客户料号']
                    if sku not in pending:continue
                    change=pending.pop(sku);raw=row['客户接受价'].strip();memo=row['客户备注']
                    if raw and not validate_only:
                        adopted.append({'sku':sku,'price':float(raw.replace(',','')),'comment':memo,'previousComment':memo,'adopted':True});continue
                    suffix=change.get('commentSuffix','');base=memo.strip();comment=base if not suffix or base.endswith(suffix) else '；'.join(v for v in [base,suffix] if v)
                    update={**change,'previousComment':memo,'comment':comment}
                    self.edit_cell(self.root,sku,'客户接受价',str(change['price']))
                    if memo!=comment:self.edit_cell(self.root,sku,'客户备注',comment)
                    page_updates.append(update)
                table,headers=self.table(self.root);staged=self.read_full_table(table,headers);verify_patch(page,staged,page_updates)
            except Exception:
                self.reload_saved(plan['receipt'])
                raise
            if not page_updates:continue
            if validate_only:
                after=self.reload_saved(plan['receipt']);digest=verify_patch(before,after,[])
                return {'receipt':plan['receipt'],'validated':True,'verified':True,'protectedUnchanged':True,'protectedDigest':digest,'updates':[]}
            save=self.find('保存',pager)
            if not save:raise RuntimeError('物料表分页旁的保存按钮未找到')
            self.saved=True;self.invoke(save);time.sleep(.5);saved.extend(page_updates)
            after=self.reload_saved(plan['receipt']);verify_patch(before,after,saved)
        after=self.reload_saved(plan['receipt']);digest=verify_patch(before,after,saved)
        return {'receipt':plan['receipt'],'verified':True,'protectedUnchanged':True,'protectedDigest':digest,'updates':saved+adopted}

    def restart(self,read_only=False):
        if self.saved and not read_only:raise RuntimeError('已进入保存，禁止自动重启客户端，请先查单')
        self.close_owned()
        if self.find('新增客户需求') or self.find('修改客户需求'):raise RuntimeError('客户端存在其他未保存编辑，禁止自动重启')
        config=json.loads((ROOT/'config.local.json').read_text(encoding='utf-8-sig'))
        executable=config.get('znl',{}).get('executable','')
        if Path(executable).name.lower()!='znlerp_mini.exe':raise RuntimeError('正能量程序路径不符合恢复配置')
        subprocess.run(['taskkill','/IM',Path(executable).name,'/T','/F'],capture_output=True,creationflags=subprocess.CREATE_NO_WINDOW)
        self.root=None;time.sleep(.5);self.ensure_application()

    def paste_area(self,form):
        # CEF exposes the hidden textarea even when this section is collapsed.
        # Check the expand toggle first, not merely the existence of the field.
        attempts=0;last_click=0
        def visible_field():
            nonlocal attempts,last_click
            self.bind();current=self.dialog('新增客户需求','保存并关闭')
            expand=self.find('展开',current)
            if expand and not expand.IsOffscreen:
                if attempts<3 and time.monotonic()-last_click>=2:
                    attempts+=1;last_click=time.monotonic()
                    if attempts==1:
                        self.invoke(expand.GetParentControl())
                    else:
                        self.click_native(expand)
                return None
            field=self.find(PASTE_FIELD,current,kind=50004)
            if not field:
                # A populated textarea can lose its placeholder in the accessibility tree.
                candidates=[edit for edit in self.all(50004,current)
                            if not edit.IsOffscreen and self.value(edit).splitlines()[:1]==['\t'.join(HEADERS)]]
                if len(candidates)==1:field=candidates[0]
            if not field or field.IsOffscreen:return None
            bounds=field.BoundingRectangle
            return field if bounds.width()>0 and bounds.height()>0 else None
        return wait_for(visible_field,bool,transient=(COMError,ValueError))

    def import_paste(self,form,lines):
        expected=list(csv.DictReader(io.StringIO('\n'.join(lines)),delimiter='\t'))
        for offset in range(1,len(lines),200):
            self.bind();form=self.dialog('新增客户需求','保存并关闭')
            # set replaces the entire buffer and checks its contents before returning.
            # Clearing separately causes another CEF redraw between expand and paste.
            self.set(self.paste_area(form),'\r\n'.join([lines[0],*lines[offset:offset+200]]),clipboard_first=offset>1)
            self.bind();form=self.dialog('新增客户需求','保存并关闭')
            self.invoke(self.wait('自动匹配列名',form))
            def mapped():
                self.bind();current=self.dialog('新增客户需求','保存并关闭')
                mapping=[self.value(field) for field in self.all(50004,current,'选择列')]
                return mapping[:8]==HEADERS and not any(mapping[8:])
            wait_for(mapped,bool,transient=(COMError,ValueError))
            form=self.dialog('新增客户需求','保存并关闭')
            self.invoke(self.wait('添加到表格',form))
            self.wait_staged([r['客户料号'] for r in expected[:offset-1+200]])

    def wait_staged(self,skus):
        def read():
            self.bind();form=self.dialog('新增客户需求','保存并关闭')
            table,headers=self.table(form,True);rows=self.read_table(table,headers)
            actual=[r['客户料号'] for r in rows]
            if len(actual)>len(skus) or len(set(actual))!=len(actual):
                raise RuntimeError('分段追加出现重复或多余行，尚未保存')
            return actual
        wait_for(read,lambda actual:len(actual)==len(skus) and set(actual)==set(skus),transient=(COMError,ValueError))

    def execute(self,plan,validate_only=False,verify_only=False):
        checkpoint=SaveCheckpoint(ROOT/'data'/'znl-checkpoints',plan)
        prior=checkpoint.read()
        if plan.get('receipt') or prior:
            self.saved=True
            receipt=plan.get('receipt') or prior.get('receipt')
            if not receipt:
                receipt=self.find_saved_receipt(prior['name'])
                if not receipt:raise RuntimeError('上次已进入保存但未查到单号，禁止重复录入，请先查单')
                checkpoint.write(prior['name'],receipt)
            plan={**plan,'receipt':receipt,'name':(prior or {}).get('name',plan['name'])}
            verify_only=True
        elif plan.get('state') not in (None,'prepared'):
            raise RuntimeError('单据已处理，禁止重新录入')
        for attempt in range(2):
            try:
                self.raise_system_error()
                return self.execute_once(plan,validate_only,verify_only)
            except ERPSystemError:
                if attempt:raise
                if self.saved:
                    prior=checkpoint.read()
                    receipt=plan.get('receipt') or (prior or {}).get('receipt')
                    if not receipt:raise RuntimeError('保存阶段系统错误，单号不明，禁止重新建单')
                    self.restart(read_only=True)
                    plan={**plan,'receipt':receipt};verify_only=True
                else:self.restart()

    def find_saved_receipt(self,name):
        if self.find('新增客户需求') or self.find('修改客户需求'):
            raise RuntimeError('保存现场仍有编辑窗口，禁止再次保存或新建')
        self.set(self.wait('输入BOM名称 、客户名称 、单号',kind=50004),name)
        self.invoke('搜索')
        def read():
            self.bind();matches=self.all(50020,name=name)
            if len(matches)!=1:return None
            row=self.data_item(matches[0]).GetParentControl()
            values=[self.cell_text(c) for c in row.GetChildren()]
            receipts=[v for v in values if re.fullmatch(r'RQ\d+',v)]
            return receipts[0] if 'ZB' in values and name in values and len(receipts)==1 else None
        return wait_for(read,bool,transient=(COMError,ValueError))

    def execute_once(self,plan,validate_only=False,verify_only=False):
        if self.find('新增客户需求') or self.find('修改客户需求'):raise RuntimeError('正能量有尚未处理的编辑窗口，请先核实')
        if verify_only:
            rows=self.read_saved(plan['receipt']);checked=self.check(plan,rows,'保存后')
            return {'receipt':plan['receipt'],'count':len(rows),'name':plan['name'],'verified':checked['passed'],'actualText':self.text(rows)}
        name=plan['name'];parts=name.split('-');base='-'.join(parts[:2]);start=int(parts[2]) if len(parts)==3 and parts[2].isdigit() else 1
        search=self.find('输入BOM名称 、客户名称 、单号',kind=50004)
        if search:
            self.set(search,base);self.invoke('搜索');time.sleep(.4)
        for suffix in range(start,start+100):
            name=base if suffix==1 else base+'-'+str(suffix)
            if not self.find(name,kind=50020):break
        else:raise RuntimeError('当天BOM名称重名过多')
        self.invoke('添加新需求');self.owned=True
        form=self.dialog('新增客户需求','保存并关闭')
        return self.populate_form(plan,name,form,validate_only)

    def populate_form(self,plan,name,form,validate_only=False):
        customer=self.wait(CLIENT_FIELD,form,kind=50004)
        self.set(customer,'ZB')
        auto.SendKeys('{Enter}',charMode=False,waitTime=1)
        self.bind();form=self.dialog('新增客户需求','保存并关闭')
        if self.value(self.wait(CLIENT_FIELD,form,kind=50004))!='ZB':
            raise RuntimeError('客户ZB输入确认失败，尚未保存')
        return self.populate_rows(plan,name,validate_only)

    def populate_rows(self,plan,name,validate_only=False):
        self.bind();form=self.dialog('新增客户需求','保存并关闭')
        fields=self.all(50004,form)
        bom=next((field for field in fields if self.value(field) in ('<未命名>',name)),None)
        if not bom:raise RuntimeError('BOM名称输入框未找到')
        self.set(bom,name)
        lines=plan['data']['text'].splitlines();expected=len(plan['data']['rows'])
        if len(lines)-1!=expected:raise RuntimeError('本机草稿行数与文本不同')
        self.import_paste(form,lines)
        self.bind();form=self.dialog('新增客户需求','保存并关闭')
        table,headers=self.table(form,True);staged=self.read_table(table,headers)
        if validate_only:
            self.check_local(plan,staged)
            self.close_owned();return {'validated':True,'count':len(staged),'name':name,'saved':False}
        self.check(plan,staged,'保存前')
        current=api('plan?id='+plan['id'])
        if not current or current['state']!='prepared' or current['data']['text']!=plan['data']['text']:raise RuntimeError('审核台草稿已变化，尚未保存')
        self.saved=True
        checkpoint=SaveCheckpoint(ROOT/'data'/'znl-checkpoints',plan)
        checkpoint.write(name)
        self.invoke(self.wait('保存并关闭',form))
        deadline=time.monotonic()+20
        while self.find('新增客户需求') and time.monotonic()<deadline:time.sleep(.3)
        if self.find('新增客户需求'):raise RuntimeError('保存后编辑窗口未关闭，请检查系统提示并查单')
        deadline=time.monotonic()+25;receipt=None
        while time.monotonic()<deadline:
            item=self.find(name,kind=50020)
            if item:
                row=self.data_item(item).GetParentControl()
                for cell in row.GetChildren():
                    value=self.cell_text(cell)
                    if value.startswith('RQ') and value[2:].isdigit():receipt=value;break
            if receipt:break
            time.sleep(.4)
        if not receipt:raise RuntimeError('正能量保存后未读到单号，请先查单')
        checkpoint.write(name,receipt)
        actual=self.read_saved(receipt)
        checked=self.check(plan,actual,'保存后')
        return {'receipt':receipt,'name':name,'count':len(actual),'verified':checked['passed'],'actualText':self.text(actual)}

if __name__=='__main__':
    app=None
    try:
        payload=json.load(sys.stdin)
        with desktop_lock(ROOT/'data'/'znl-checkpoints'):
            app=Desktop()
            if payload.get('mode')=='znl_price':result=app.fill_prices(payload['plan'],payload['changes'],payload.get('validateOnly',False))
            else:result=app.execute(payload['plan'],payload.get('validateOnly',False),payload.get('verifyOnly',False))
        print(json.dumps(result,ensure_ascii=False))
    except Exception as error:
        import traceback
        diagnostic=ROOT/'data'/'temporary'/'znl-last-error.txt'
        diagnostic.parent.mkdir(parents=True,exist_ok=True)
        diagnostic.write_text(traceback.format_exc(),encoding='utf-8')
        # Keep an unsaved failed form visible for diagnosis; never silently discard it.
        print(json.dumps({'error':str(error),'safeToRetry':not app or not app.saved},ensure_ascii=False));sys.exit(1)
