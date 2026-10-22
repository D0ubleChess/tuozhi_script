const path=require('path'),fs=require('fs');
const { chromium, launchOptions } = require('./runtime.cjs');
const SCRIPT=require('./test-hooks.cjs').instrument(fs.readFileSync(path.join(__dirname,'..','tuozhi-course-helper.user.js'),'utf8'));
const TOKEN=process.env.TZH_TOKEN||'';
if(!TOKEN){console.error('用法: TZH_TOKEN=<浏览器里的 token cookie> node live-e2e.js');process.exit(1);}
const BASE=(process.env.TZH_BASE||'').replace(/\/+$/,'');
if(!BASE){console.error('用法: TZH_BASE=https://<学校子域>.tuozhikj.com TZH_TOKEN=<token> node live-e2e.js');process.exit(1);}
const HOST=new URL(BASE).hostname;
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const LIMIT=(parseInt(process.env.TZH_MINUTES||'16',10))*60*1000;
const T0=Date.now();
const el=()=>'+'+String(Math.round((Date.now()-T0)/1000)).padStart(3)+'s';
const say=(...a)=>console.log(el(),...a);

(async()=>{
  const b=await chromium.launch({...launchOptions(),headless:true,args:['--ignore-certificate-errors','--autoplay-policy=no-user-gesture-required']});
  const ctx=await b.newContext({ignoreHTTPSErrors:true});
  await ctx.addCookies([{name:'token',value:TOKEN,domain:HOST,path:'/'}]);
  const p=await ctx.newPage();
  const errs=[];p.on('pageerror',e=>errs.push(e.message));
  const scriptLogs=[];
  p.on('console',m=>{const t=m.text();if(t.indexOf('网课助手')>=0)scriptLogs.push(el()+' '+t.replace(/^%c/,'').replace(/\s*color:[^ ]+\s*font-weight:bold\s*/,''));});
  const init=`window.__store=JSON.parse(sessionStorage.getItem('__tzhstore')||'null')||{tzh_cfg_v1:{ocrKey:'stub',ocrBase:'https://example.invalid/v1',ocrModel:'m'}};
window.GM_getValue=(k,d)=>(k in window.__store)?window.__store[k]:d;window.GM_setValue=(k,v)=>{window.__store[k]=v;sessionStorage.setItem('__tzhstore',JSON.stringify(window.__store))};
window.GM_registerMenuCommand=()=>{};window.GM_xmlhttpRequest=o=>setTimeout(()=>o.onload({status:200,responseText:JSON.stringify({choices:[{message:{content:'AB12'}}]})}),30);
window.unsafeWindow=window;${SCRIPT}`;
  await p.addInitScript({content:init});

  const rec=async()=>await p.evaluate(async()=>{
    try{const r=await fetch('/user/study_record?courseId=800001',{credentials:'include'});
    const h=await r.text();const d=new DOMParser().parseFromString(h,'text/html');
    const tr=[...d.querySelectorAll('table tr')].find(x=>/示例章节/.test(x.textContent));
    return tr?[...tr.children].map(td=>td.textContent.trim()).join(' | '):null;}catch(e){return 'ERR '+e.message;}
  });

  say('打开 900001，激活');
  await p.goto(BASE+'/user/node?nodeId=900001',{waitUntil:'domcontentloaded',timeout:45000});
  await sleep(3000);
  say('起始记录:',await rec());
  await p.evaluate(()=>window.__testTzh.setActive(true));

  let navigated=false, lastUrl=p.url();
  p.on('framenavigated',f=>{if(f===p.mainFrame()&&p.url()!==lastUrl){lastUrl=p.url();}});

  while(Date.now()-T0<LIMIT){
    await sleep(30000);
    const url=p.url();
    const st=await p.evaluate(()=>{try{return {nid:(document.getElementById('video-nodeId')||{}).value,ss:(document.getElementById('study-state')||{}).value,t:Math.round((document.querySelector('#videoContent video')||{currentTime:0}).currentTime),played:window.__testTzh?window.__testTzh.realPlayedSec():-1};}catch(e){return {err:e.message}}});
    if(!/nodeId=900001/.test(url)){
      say('★ 已跳转 →',url.replace(BASE,''));
      navigated=true;break;
    }
    say(`node=${st.nid} study-state=${st.ss} 视频进度=${st.t}s 本会话已播=${st.played}s`);
    if((Date.now()-T0)%60000<30000) say('   服务端记录:',await rec());
  }

  say('---- 结果 ----');
  say('是否跳转:',navigated,' 最终地址:',p.url().replace(BASE,''));
  await sleep(2000);
  say('跳转后页面 #video-nodeId =',await p.evaluate(()=>(document.getElementById('video-nodeId')||{}).value||'(没有，说明仍被挡)'));
  say('跳转后页面 #study-state =',await p.evaluate(()=>(document.getElementById('study-state')||{}).value||'(n/a)'));
  say('跳转后是否还是「尚未解锁」提示:',await p.evaluate(()=>/尚未解锁/.test(document.body.innerText)));
  say('服务端记录(最终):',await rec());
  say('页面异常:',errs.length?errs:'无');
  say('---- 脚本日志 ----');scriptLogs.slice(-20).forEach(l=>console.log('   '+l));
  await b.close();
})().catch(e=>{console.error('CRASH',e);process.exit(2)});
