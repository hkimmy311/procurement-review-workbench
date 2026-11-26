// Serialized by Playwright into the page; keep this function self-contained.
export function closeSaiheAlerts(){
 for(const panel of document.querySelectorAll('.window')){
  if(!panel.offsetParent)continue;
  const title=panel.querySelector('.panel-title')?.textContent||'';
  if(/渠道授权提醒|我的站内信|无法生单产品/.test(title)){
   const close=panel.querySelector('.panel-tool-close')||Array.from(panel.querySelectorAll('a,button')).find(el=>el.textContent.trim()==='关闭');
   close?.click();
  }
 }
 const notices=Array.from(document.querySelectorAll('span,p,div')).filter(el=>el.children.length<2&&/余量订单不足/.test(el.textContent));
 for(const notice of notices){
  let panel=notice;
  for(let depth=0;depth<7&&panel&&panel.tagName!=='BODY';depth++,panel=panel.parentElement){
   const close=Array.from(panel.querySelectorAll('a,span,button')).find(el=>/^[xX×]$/.test(el.textContent.trim())&&el.offsetParent);
   if(close){close.click();break;}
  }
 }
}
