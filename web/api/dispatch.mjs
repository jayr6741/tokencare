import {waitUntil} from '@vercel/functions';
import {liveHub} from '../server/live.mjs';
// Vercel Node.js function. The same built worker serves HTML, protected pages,
// static assets and APIs so QR URLs and native session cookies stay same-origin.
import worker from '../dist/server/index.js';
import {readConfig} from '../server/config.mjs';
import {openDatabase} from '../server/database.mjs';
import {isIP} from 'node:net';
let active;
async function connection(cfg){
 if(!active)active=openDatabase(cfg.MONGODB_URI,cfg.MONGODB_DB).then(async handle=>{
  if(!await handle.DB.findOne('accounts',{email:cfg.workerEnv.OWNER_EMAIL,legacy_verified:1})){
   await handle.close();throw Error('Owner setup required');
  }
  return handle;
 }).catch(error=>{active=undefined;throw error});
 return active;
}
const error=(status,message)=>Response.json({error:message},{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
export function createHandler(getConfig=()=>readConfig(),getConnection=connection,context=undefined){
 let live;
 return async function handler(request){
  const started=performance.now();
  try{
   const cfg=getConfig(),incoming=new URL(request.url);
   let route=incoming.pathname;
   const params=new URLSearchParams(incoming.search);
   // Vercel may expose the original request or the rewritten function path.
   if(route==='/api/dispatch'||route==='/api/dispatch/'){
    const values=params.getAll('__cf_path');
    if(values.length!==1)return error(404,'Not found');
    route='/'+values[0].replace(/^\//,'');
   }
   params.delete('__cf_path');
   if(!route.startsWith('/')||route.startsWith('//')||route.includes('\\')||route.includes('\u0000'))return error(400,'Invalid path');
   const target=new URL(route,cfg.origin);
   if(target.origin!==cfg.origin)return error(400,'Invalid path');
   target.search=params.toString();
   const h=new Headers(request.headers);
   for(const k of Array.from(h.keys()))if(k.startsWith('oai-')||k.startsWith('x-forwarded-')||['host','cf-connecting-ip','content-length','transfer-encoding','connection'].includes(k))h.delete(k);
   const ip=request.headers.get('x-vercel-forwarded-for')?.split(',')[0]?.trim();
   h.set('cf-connecting-ip',ip&&isIP(ip)?ip:'unknown');
   let body;
   if(!['GET','HEAD'].includes(request.method)){
    if(Number(request.headers.get('content-length')||0)>110000)return error(413,'Request too large');
    const reader=request.body?.getReader(),chunks=[];let size=0;
    if(reader){for(;;){const next=await reader.read();if(next.done)break;size+=next.value.byteLength;if(size>110000){await reader.cancel();return error(413,'Request too large')}chunks.push(Buffer.from(next.value))}}
    body=Buffer.concat(chunks);
   }
   const requireDB=target.pathname.startsWith('/api/')||/^\/dashboard\/?$/.test(route)||/^\/super-admin(?:\/index\.html|\/)?$/.test(target.pathname);
   const db=requireDB?(await getConnection(cfg)).DB:null;
   const req=new Request(target,{method:request.method,headers:h,body,signal:request.signal});
   const env={...cfg.workerEnv,DB:db};
   if(db&&target.pathname.startsWith('/api/live/')){
    live??=liveHub(worker,env,true);
    const stream=live.subscribe(req);
    if(stream)return stream;
   }
   const response=await worker.fetch(req,env,context);
   if(request.method==='POST'&&/^\/api\/clinic\/[\w-]+\/queue(?:\/|$)/.test(target.pathname)){
    const ms=Math.round(performance.now()-started);
    response.headers.set('Server-Timing','queue;dur='+ms);
    if(ms>2500)console.info('ClinicFlow slow queue request',ms+'ms',response.status);
   }
   if(response.ok&&body)live?.publish(target.pathname);
   return response;
  }catch(e){console.error('ClinicFlow function error:',e?.name||'Error');return error(503,'Service temporarily unavailable. Check deployment configuration.')}
 }
}
export default {fetch:createHandler(undefined,undefined,{waitUntil})};
