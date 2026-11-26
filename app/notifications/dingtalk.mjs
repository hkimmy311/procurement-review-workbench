import {createHmac} from 'node:crypto';

export function robotMessage(title, lines, config, timestamp=Date.now()){
 const url=new URL(config.webhook);
 if(url.protocol!=='https:'||url.hostname!=='oapi.dingtalk.com'||url.pathname!=='/robot/send')throw new Error('钉钉Webhook地址格式不正确');
 if(config.secret){
  url.searchParams.set('timestamp',String(timestamp));
  url.searchParams.set('sign',createHmac('sha256',config.secret).update(timestamp+'\n'+config.secret).digest('base64'));
 }
 const keyword=config.keyword||'采购审核';
 return {url:url.href,body:{msgtype:'markdown',markdown:{title:keyword+' · '+title,text:['### '+keyword+' · '+title,...lines].join('\n\n')}}};
}
export async function notifyRobot(title,lines,{config,fetchFn=fetch}={}){
 if(!config?.webhook)return {state:'unconfigured',message:'请在本机配置钉钉Webhook'};
 // Tests must inject a fake transport. Never send group messages from node --test.
 if(process.env.NODE_TEST_CONTEXT&&fetchFn===fetch)return {state:'test_skipped',message:'自动测试不发送真实钉钉消息'};
 const request=robotMessage(title,lines,config);
 let response;
 try{response=await fetchFn(request.url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(request.body),signal:AbortSignal.timeout(15000),redirect:'error'});}
 catch{throw new Error('连接钉钉失败，通知待重试');}
 if(!response.ok)throw new Error('钉钉HTTP '+response.status);
 const result=await response.json();
 if(result.errcode!==0)throw new Error('钉钉拒绝消息，错误码 '+result.errcode);
 return {state:'sent',sentAt:new Date().toISOString()};
}
