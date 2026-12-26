// Serves the real static export (NEXT_EXPORT=true npm run build:web) and starts the tour from pages other than a board.
// The development server is slow enough to hide a page-change loop, so this needs the built site.
// Usage: node scripts/e2e/tour-export.mjs   (same database variables as test:browser)
import http from 'node:http';import fs from 'node:fs';import path from 'node:path';
import {fileURLToPath} from 'node:url';
const root=fileURLToPath(new URL('../..',import.meta.url)).replace(/\/$/,''),dir=path.join(root,'apps/web/out');process.chdir(root);const {chromium}=await import(root+'/node_modules/@playwright/test/index.mjs');const {startSyntheticApi}=await import(root+'/scripts/e2e/server.mjs');
const newest=(at)=>fs.readdirSync(at,{withFileTypes:true,recursive:true}).reduce((n,e)=>e.isFile()?Math.max(n,fs.statSync(path.join(e.parentPath,e.name)).mtimeMs):n,0);
if(!fs.existsSync(dir)||newest(path.join(root,'apps/web/src'))>newest(dir)){console.log('The built site is missing or older than the code. Run: NEXT_EXPORT=true npm run build:web');process.exit(1);}
const api=await startSyntheticApi();const mt={'.html':'text/html','.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml','.txt':'text/x-component','.woff2':'font/woff2','.png':'image/png'};
http.createServer((q,s)=>{const u=new URL(q.url,'http://x');if(u.pathname.startsWith('/api/')){const r=http.request({host:'127.0.0.1',port:44931,path:q.url,method:q.method,headers:q.headers},a=>{s.writeHead(a.statusCode,a.headers);a.pipe(s);});r.on('error',()=>s.destroy());q.pipe(r);return;}
 for(const c of [path.join(dir,u.pathname),path.join(dir,u.pathname)+'.html',path.join(dir,u.pathname,'index.html')])if(fs.existsSync(c)&&fs.statSync(c).isFile()){s.setHeader('content-type',mt[path.extname(c)]||'application/octet-stream');return fs.createReadStream(c).pipe(s);}s.statusCode=404;s.end('nf');}).listen(44932,'127.0.0.1');
const f=await api.fixture({guidesSeen:false});await api.pool.query("UPDATE users SET created_at='2026-12-27' WHERE id=$1",[f.people.viewer.user.id]);await api.pool.query("UPDATE users SET created_at='2025-01-01' WHERE id=ANY($1)",[[f.people.member.user.id,f.people.manager.user.id,f.people.owner.user.id]]);
const fresh=await api.fixture({guidesSeen:false});await api.pool.query("UPDATE users SET created_at='2026-12-27' WHERE id=$1",[fresh.people.viewer.user.id]);
const browser=await chromium.launch({headless:true,executablePath:process.env.FLOWBOARD_CHROME_EXECUTABLE??(process.platform==='darwin'?'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome':undefined)});let bad=0;
const run=async(role,url,o={})=>{const c=await browser.newContext({viewport:{width:o.width??1440,height:844}});try{await c.addCookies([{name:'flowboard_session',value:(o.fresh?fresh:f).people[role].session.id,domain:'127.0.0.1',path:'/',httpOnly:true,sameSite:'Lax'}]);
 if(o.delay)await c.route('**/api/v1/boards/**',async r=>{await new Promise(z=>setTimeout(z,o.delay));await r.continue();});
 await c.addInitScript(()=>{window.__n=0;const p=history.pushState;history.pushState=function(...a){if(a[2])window.__n++;return p.apply(this,a);};});const p=await c.newPage();await p.goto('http://127.0.0.1:44932'+url,{waitUntil:'networkidle'});
 const g=p.locator('[data-guide]');await g.waitFor({timeout:15000});const n0=await p.evaluate(()=>window.__n);
 if(o.show){await g.getByRole('button',{name:'Not now'}).click();await p.getByRole('button',{name:/^Show me: Calendar/}).click();}else await g.getByRole('button',{name:'Start'}).click();
 await p.waitForTimeout(3500+(o.delay??0));const n=await p.evaluate(()=>window.__n)-n0;const t=await g.innerText({timeout:500}).catch(()=>'no tour');const ok=n===1&&t.replace(/\s+/g,' ').startsWith(o.first)&&new URL(p.url()).pathname==='/board';if(!ok)bad++;console.log(ok?'ok  ':'BAD ',role,url,JSON.stringify(o),'page changes',n,'|',t.replace(/\s+/g,' ').slice(0,40));}catch(e){bad++;console.log('BAD ',role,url,String(e.message).split('\n')[0]);}finally{await c.close();}};
// Every step must be there however slowly the board arrives: a page that is still appearing once made the tour skip steps.
const all={viewer:'1 of 5 Your boards',member:'1 of 4 Plan by date',owner:'1 of 4 Plan by date',manager:'1 of 4 Plan by date'};
const go=(role,url,o={})=>run(role,url,{first:all[role],...o});
await Promise.all([go('viewer','/projects'),go('viewer','/projects',{width:390}),go('member','/inbox'),go('manager','/settings?tab=releases',{show:true})]);
await Promise.all([go('member','/projects',{delay:400}),go('viewer','/',{delay:150,fresh:true}),go('owner','/settings?tab=releases')]);
for(const delay of [0,250,600,1000,1500])await Promise.all([go('member','/projects',{delay}),go('member','/inbox',{delay}),go('viewer','/projects',{delay})]);
await browser.close();await Promise.race([api.close(),new Promise(r=>setTimeout(r,3000))]);console.log(bad?'FAILED '+bad:'ALL OK');process.exit(bad?1:0);
