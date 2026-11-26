import {closeSaiheAlerts} from './alerts.mjs';
import {buyersVerified} from './verification.mjs';
import {waitForOrderSearch} from './order-search.mjs';
import {reportTaskState,waitForOrderReport} from './report-tasks.mjs';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {spawn} from 'node:child_process';
import {mkdirSync,unlinkSync,existsSync,readFileSync,writeFileSync} from 'node:fs';
import {ROOT,readConfig} from '../../app/core/settings.mjs';

const bundled=join(process.env.USERPROFILE,'.cache/codex-runtimes/codex-primary-runtime/dependencies');
const require=createRequire(join(bundled,'node/node_modules/playwright-core/package.json'));
const {chromium}=require('playwright-core');
const config=readConfig();
const temporary=join(ROOT,'data','temporary');
mkdirSync(temporary,{recursive:true});
const action=process.argv[2];
let context;
let alertTimer;
export async function readJsonProcess(executable,args,input){
 return new Promise((resolve,reject)=>{
  const child=spawn(executable,args,{cwd:ROOT,windowsHide:true,stdio:['pipe','pipe','pipe'],env:{...process.env,PYTHONIOENCODING:'utf-8'}});
  child.stdin.end(input||'');let output='',error='';
  child.stdout.setEncoding('utf8');child.stderr.setEncoding('utf8');
  child.stdout.on('data',part=>output+=part);child.stderr.on('data',part=>error=(error+part).slice(-1000));
  child.on('error',()=>reject(new Error('本地识别程序启动失败')));
  child.on('exit',code=>{if(code){writeFileSync(join(temporary,'vision-last-error.txt'),error);return reject(new Error('本地识别失败，请检查运行环境'));}try{resolve(JSON.parse(output.trim()));}catch{reject(new Error('本地程序返回格式错误'));}});
 });
}
async function loggedIn(page){
 await page.goto(config.saihe?.url||'https://zbyy.irobotbox.com/Manager/index.aspx',{waitUntil:'domcontentloaded'});
 await page.waitForTimeout(800);
 const user=page.locator('#TextAdminName');
 if(await user.count()){
  if(!config.saihe?.username||!config.saihe?.password)throw new Error('请在config.local.json填写saihe.username和saihe.password，用于程序浏览器自动登录');
  for(let attempt=0;attempt<3;attempt++){
   await user.fill(config.saihe.username);
   await page.locator('#TextPassword').fill(config.saihe.password);
   const images=await page.locator('img').evaluateAll(imgs=>imgs.map(img=>({src:img.getAttribute('src'),id:img.id,alt:img.alt,title:img.title})));
   const image=images.find(img=>/valid|checkcode|verify|captcha/i.test(img.src+' '+img.id)||/验证码/.test(img.alt+' '+img.title));
   if(!image)throw new Error('未找到登录验证码图片');
   const imageFile=join(temporary,'captcha.png');
   const locator=image.id?page.locator('[id='+JSON.stringify(image.id)+']'):page.locator('img[src='+JSON.stringify(image.src)+']');
   await locator.screenshot({path:imageFile});
   const python=config.runtime?.python||join(bundled,'python/python.exe');
   let code;
   code=(await readJsonProcess(python,[join(ROOT,'automation/vision/local-vision.py'),'captcha',imageFile])).code;
   if(existsSync(imageFile))unlinkSync(imageFile);
   await page.locator('#txtValidate').fill(code);
   const submit=page.locator('input[type=submit],button[type=submit],#submit,#btnLogin,#Button1').first();
   if(!await submit.count())throw new Error('登录按钮定位待适配');
   await submit.click();
   await page.waitForTimeout(1500);
   if(!await page.locator('#TextPassword').count())break;
   await locator.click().catch(()=>{});
  }
  if(await page.locator('#TextPassword').count())throw new Error('赛盒登录未成功，已停止验证码重试');
 }
}
async function findFrame(page,predicate,timeout=20000){
 const until=Date.now()+timeout;
 while(Date.now()<until){
  for(const frame of page.frames()){
   if(frame.isDetached?.())continue;
   try{if(await predicate(frame))return frame;}catch(error){if(!isFrameNavigationError(error))throw error;}
  }
  await page.waitForTimeout(250);
 }
 throw new Error('赛盒目标页面未加载完成');
}
function isFrameNavigationError(error){return /Frame was detached|frame (?:has been|got) detached|Execution context was destroyed|Cannot find context/i.test(error.message);}
async function clickLabel(page,label){
 const until=Date.now()+20000;
 while(Date.now()<until){
  for(const frame of page.frames()){
   if(frame.isDetached?.())continue;
   try{
    const target=frame.getByText(label,{exact:true});
    if(await target.count()&&await target.first().isVisible()){await target.first().click();return;}
   }catch(error){if(!isFrameNavigationError(error))throw error;}
  }
  await page.waitForTimeout(250);
 }
 throw new Error('赛盒页面未找到 '+label);
}
async function closeAlerts(page){
 for(const frame of page.frames()){
  if(frame.isDetached?.())continue;
  try{await frame.evaluate(closeSaiheAlerts);}catch(error){if(!isFrameNavigationError(error))throw error;}
 }
}
async function openMenu(page,menu,item){
 await closeAlerts(page);
 const frame=await findFrame(page,async f=>await f.getByText(menu,{exact:true}).count()>0);
 await frame.getByText(menu,{exact:true}).first().hover();
 await clickLabel(page,item);
}
async function selectCombo(scope,text){
 return scope.evaluate((root,wanted)=>{
  const jq=window.jQuery;
  for(const select of root.querySelectorAll('select.combobox-f,input.combobox-f')){
   const field=jq(select);
   const options=field.combobox('options');
   const match=field.combobox('getData').find(item=>String(item[options.textField])===wanted);
   if(match){field.combobox('select',match[options.valueField]);return true;}
  }
  throw new Error('下拉选项不存在 '+wanted);
 },text);
}
async function transfer(page,payload){
 const queue=payload.verifySkus?{batch:0,transfer:payload.verifySkus.map(sku=>({sku}))}:await (await fetch('http://127.0.0.1:3210/api/routing/queue')).json();
 if(!queue?.transfer.length)return {verified:[]};
 if(payload.batchId&&queue.batch!==payload.batchId)throw new Error('当前需求批次已变化，请重新审核最新批次');
 await openMenu(page,'产品','产品开发管理');
 const frame=await findFrame(page,async f=>await f.locator('#btnBatch').count()>0);
 if(!await frame.locator('#batchSearch').isVisible())await frame.locator('#btnBatch').click();
 const scope=frame.locator('body');
 await selectCombo(scope,'产品SKU搜索');
 const verified=[];
 for(let offset=0;offset<queue.transfer.length;offset+=25){
  const chunk=queue.transfer.slice(offset,offset+25);
  await frame.locator('textarea:visible').last().fill(chunk.map(r=>r.sku).join('\n'));
  await frame.locator('#batchSearch').click();
  const read=()=>frame.locator('tr').evaluateAll(elements=>elements.flatMap(row=>{
   if(!row.querySelector('input[type=checkbox]'))return [];
   const cells=Array.from(row.cells||[]);
   const sku=cells.map(cell=>cell.innerText.match(/^\s*(\d{6,9})(?:\s|$)/)?.[1]).find(Boolean);
   const buyer=cells.map(cell=>cell.innerText.match(/采\s*购[：:]\s*(\S+)/)?.[1]).find(Boolean);
   return sku&&buyer?[{sku,buyer,selected:row.querySelector('input[type=checkbox]').checked}]:[];
  })).catch(error=>{if(/Execution context was destroyed/.test(error.message))return [];throw error;});
  let rows;
  for(let attempt=0;attempt<40;attempt++){rows=await read();if(rows.length===chunk.length&&rows.every(r=>chunk.some(c=>c.sku===r.sku)))break;await page.waitForTimeout(250);}
  if(rows.length!==chunk.length||rows.some(r=>!chunk.some(c=>c.sku===r.sku)))throw new Error('产品搜索结果与已确认SKU集合不同');
  if(rows.some(r=>!['郭绍彬','郑景月3'].includes(r.buyer)))throw new Error('出现其他采购员，等待核对');
  if(rows.some(r=>r.buyer!=='郑景月3')&&!payload.verifySkus){
   const latest=await (await fetch('http://127.0.0.1:3210/api/routing/queue')).json();
   if(latest.batch!==queue.batch||chunk.some(row=>!latest.transfer.some(r=>r.sku===row.sku&&r.version===row.version)))throw new Error('审核决定已变化');
   await frame.locator('#CbBrand').first().check();
   if((await read()).some(row=>!row.selected))throw new Error('未能完整选中已确认产品，暂不修改采购员');
   const command=frame.getByText('批量分配采购人员',{exact:true});
   await command.evaluate(el=>(el.closest('.menu-item')||el.parentElement).click());
   const panel=frame.locator('.window:visible').filter({hasText:'批量分配采购人员'}).last();
   await panel.waitFor();
   await panel.locator('.combo-arrow').first().click();
   await selectCombo(panel,'郑景月3');
   await panel.getByText('保存',{exact:true}).click();
   const confirmFrame=await findFrame(page,async f=>await f.locator('.window:visible').filter({hasText:'你确定要批量分配采购人员吗'}).count()>0);
   const confirm=confirmFrame.locator('.window:visible').filter({hasText:'你确定要批量分配采购人员吗'}).last();
   await confirm.getByText('确定',{exact:true}).click();
   await panel.waitFor({state:'hidden',timeout:30000});
   await frame.locator('#batchSearch').click();
   for(let attempt=0;attempt<40;attempt++){rows=await read();if(buyersVerified(rows,chunk))break;await page.waitForTimeout(250);}
  }
  if(!buyersVerified(rows,chunk))throw new Error('采购员回读未通过，SKU集合或采购人员不一致');
  verified.push(...chunk.map(row=>({...row,buyer:'郑景月3'})));
 }
 return {verified};
}
async function collect(page){
 await openMenu(page,'采购','生成采购单');
 const frame=await findFrame(page,async f=>await f.getByText('加载待分析产品',{exact:false}).count()>0);
 await frame.getByText('加载待分析产品',{exact:false}).first().click();
 // The first row may appear before the SKU counter and remaining rows settle.
 await frame.waitForFunction(()=>{
  const loading=Array.from(document.querySelectorAll('div')).some(el=>el.offsetParent&&el.childElementCount===0&&/请稍后.*加载分析产品/.test(el.innerText));
  if(loading)return false;
  const count=Array.from(document.querySelectorAll('#strTbody tr')).filter(row=>row.children.length>5).length;
  const expected=document.body?.innerText.match(/产品SKU总数量[：:]?\s*(\d+)/);
  return count>0&&expected&&count===Number(expected[1]);
 },null,{timeout:180000,polling:500});
 const result=await frame.locator('#strTbody tr').evaluateAll(rows=>rows.filter(row=>row.children.length>5).map(row=>{
  const cells=Array.from(row.children);
  const headers=Array.from(row.closest('table').querySelectorAll('thead th,thead td')).map(el=>el.innerText.replace(/\s/g,''));
  const productIndex=headers.findIndex(text=>text==='产品名称');
  const demandIndex=headers.findIndex(text=>text==='客户单需求');
  const product=cells[productIndex>=0?productIndex:2];
  const lines=product.innerText.split(/\n/).map(line=>line.trim()).filter(Boolean);
  const sku=lines.find(line=>/^\d{6,9}$/.test(line))||Array.from(product.querySelectorAll('b,strong,a')).map(el=>el.textContent.trim()).find(text=>/^\d{6,9}$/.test(text));
  if(!sku)throw new Error('需求行缺少可核对的系统SKU');
  const name=lines[0]===sku?'':lines[0].split(/颜色[：:]/)[0].trim();
  const custom=Array.from(product.querySelectorAll('font,a,span')).filter(el=>getComputedStyle(el).color==='rgb(255, 0, 0)').map(el=>el.textContent.trim()).filter(text=>text!==sku).pop()||'';
  const demandCell=cells[demandIndex>=0?demandIndex:6];
  const quantity=Number((demandCell.innerText.match(/^\s*\d+/)||[])[0]);
  if(!Number.isSafeInteger(quantity))throw new Error('客户单需求无法识别');
  const image=cells[1].querySelector('img');
  return {'系统SKU':sku,'产品名称':name,'自定义SKU':custom,'客户单需求':quantity,'产品图片':image?.getAttribute('src')?image.src:''};
 }));
 const unique=new Set(result.map(r=>r['系统SKU']));
 if(unique.size!==result.length)throw new Error('需求表含重复SKU，已停止导入');
 const counters=await frame.locator('body').innerText();
 const expected=counters.match(/产品SKU总数量[：:]?\s*(\d+)/);
 if(expected&&Number(expected[1])!==result.length)throw new Error('需求行数与赛盒SKU总数不同，请检查表格分页');
 return {rows:result,meta:{capturedAt:new Date().toISOString(),displayedSkuCount:expected?Number(expected[1]):null,skuCount:result.length,customerDemand:result.reduce((sum,row)=>sum+row['客户单需求'],0)}};
}
try{
 let raw='';for await(const chunk of process.stdin)raw+=chunk;const payload=raw?JSON.parse(raw):{};
 context=await chromium.launchPersistentContext(join(ROOT,'data','browser-profile'),{
  channel:'chrome',headless:true,acceptDownloads:true,timezoneId:'Asia/Shanghai',viewport:{width:1600,height:1000}
 });
 const page=context.pages()[0]||await context.newPage();
 await loggedIn(page);
 let closing=false;
 alertTimer=setInterval(async()=>{if(closing)return;closing=true;try{await closeAlerts(page);}catch{}finally{closing=false;}},350);
 let result;
 if(action==='collect')result=await collect(page);
 else if(action==='orders')result=await exportOrders(page,payload);
 else if(action==='transfer')result=await transfer(page,payload);
 else throw new Error('浏览器操作类型无效');
 process.stdout.write(JSON.stringify(result));
}catch(e){
 if(context){const panels=[];for(const page of context.pages())for(const frame of page.frames()){
  try{panels.push(...await frame.locator('.window:visible').evaluateAll(elements=>elements.map(el=>({title:el.querySelector('.panel-title')?.textContent||'',text:el.innerText.slice(0,140),buttons:Array.from(el.querySelectorAll('a,button')).map(button=>({text:button.innerText.slice(0,30),class:button.className}))}))));}catch{}
 }writeFileSync(join(temporary,'browser-last-panels.json'),JSON.stringify(panels));}
 let full=e.message;for(const secret of [config.saihe?.password,config.saihe?.username])if(secret)full=full.split(secret).join('[已隐藏]');
 writeFileSync(join(temporary,'browser-last-error.txt'),full);
 process.stdout.write(JSON.stringify({error:full.split('\nCall log:')[0]}));process.exitCode=1;
}
finally{clearInterval(alertTimer);await context?.close();}

