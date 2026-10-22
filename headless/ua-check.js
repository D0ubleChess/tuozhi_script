const fs=require('fs'),http=require('http'),os=require('os'),path=require('path');
const {spawn}=require('child_process');
const { findChrome } = require('../hosted/browser');
const CHROME = findChrome();
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const PROBE='<!DOCTYPE html><html><body><script>fetch("/report",{method:"POST",body:JSON.stringify({ua:navigator.userAgent,wd:navigator.webdriver,plugins:navigator.plugins.length,chrome:typeof window.chrome})});</script></body></html>';
function srv(){return new Promise(res=>{let got=null;
  const s=http.createServer((q,r)=>{if(q.method==='POST'){let b='';q.on('data',c=>b+=c);q.on('end',()=>{got=JSON.parse(b);r.writeHead(204);r.end();});return;}
    r.writeHead(200,{'Content-Type':'text/html'});r.end(PROBE);});
  s.listen(0,'127.0.0.1',()=>res({s,port:s.address().port,wait:async(ms=10000)=>{const t=Date.now();while(!got&&Date.now()-t<ms)await sleep(100);return got;}}));});}
async function tryLaunch(label,args){
  const {s,port,wait}=await srv();
  const d=fs.mkdtempSync(path.join(os.tmpdir(),'tzh-ua-'));
  const p=spawn(CHROME,['--user-data-dir='+d,'--no-first-run','--no-default-browser-check','--no-sandbox',...args,`http://127.0.0.1:${port}/`],{stdio:'ignore'});
  const r=await wait(12000);
  try{p.kill('SIGKILL');}catch(_){}
  s.close();
  return {label, ...(r||{ua:'(超时无回报)'})};
}
(async()=>{
  const rows=[];
  rows.push(await tryLaunch('headless=new',['--headless=new','--window-size=1280,800']));
  rows.push(await tryLaunch('headed(窗口外)',['--window-size=1280,800','--window-position=3000,3000']));
  console.log('\n═══ UA / 基础特征 ═══\n');
  for(const r of rows){
    const hl=/HeadlessChrome/.test(r.ua||'');
    console.log(`  ${String(r.label).padEnd(14)} webdriver=${String(r.wd).padEnd(6)} Headless标记=${hl?'❌ 有':'✓ 无'}`);
    console.log(`  ${''.padEnd(14)} ${String(r.ua).slice(0,100)}`);
    console.log(`  ${''.padEnd(14)} plugins=${r.plugins} chrome=${r.chrome}\n`);
  }
})().catch(e=>{console.error('CRASH',e.message);process.exit(1);});
