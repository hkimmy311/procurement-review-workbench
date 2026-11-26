import {spawn} from 'node:child_process';
import {join} from 'node:path';
import {existsSync} from 'node:fs';
import {ROOT,readConfig} from './settings.mjs';
export async function nativeStage(action,payload){
 const config=readConfig();
 const pwsh=config.runtime?.powershell||join(process.env.USERPROFILE,'.cache/codex-runtimes/codex-primary-runtime/dependencies/native/powershell/pwsh.exe');
 if(!existsSync(pwsh))throw new Error('未找到本机PowerShell运行环境');
 const browserAction=['collect','orders','transfer'].includes(action);
 const script=join(ROOT,browserAction?'automation/saihe/browser-worker.mjs':'automation/windows/执行自动流程.ps1');
 return new Promise((resolve,reject)=>{
  const child=spawn(browserAction?process.execPath:pwsh,browserAction?['--use-env-proxy',script,action]:['-NoProfile','-WindowStyle','Hidden','-File',script,'-Action',action],{cwd:ROOT,windowsHide:true,stdio:['pipe','pipe','pipe']});
  child.stdin.end(JSON.stringify(browserAction?payload:{...payload,mode:action}));let output='',error='';
  child.stdout.setEncoding('utf8');child.stderr.setEncoding('utf8');
  child.stdout.on('data',chunk=>{output+=chunk;if(output.length>8e6)child.kill();});
  child.stderr.on('data',chunk=>{error=(error+chunk).slice(-2000);});
  const timeout=setTimeout(()=>{child.kill();reject(new Error('本机操作超时，保存阶段需先核实单据'));},12*60*1000);
  child.on('error',()=>{clearTimeout(timeout);reject(new Error('本机执行程序启动失败'));});
  child.on('exit',code=>{
   clearTimeout(timeout);
   try{const result=JSON.parse(output.trim());if(code||result.error){const failure=new Error(result.error||'本机执行失败');failure.safeToRetry=result.safeToRetry===true;throw failure;}resolve(result);}
   catch(e){reject(e instanceof SyntaxError?new Error('本机执行返回格式异常，请检查运行记录'):e);}
  });
 });
}
