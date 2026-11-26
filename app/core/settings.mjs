import {readFileSync, existsSync} from 'node:fs';
import {join, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
export const ROOT=join(dirname(fileURLToPath(import.meta.url)),'../..');
export function readConfig(){
 const file=join(ROOT,'config.local.json');
 return existsSync(file)?JSON.parse(readFileSync(file,'utf8').replace(/^\uFEFF/,'')):{};
}
export function aiConfig(){
 const raw=readConfig().ai??{};
 const keyFile=join(ROOT,'gemini.key.txt');
 const key=String(process.env.GEMINI_API_KEY||(existsSync(keyFile)?readFileSync(keyFile,'utf8').replace(/^\uFEFF/,'').trim():'')||raw.apiKey||'').trim();
 const model=raw.model||'gemini-3.5-flash-lite';
 if(!/^gemini-[a-z0-9.-]+$/.test(model))throw new Error('Gemini 模型名称格式不正确');
 return {enabled:raw.enabled!==false,key,model,fallbackModel:raw.fallbackModel||'gemini-3.1-flash-lite',batchSize:Math.max(1,Math.min(30,Math.floor(Number(raw.batchSize)||20))),minIntervalMs:Math.max(1000,Number(raw.minIntervalMs)||13000),confidenceThreshold:Math.max(0,Math.min(1,Number(raw.confidenceThreshold??0.85))),feedbackLimit:Math.max(0,Math.min(30,Math.floor(Number(raw.feedbackLimit??12))))};
}
export function readPrompt(){return readFileSync(join(ROOT,'prompts','classification.md'),'utf8');}
