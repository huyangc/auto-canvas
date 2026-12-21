// Offline QA on the original lab report. This is a fixture, never a reader ballot.
const {chromium}=require(require.resolve('@playwright/test',{paths:[process.env.JUDGE_PLAYWRIGHT_ROOT||process.cwd()]})), {pathToFileURL}=require('node:url'), fs=require('node:fs'),path=require('node:path');
const root=process.argv[2], dst=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'qa-r31-')), file=f=>pathToFileURL(path.join(root,f)).href;
(async ()=>{
 const b=await chromium.launch({executablePath:process.env.JUDGE_CHROMIUM||(process.platform==='win32'?'C:/Program Files/Google/Chrome/Application/chrome.exe':undefined),args:['--disable-background-networking'],headless:true});
 try{
 const page=await b.newPage({viewport:{width:1420,height:910},deviceScaleFactor:1,acceptDownloads:true});
 page.setDefaultTimeout(12000);
 const issues=[], net=[];
 await page.route(/^https?:/, r=>r.abort());
 page.on("pageerror",e=>issues.push(String(e)));
 page.on('console',m=>{if(m.type()==='error')issues.push(m.text().slice(0,250))});
 page.on("request",r=>{if(/^http/i.test(r.url()))net.push(r.url())});
 page.on("dialog",d=>d.accept())
 async function shot(k,whole=false){await page.screenshot({path:path.join(dst,k+'.png'),fullPage:whole})}
 const index=file('index.html');
 const loaded=async ()=>page.waitForFunction(()=>document.querySelectorAll('.art img').length===2&&Array.from(document.querySelectorAll('.art img')).every(i=>i.naturalWidth>0))

const assert = require('node:assert/strict');
await page.goto(index);await loaded();await shot('intro')
let checks=await page.evaluate(async()=>{
 const stamps=Object.keys(assets), faults=[];
 let count=0;
 for (let j=0;j<stamps.length;j+=5) {
   await Promise.all(stamps.slice(j,j+5).map(async k=>{
     const x=await unzip(assets[k][2]), stamp=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",x))).map(y=>y.toString(16).padStart(2,'0')).join('');
     const img=new Image(), url=URL.createObjectURL(new Blob([x],{type:"image/svg+xml"}));
     img.src=url;try{await img.decode(); if(k!==stamp||!img.naturalWidth||!img.naturalHeight)faults.push(k);count++}catch(e){faults.push(k)}finally{URL.revokeObjectURL(url)}
   }));
 }
 let n=0;const parent=document.createElement('div');parent.id='scratch';document.body.append(parent);
 for(const r of rows){draw(r,parent,''); if(parent.textContent.includes('undefined')||parent.textContent.includes('NaN'))faults.push(r.id);n++}parent.remove()
 return {images:count,pairs:n,faults};
});
console.log(checks.images,checks.pairs, checks.faults.length,checks.faults.slice(0,3));assert.equal(checks.faults.length,0);
await page.locator('nav button[data-tab="examples"]').click();await loaded();
let filterCounts=[];
for (const [cat,n] of Object.entries({primary:100,live:18,field:159,first:152,T:352,C:120,human:23})){
 await page.selectOption('#cohort',cat);await page.waitForFunction(x=>document.querySelector('#counter').textContent.endsWith('/'+x),n);await loaded()
 await page.selectOption('#filter','wrong');let cnt=await page.locator('#counter').innerText();filterCounts.push([cat,cnt])
 if(cat==='primary')assert.equal(cnt,'1/5')
 await page.selectOption('#filter','all');
}
assert.equal(checks.images,1452);assert.equal(checks.pairs,806)
for(const [set,k] of [['human','g05'],['T','E001'],['C','X285'],['primary','X087'],['live','X098'],['live','X174']]){
 await page.goto(index+'#examples/'+set+'/'+k);
 await page.waitForFunction(x=>document.querySelector('.casebar h2')?.textContent===x,k);await loaded()
 if(['g05','X087','X098','X174'].includes(k))await shot('pair-'+k)
 await page.locator('.art').first().click();await page.waitForSelector('dialog[open]');await page.locator('[data-zoom="+"]').click();await page.locator('[data-zoom="x"]').click()
}
await page.goto(index+'#examples/C/X215');await page.waitForSelector('#reader code');
await page.goto(index+'#evaluation');await page.locator('[data-go$="wrong"]').first().click();await loaded();assert.equal(await page.locator('#counter').innerText(),'1/5')
let over=[];
for(const size of [[390,844],[768,921],[1272,805],[1700,1000]]){
 await page.setViewportSize({width:size[0],height:size[1]});
 for(const k of ['summary','examples','evaluation','loops']){
   await page.locator('[data-tab="'+k+'"]').click();await page.waitForSelector('[data-tab="'+k+'"].active')
   if(k==='summary'||k==='examples')await loaded()
   const w=await page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth);
   if(w>1)over.push([size,k,w])
   if(size[0]===390&&k==='summary')await shot('phone');
 }
}
const output={...checks,filterCounts,over,issues,net};
console.log({over,issues:issues.slice(0,4),n:issues.length,net})
assert.deepEqual(issues,[]);assert.deepEqual(net,[]);assert.deepEqual(over,[])



for (const who of ['A','B']){
 await page.goto(file('demo/deck/'+who+'.html'));
 const ready=async()=>page.waitForFunction(()=>document.querySelector('#a').naturalWidth&&document.querySelector('#b').naturalWidth&&!document.querySelector('[data-v="L"]').disabled);
 await ready();if(who==='A')await shot('form');
 let n=Number((await page.locator('#count').innerText()).split('/')[1].trim());assert.equal(n,6);
 await page.locator('#a').click();await page.locator('dialog[open] img').click({position:{x:3,y:3}})
 for(let j=0;j<n;j++){
   await ready();
   await page.locator('#reason').fill('自测答案，仅检查导入导出');
   await page.keyboard.press('Tab')
   await page.locator('[data-v="'+([0,3].includes(j)?'L':[2,4].includes(j)?'T':j===1?'U':'R')+'"]').click()
   if(j+1<n)await page.locator('#next').click()
 }
 assert.equal(await page.locator('#err').innerText(),'');
 let download=page.waitForEvent('download')
 await page.locator('#download').click()
 const pathOut=path.join(dst,'fixture-'+who+'.json');
 await (await download).saveAs(pathOut);
 const answers=JSON.parse(fs.readFileSync(pathOut));assert.equal(answers.reader,who);assert.equal(Object.keys(answers.answers).length,n)
}
assert.equal(issues.length+net.length,0)
console.log(JSON.stringify({...output,sha:require('crypto').createHash('sha256').update(fs.readFileSync(path.join(root,'index.html'))).digest('hex')}));

} finally {await b.close(); for(const f of fs.readdirSync(dst)){
  if(!/^(?:[\w-]+\.png|fixture-[AB]\.json)$/.test(f)) throw Error('unexpected scratch file');
  fs.unlinkSync(path.join(dst,f));
 }
 fs.rmdirSync(dst)}})().catch(e=>{console.error(e);process.exitCode=1})
