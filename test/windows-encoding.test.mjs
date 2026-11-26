import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,existsSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {join} from 'node:path';
import {ROOT,readConfig} from '../app/core/settings.mjs';

test('Windows执行入口完整传递中文、引号与表格换行',{skip:process.platform!=='win32'},()=>{
 const runtime=readConfig().runtime||{};
 if(!existsSync(runtime.python||'')||!existsSync(runtime.powershell||''))return;
 const source=readFileSync(join(ROOT,'automation/windows/执行自动流程.ps1'),'utf8');
 const setup=source.split('$projectRoot')[0].replace(/^param[^\n]*\n/,'');
 const quote=value=>"'"+value.replaceAll("'","''")+"'";
 const payload=JSON.stringify({产品名称:'DIP封装的I/O扩展芯片，予以保留。',text:'型号\t品牌\r\nABC\t"品牌"'});
 const python='import sys,json\nprint(json.dumps(json.loads(sys.stdin.read()),ensure_ascii=False))';
 const command=setup+'\n$env:PYTHONIOENCODING="utf-8"; $payload=[Console]::In.ReadToEnd(); $payload | & '+quote(runtime.python)+' -c '+quote(python);
 const result=spawnSync(runtime.powershell,['-NoProfile','-Command',command],{input:payload,encoding:'utf8',windowsHide:true,timeout:15000});
 assert.equal(result.status,0,result.stderr);
 assert.deepEqual(JSON.parse(result.stdout),JSON.parse(payload));
});
