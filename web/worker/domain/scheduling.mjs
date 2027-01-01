import {DAY,isoDay,now,fail} from '../core/security.mjs';
// Advance appointments use the existing indexed key-value store, one bounded
// record per clinic and IST date. All writes serialize with queue mutations.
const appointmentDate=(offset=0)=>new Date(Date.parse(isoDay()+'T00:00:00Z')+offset*DAY).toISOString().slice(0,10);
const appointmentDates=()=>[appointmentDate(0),appointmentDate(1),appointmentDate(2)];
const apKey=(cid,date)=>'appointments:'+cid+':'+date;
const apConfigKey=cid=>'appointment-schedule:'+cid;
const apMinutes=v=>typeof v==='string'&&/^([01]\d|2[0-3]):[0-5]\d$/.test(v)?Number(v.slice(0,2))*60+Number(v.slice(3)):NaN;
const apTime=n=>String(Math.floor(n/60)).padStart(2,'0')+':'+String(n%60).padStart(2,'0');
const apStamp=(date,time)=>Date.parse(date+'T'+time+':00+05:30');
const defaultAppointmentSchedule={enabled:false,start:'10:00',end:'13:00',minutes:15,weekdays:[0,1,2,3,4,5,6],breakStart:null,breakEnd:null,autoPause:false};
function clinicHours(c){try{return c?.schedule_hours?JSON.parse(c.schedule_hours):null}catch{return null}}
function legacyHours(timing){
 const times=[...String(timing||'').matchAll(/(\d{1,2}):([0-5]\d)\s*(AM|PM)/gi)].map(m=>Number(m[1])%12*60+Number(m[2])+(m[3].toUpperCase()==='PM'?720:0));
 return times.length===2&&times[0]<times[1]?{start:apTime(times[0]),end:apTime(times[1])}:{};
}
function validateHours(b){
 const start=apMinutes(b.start),end=apMinutes(b.end),breakStart=b.breakStart||null,breakEnd=b.breakEnd||null;
 if(!Number.isFinite(start)||!Number.isFinite(end)||end<=start||!Array.isArray(b.weekdays)||!b.weekdays.length||b.weekdays.some(v=>!Number.isInteger(v)||v<0||v>6)||typeof b.autoPause!=='boolean')throw fail(400,'Choose valid opening and closing times and working days');
 if(breakStart!==null||breakEnd!==null){const a=apMinutes(breakStart),z=apMinutes(breakEnd);if(!Number.isFinite(a)||!Number.isFinite(z)||a<start||z>end||a>=z||a===start&&z===end)throw fail(400,'Break must be inside clinic hours and end after it starts');}
 return {start:b.start,end:b.end,breakStart,breakEnd,weekdays:[...new Set(b.weekdays)].sort(),autoPause:b.autoPause};
}
const timeLabel=t=>{const n=apMinutes(t),h=Math.floor(n/60);return (h%12||12)+':'+String(n%60).padStart(2,'0')+' '+(h<12?'AM':'PM')};
function hoursLabel(h){return timeLabel(h.start)+' – '+timeLabel(h.end)+(h.breakStart?' · Break '+timeLabel(h.breakStart)+' – '+timeLabel(h.breakEnd):'')}
function clinicAvailability(c,nowMs=now()){
 const h=clinicHours(c);if(!h)return {};
 const local=new Date(nowMs+330*60000),minute=local.getUTCHours()*60+local.getUTCMinutes();
 const closed=!h.weekdays.includes(local.getUTCDay())||minute<apMinutes(h.start)||minute>=apMinutes(h.end);
 const onBreak=!closed&&h.breakStart&&minute>=apMinutes(h.breakStart)&&minute<apMinutes(h.breakEnd);
 const clinicStatus=closed?'Closed':onBreak?'Break':'Open';
 return {clinicStatus,bookingOpen:!h.autoPause||clinicStatus!=='Closed'};
}
async function apSchedule(db,cid,c=null){const clinic=c??await db.findOne('clinics',{id:cid}),row=await db.findOne('platform_settings',{key:apConfigKey(cid)});return {...defaultAppointmentSchedule,...legacyHours(clinic?.timing),...(row?JSON.parse(row.value):{}),...(clinicHours(clinic)??{})}}
async function apRead(db,cid,date){const row=await db.findOne('platform_settings',{key:apKey(cid,date)});return row?JSON.parse(row.value):[]}
async function apWrite(db,cid,date,rows){await db.update('platform_settings',{key:apKey(cid,date)},{$set:{value:JSON.stringify(rows),updated_at:now()}},{upsert:true})}
function apValidateSchedule(b){
 const hours=validateHours(b),minutes=b.minutes;
 if(typeof b.enabled!=='boolean'||![5,10,15,20,30,45,60].includes(minutes)||apMinutes(hours.end)-apMinutes(hours.start)<minutes)throw fail(400,'Choose valid opening hours, slot duration and weekdays');
 return {...hours,enabled:b.enabled,minutes};
}
function apSlots(schedule,date,records,sub){
 if(!schedule.enabled||!schedule.weekdays.includes(new Date(date+'T00:00:00Z').getUTCDay()))return [];
 const slots=[];
 for(let i=apMinutes(schedule.start);i+schedule.minutes<=apMinutes(schedule.end);i+=schedule.minutes){
  const time=apTime(i),stamp=apStamp(date,time);
  if(stamp<=now()||sub?.expiresAt!=null&&stamp+schedule.minutes*60000>sub.expiresAt)continue;
  if(schedule.breakStart&&i<apMinutes(schedule.breakEnd)&&i+schedule.minutes>apMinutes(schedule.breakStart))continue;
  // A changed schedule must not overlap previously reserved appointment windows.
  if(records.some(r=>r.status!=='Cancelled'&&i<apMinutes(r.time)+r.minutes&&i+schedule.minutes>apMinutes(r.time)))continue;
  slots.push(time);
 }
 return slots;
}
const apPublic=r=>({id:r.id,date:r.date,time:r.time,minutes:r.minutes,status:r.status,tokenId:r.tokenId??null,tokenNumber:r.tokenNumber??null});
const apStaff=r=>({...apPublic(r),name:r.name,createdAt:r.createdAt});

export {appointmentDate,appointmentDates,apKey,apConfigKey,apMinutes,clinicHours,validateHours,hoursLabel,clinicAvailability,apSchedule,apRead,apWrite,apValidateSchedule,apSlots,apPublic,apStaff};
