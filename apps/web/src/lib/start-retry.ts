export const START_RETRY_KEY = 'flowboard.start-retry.v1';

/**
 * First script in the page (app/layout.tsx). For a few seconds after a deploy a page can arrive before all its files.
 * React then never starts and the page stays blank, and no file of ours can be trusted to fix that, so this is inline.
 * The framework puts its files above this script, so one can fail before we listen: the load event looks back for those.
 * Tries again after 2, 5 and 10 seconds, then says so. Once the app runs it does nothing: see update-reload.ts.
 */
export const START_RETRY_SCRIPT = `(function(){var due=false;
function say(){due=true;setTimeout(function(){if(document.documentElement.dataset.started)return;
var p=document.createElement('p');p.setAttribute('role','alert');p.style.cssText='max-width:420px;margin:15vh auto;padding:20px;font:16px/1.5 system-ui,sans-serif';
p.textContent='Flowboard couldn\\u2019t load all its files. Check your connection, then reload the page.';document.body.replaceChildren(p)},1000)}
function miss(url,css){if(due||String(url).indexOf(location.origin+'/_next/static/')!==0||document.documentElement.dataset.started)return;
var n;try{n=Number(sessionStorage.getItem('${START_RETRY_KEY}')||0);if(!(n<3))return say();sessionStorage.setItem('${START_RETRY_KEY}',String(n+1))}catch(x){return say()}
due=true;if(css)document.documentElement.dataset.styleRetry='1';setTimeout(function(){if(css||!document.documentElement.dataset.started)location.reload()},[2000,5000,10000][n])}
addEventListener('error',function(e){var t=e.target;if(!t)return;
if(t.tagName==='SCRIPT')miss(t.src,false);else if(t.tagName==='LINK'&&t.rel==='stylesheet')miss(t.href,true)},true);
addEventListener('load',function(){performance.getEntriesByType('resource').forEach(function(r){
if(r.initiatorType==='script'&&r.responseStatus>=400)miss(r.name,false)})})})()`;

/** Called when the app is on screen: later failures belong to the error pages, and a new visit gets its three tries back. */
export function markStarted(): void {
  document.documentElement.dataset.started = '1';
  // The app also starts without a style file. Keep the count then, or a file that stays missing reloads the page forever.
  if (document.documentElement.dataset.styleRetry) return;
  try { sessionStorage.removeItem(START_RETRY_KEY); } catch { /* blocked storage */ }
}