async function exportOrders(page,payload){
 await openMenu(page,'报告','Excel任务报告管理');
 const baselineFrame=await findFrame(page,async f=>await f.getByText('任务名称',{exact:true}).count()>0);
 await baselineFrame.getByText('搜索',{exact:true}).first().click();
 await baselineFrame.waitForFunction(()=>document.body&&document.readyState==='complete'&&!Number(window.jQuery?.active||0));
 const knownIds=(await baselineFrame.evaluate(reportTaskState)).tasks.map(task=>task.id);
 await openMenu(page,'订单','客户订单');
 const frame=await findFrame(page,async f=>await f.locator('#butOrderCodesSearch').count()>0);
 const state=payload.skus?null:await (await fetch('http://127.0.0.1:3210/api/items?batch='+payload.batchId)).json();
 const skus=[...new Set(payload.skus||state.filter(row=>row.name).map(row=>row.sku))];
 if(!skus.length)return {rows:[],meta:{reportRows:0,matchedRows:0}};
 if(skus.some(sku=>typeof sku!=='string'||!/^\d+$/.test(sku)))throw new Error('订单查询系统SKU无效');
 const end=payload.end?new Date(payload.end+'T00:00:00+08:00'):new Date();const start=payload.start?new Date(payload.start+'T00:00:00+08:00'):new Date(end);
 if(!payload.start)start.setDate(start.getDate()-29);
 if(!Number.isFinite(start.getTime())||!Number.isFinite(end.getTime())||end<start||end-start>29*86400000)throw new Error('订单导出时间范围无效或超过30个自然日');
 const format=date=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(date);
 await frame.locator('#StartTime').evaluate((el,value)=>window.jQuery(el).datetimebox('setValue',value),format(start)+' 00:00:00');
 await frame.locator('#EndTime').evaluate((el,value)=>window.jQuery(el).datetimebox('setValue',value),format(end)+' 23:59:59');
 await frame.locator('#butOrderCodesSearch').click();
 const modal=frame.locator('.window:visible').filter({hasText:'订单号信息'}).last();
 await modal.waitFor();
 await selectCombo(modal,'产品SKU');
 await modal.locator('textarea:visible').last().fill(skus.join('\n'));
 await frame.locator('#btnBatchSearch').click();
 const orderCount=await waitForOrderSearch(frame);
 if(orderCount===0){if(payload.allowEmpty)return {rows:[],meta:{reportRows:0,matchedRows:0,start:format(start),end:format(end)}};throw new Error('订单查询完成但暂无结果，价格匹配待核对');}
 const toolbar=frame.locator('a').filter({has:frame.locator('img')});
 await frame.locator('a').filter({hasText:'当前搜索条件导出订单'}).first().evaluate(el=>el.closest('ul').style.display='block').catch(()=>{});
 const exportItem=frame.getByText('当前搜索条件导出订单',{exact:true});
 if(!await exportItem.isVisible()){
  const buttons=await frame.locator('ul').first().locator('a').all();
  if(buttons.length<6)throw new Error('订单导出菜单未识别');
  await buttons[5].hover();
 }
 await exportItem.click();
 const templateFrame=await findFrame(page,async f=>await f.getByText(/郭绍彬专用.*订单备注/).count()>0);
 const template=templateFrame.getByText(/郭绍彬专用.*订单备注/).first();
 await template.waitFor();
 const requestedAt=Date.now();
 await template.locator('xpath=ancestor::tr[1]').getByText('导出',{exact:true}).click();
 const successFrame=await findFrame(page,async f=>await f.getByText('添加导出任务成功',{exact:false}).count()>0);
 const success=successFrame.getByText('添加导出任务成功',{exact:false});
 await success.waitFor({timeout:30000});
 await successFrame.getByText('确定',{exact:true}).last().click();
 await openMenu(page,'报告','Excel任务报告管理');
 const report=await findFrame(page,async f=>await f.getByText('任务名称',{exact:true}).count()>0);
 const task=await waitForOrderReport(report,{knownIds,requestedAt,refresh:()=>report.getByText('搜索',{exact:true}).first().click()});
 const reportId=task.id;
 const row=report.locator('tr').filter({has:report.getByText(reportId,{exact:true})}).first();
 const downloadPromise=page.waitForEvent('download',{timeout:30000});
 await row.getByText('下载报告',{exact:true}).click();
 const download=await downloadPromise;
 const file=join(temporary,'orders-'+reportId+'.xls');
 await download.saveAs(file);
 const python=config.runtime?.python||join(bundled,'python/python.exe');
 try{
  const parsed=await readJsonProcess(python,[join(ROOT,'automation/saihe/import-order-report.py'),file,'--json','--targets-stdin'],JSON.stringify(skus));
  return {...parsed,meta:{...parsed.meta,reportId,start:format(start),end:format(end)}};
 }
 finally{if(existsSync(file))unlinkSync(file);}
}
