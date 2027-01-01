import {Readable} from 'node:stream';

// One stream per visible page. A burst of writes shares a single queue read.
export function liveHub(worker,env,serverless=false){
 const rooms=new Map();
 const MAX_ROOMS=250,MAX_CLIENTS_PER_ROOM=100,MAX_CLIENTS=1000;
 let totalClients=0;
 let watcher,midnight;
 // Share one IST midnight timer across all connected clinics.
 function scheduleReset(){
  const next=new Date();
  next.setUTCHours(18,30,0,0);
  const now=Date.now();
  if(next.getTime()<=now)next.setUTCDate(next.getUTCDate()+1);
  midnight=setTimeout(()=>{
   for(const id of rooms.keys())changed(id);
   scheduleReset();
  },next.getTime()-now);
  midnight.unref?.();
 }
 function changed(cid){
  const room=rooms.get(cid);
  if(!room||room.scheduled)return;
  room.scheduled=setTimeout(()=>{
   room.scheduled=null;
   const batch={};
   for(const send of room.clients)send(batch);
  },25);
 }
 function watch(){
  if(!serverless||watcher||!env.DB.conn)return;
  const stream=watcher=env.DB.conn.db.watch([{$match:{'ns.coll':{$in:['tokens','clinics','orders','members','clinic_trials']}}}],{fullDocument:'updateLookup'});
  stream.on('change',e=>{
   const c=e.fullDocument;
   if(c)changed(c.clinic_id||c.id);
   else for(const id of rooms.keys())changed(id);
  });
  stream.on('error',()=>{for(const room of rooms.values())for(const send of room.clients)send.close()});
 }
 function publish(path){
  const match=path.match(/^\/api\/(?:clinic|public\/clinics|super\/clinics)\/([\w-]+)/);
  if(match)changed(match[1]);
  else if(path.includes('webhook')||path.endsWith('/logout'))for(const id of rooms.keys())changed(id);
 }
 function subscribe(req){
  const url=new URL(req.url);
  const match=url.pathname.match(/^\/api\/live\/(staff|patient)\/([\w-]{1,80})$/);
  if(!match||req.method!=='GET')return null;
  const [,role,id]=match;
  const token=url.searchParams.get('token');
  if(token&&!/^[\w-]{1,80}$/.test(token))return new Response(null,{status:400});
  if(req.headers.get("sec-fetch-site")==="cross-site")return new Response(null,{status:403});
  const existingRoom=rooms.get(id);
  if(totalClients>=MAX_CLIENTS||(!existingRoom&&rooms.size>=MAX_ROOMS)||(existingRoom&&existingRoom.clients.size>=MAX_CLIENTS_PER_ROOM))return new Response(null,{status:429,headers:{'Retry-After':'15','Cache-Control':'no-store'}});
  const room=existingRoom??{clients:new Set()};
  if(!rooms.size)scheduleReset();
  rooms.set(id,room);
  const encoder=new TextEncoder();
  let close;
  const body=new ReadableStream({
   start(controller){
    let busy=false,pending,closed=false,last='',expiry=Infinity,first=true;
    const write=text=>controller.enqueue(encoder.encode(text));
    const pulse=setInterval(()=>{
     if(Date.now()>=expiry)expiry=Infinity;
     changed(id);
     if(controller.desiredSize>0)write(': ping\n\n');
    },20000);
    const lifetime=serverless?setTimeout(()=>close(),52000):null;
    close=()=>{
     if(closed)return;
     closed=true;clearInterval(pulse);clearTimeout(lifetime);
     req.signal.removeEventListener('abort',close);
     if(room.clients.delete(send))totalClients--;
     if(!room.clients.size){clearTimeout(room.scheduled);rooms.delete(id)}
     if(!rooms.size)clearTimeout(midnight);
     if(!rooms.size&&watcher){void watcher.close().catch(()=>{});watcher=null}
     try{controller.close()}catch{}
    };
    async function send(batch){
     if(closed)return;
     if(busy){pending=batch;return}
     busy=true;
     try{
      const result=await worker.live(req,env,role,id,token,batch);
      if(closed)return;
      expiry=result.expiry>Date.now()?result.expiry:Infinity;
      const data=JSON.stringify(result.data);
      if(data!==last){
       if(controller.desiredSize<=0)return close();
       write((first?'retry: 1500\n\n':'')+'data: '+data+'\n\n');first=false;last=data;
      }
     }catch(e){
      if(!closed){
       const data=JSON.stringify({error:e.status||503});
       if(data!==last)write('data: '+data+'\n\n');
       last=data;
       if(e.status!==423)close();
      }
     }finally{
      busy=false;
      if(pending){const next=pending;pending=null;void send(next)}
     }
    }
    send.close=close;
    room.clients.add(send);totalClients++;
    req.signal.addEventListener('abort',close,{once:true});
    if(req.signal.aborted)return close();
    watch();void send({});
   },
   cancel(){close()}
  });
  return new Response(body,{headers:{'Content-Type':'text/event-stream','Cache-Control':'no-store, no-transform','X-Accel-Buffering':'no'}});
 }
 return {subscribe,publish};
}

export function pipeLive(response,res){
 res.writeHead(200,Object.fromEntries(response.headers));
 const stream=Readable.fromWeb(response.body);
 res.once('close',()=>stream.destroy());
 stream.on('error',()=>res.destroy()).pipe(res);
}
