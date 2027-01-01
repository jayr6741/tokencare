import {isoDay} from '../core/security.mjs';
import {clinicAvailability} from './scheduling.mjs';
// Token numbers are immutable; queue_order controls only the waiting sequence.
const position=t=>t.queue_order??t.number;
const orderWaiting=rows=>rows.filter(t=>t.status==='Waiting').sort((a,b)=>position(a)-position(b)||a.number-b.number);
const waitingRows=async(db,cid,day)=>orderWaiting(await db.find('tokens',{clinic_id:cid,day,status:'Waiting'}));
const endPosition=(waiting,minimum=0)=>waiting.reduce((max,t)=>Math.max(max,position(t)),minimum)+1;
async function queue(db,cid){
 const rows=await db.find('tokens',{clinic_id:cid,day:isoDay(),status:{$ne:'Reserved'}},{number:1});
 return [...rows.filter(t=>t.status==='Serving'),...orderWaiting(rows),...rows.filter(t=>!['Serving','Waiting'].includes(t.status))].map(({id,number,alias,status,created_at,called_at,completed_at})=>({id,number,alias,status,created_at,called_at,completed_at}));
}
async function publicStatus(db,c,rows){const records=rows??await queue(db,c.id);const serving=records.find(t=>t.status==='Serving');return {id:c.id,name:c.name,doctor:c.doctor,timing:c.timing,duration:c.duration,nowServing:serving?.number??null,waiting:records.filter(t=>t.status==='Waiting').length,...clinicAvailability(c)}}
async function tokenStatus(db,c,t,rows){
 const records=rows??await queue(db,c.id),current=records.find(x=>x.status==='Serving'),latest=records.find(x=>x.id===t.id);
 const status=t.day!==isoDay()&&['Waiting','Serving','Missed'].includes(t.status)?'Expired':latest?.status??t.status;
 const waiting=records.filter(x=>x.status==='Waiting'),index=waiting.findIndex(x=>x.id===t.id);
 const ahead=status==='Waiting'&&index>=0?index+(current?1:0):0;
 return {id:t.id,number:t.number,status,ahead,nowServing:current?.number??null,clinic:c.name};
}
async function callWaiting(tx,next,time){
 if(!next)return null;
 const called_at=Math.max(time,(next.called_at??0)+1);
 await tx.update('tokens',{id:next.id,status:'Waiting'},{$set:{status:'Serving',called_at}});
 await tx.update('patient_push',{token_id:next.id},{$set:{delivery_turn:called_at,sent_at:null,last_attempt_at:null}},{many:true});
 return {...next,status:'Serving',called_at};
}

export {position,orderWaiting,waitingRows,endPosition,queue,publicStatus,tokenStatus,callWaiting};
