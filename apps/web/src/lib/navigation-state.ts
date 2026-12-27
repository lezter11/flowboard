export function sameDraftScope(current:string,target:string):boolean {
  const a=new URL(current,'http://local'),b=new URL(target,a);
  // ?id=x&boards=x is the same single board as ?id=x: the board page tidies one into the other, sometimes after typing has begun.
  const value=(url:URL,key:string)=>{const found=url.searchParams.get(key);return key==='boards'&&found===url.searchParams.get('id')?null:found;};
  return a.origin===b.origin&&a.pathname===b.pathname&&['id','board','boards','project','openBoard','import'].every((key)=>value(a,key)===value(b,key));
}
export function createNavigationGuard(){
  let pending:{href:string;proceed:()=>void}|null=null;const listeners=new Set<()=>void>();const emit=()=>listeners.forEach((fn)=>fn());
  return {get:()=>pending,subscribe:(fn:()=>void)=>{listeners.add(fn);return()=>{listeners.delete(fn);};},request(current:string,href:string,dirty:boolean,proceed:()=>void){if(!dirty||sameDraftScope(current,href)){proceed();return;}pending={href,proceed};emit();},stay(){pending=null;emit();},leave(){const next=pending;pending=null;emit();next?.proceed();}};
}
export const navigationGuard=createNavigationGuard();
