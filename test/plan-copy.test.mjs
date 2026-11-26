import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

test('手工复制每段最多200条，表头重复且数据不重不漏',()=>{
 const source=readFileSync('web/app.js','utf8');
 const context=vm.createContext({});
 vm.runInContext(source.slice(source.indexOf('function planCopyParts('),source.indexOf('function planCopyButtons(')),context);
 for(const count of [0,1,200,201,231,400,401]){
  const rows=Array.from({length:count},(_,i)=>`${i}\t型号${i}\t\t\t\t\t\t`);
  const parts=context.planCopyParts(['客户料号\t型号\t品牌\t封装\t需求量\t单位\t客户接受价\t客户备注',...rows].join('\r\n')+'\r\n');
  const actual=[];
  for(const p of parts){const lines=p.text.split('\r\n');assert.ok(lines.length<=201);assert.match(lines.shift(),/^客户料号/);assert.equal(lines.length,p.end-p.start+1);actual.push(...lines);}
  assert.deepEqual(actual,rows);
 }
});
