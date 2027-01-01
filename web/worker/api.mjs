const SEC=1000, DAY=86400000;
const enc=new TextEncoder(),dec=new TextDecoder();
const fail=(status,message)=>Object.assign(new Error(message),{status});
const found=(r)=>!!r.matchedCount;
const paidFilter=(cid,time)=>({clinic_id:cid,mode:'live',status:'Paid',payment_id:{$type:'string'},expires_at:{$gt:time}});
const validTrial=(cid,time)=>({clinic_id:cid,revoked_at:null,expires_at:{$gt:time}});
async function entitled(db,cid,time=Date.now()){
 const c=await db.findOne('clinics',{id:cid,status:'Active'});
 return !!c&&(!!await db.findOne('orders',paidFilter(cid,time))||!!await db.findOne('clinic_trials',validTrial(cid,time)));
}
const uuid=()=>crypto.randomUUID();
const now=()=>Date.now();
const isoDay=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
const email=v=>String(v||'').trim().toLowerCase();
function clean(v,max=80){if(typeof v!=='string'||!v.trim()||v.trim().length>max)throw fail(400,'Invalid text field');return v.trim()}
function isEmail(v){return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)&&v.length<=160}
const SESSION_COOKIE='__Host-clinicflow_session', LOCAL_SESSION_COOKIE='clinicflow_local_dev_session', SESSION_TTL=7*DAY;
// Plain HTTP cookies are permitted only on an explicitly enabled loopback dev server.
function localHttp(req,env){const u=new URL(req.url);return env.LOCAL_DEV_HTTP===true&&u.protocol==='http:'&&['localhost','127.0.0.1'].includes(u.hostname)}
function cookieName(req,env){return localHttp(req,env)?LOCAL_SESSION_COOKIE:SESSION_COOKIE}
function sessionCookie(req,env,token,maxAge){return cookieName(req,env)+'='+token+'; Path=/; '+(localHttp(req,env)?'':'Secure; ')+'HttpOnly; SameSite=Lax; Max-Age='+maxAge}
function legacyIdentity(req,env){if(typeof TRUST_SITES_IDENTITY!=='undefined'&&!TRUST_SITES_IDENTITY)return null;const id=req.headers.get('oai-authenticated-user-id'),mail=email(req.headers.get('oai-authenticated-user-email'));return id&&isEmail(mail)?{id,email:mail,super:mail===email(env.OWNER_EMAIL),verified:true,legacy:true}:null}
function sessionToken(req,env){const name=cookieName(req,env),match=(req.headers.get('cookie')||'').split(';').map(v=>v.trim()).find(v=>v.startsWith(name+'='));const token=match?.slice(name.length+1);return /^[a-f0-9]{64}$/.test(token||'')?token:null}
async function nativeIdentity(req,env){const token=sessionToken(req,env);if(!token)return null;const session=await env.DB.findOne('account_sessions',{token_hash:await hash(token),expires_at:{$gt:now()}});if(!session)return null;const a=await env.DB.findOne('accounts',{email:session.email});if(!a)return null;return {id:a.principal_id,email:a.email,verified:a.legacy_verified===1,super:a.legacy_verified===1&&a.email===email(env.OWNER_EMAIL),legacy:false}}
async function identity(req,env){return await nativeIdentity(req,env)||legacyIdentity(req,env)}
async function auth(req,env){const u=await identity(req,env);if(!u)throw fail(401,'Sign in required');return u}
async function clinicAuth(req,env){
 const u=await auth(req,env);
 if(u.super)throw fail(403,'A clinic account is required.');
 return u;
}
async function superAuth(req,env){const u=await auth(req,env);if(!u.super)throw fail(403,'Access denied');return u}
function passwordValue(v){if(typeof v!=='string'||v.length<10||v.length>128)throw fail(400,'Use a password of 10–128 characters.');return v}
async function passwordHash(env,password,salt){if(!/^[a-f0-9]{64}$/i.test(env.CONFIG_ENCRYPTION_KEY||''))throw fail(503,'Secure account setup is not available');const secret=await crypto.subtle.importKey('raw',fromHex(env.CONFIG_ENCRYPTION_KEY),{name:'HMAC',hash:'SHA-256'},false,['sign']);const peppered=await crypto.subtle.sign('HMAC',secret,enc.encode('clinicflow-password-v1:'+password));const material=await crypto.subtle.importKey('raw',peppered,'PBKDF2',false,['deriveBits']);return hex(new Uint8Array(await crypto.subtle.deriveBits({name:'PBKDF2',hash:'SHA-256',salt:fromHex(salt),iterations:100000},material,256)))}
function constantEqual(a,b){if(a.length!==b.length)return false;let diff=0;for(let i=0;i<a.length;i++)diff|=a.charCodeAt(i)^b.charCodeAt(i);return diff===0}
function randomHex(bytes){return hex(crypto.getRandomValues(new Uint8Array(bytes)))}
async function sessionResponse(req,env,mail,data,status=200){const db=env.DB,token=randomHex(32),time=now(),expiry=time+SESSION_TTL;await db.insert('account_sessions',{token_hash:await hash(token),email:mail,expires_at:expiry,expiresAt:new Date(expiry),created_at:time});const result=json(data,status);result.headers.append('Set-Cookie',sessionCookie(req,env,token,Math.floor(SESSION_TTL/1000)));return result}
async function accountLimit(req,env,mail,action){const ip=req.headers.get('cf-connecting-ip')||'unknown';await limited(env.DB,'auth:'+action+':ip:'+await hash(ip),45,900000);await limited(env.DB,'auth:'+action+':email:'+await hash(mail+'|'+ip),8,900000)}
async function inviteFor(db,mail,code){if(typeof code!=='string'||!(/^[a-f0-9]{32}$/i.test(code.trim())))return null;const i=await db.findOne('staff_invites',{email:mail,code_hash:await hash(code.trim().toLowerCase()),expires_at:{$gt:now()}});if(!i||!await db.findOne('members',{clinic_id:i.clinic_id,email:mail,user_id:null}))return null;return i}
async function joinInvite(db,u,invite){return db.clinicTransaction(invite.clinic_id,async tx=>{const current=await tx.findOne('staff_invites',{clinic_id:invite.clinic_id,email:u.email,code_hash:invite.code_hash,expires_at:{$gt:now()}});if(!current)throw fail(409,'Invitation has expired or already been used');const updated=await tx.update('members',{clinic_id:invite.clinic_id,email:u.email,user_id:null},{$set:{user_id:u.id}});if(!found(updated))throw fail(409,'Invitation has expired or already been used');await tx.remove('staff_invites',{clinic_id:invite.clinic_id,email:u.email,code_hash:invite.code_hash});await audit(tx,u,invite.clinic_id,'staff.invite.accept');return invite.clinic_id})}
async function inviteStatement(db,cid,mail){const code=randomHex(16),time=now();await db.update('staff_invites',{clinic_id:cid,email:mail},{$set:{code_hash:await hash(code),expires_at:time+7*DAY,created_at:time}},{upsert:true});return code}
async function body(req){const type=req.headers.get('content-type')||'';if(!type.includes('application/json'))throw fail(415,'JSON required');const raw=await req.text();if(raw.length>20000)throw fail(413,'Request too large');try{const parsed=JSON.parse(raw);if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))throw Error('Expected object');return parsed}catch{throw fail(400,'Invalid JSON object')}}
function sameOrigin(req){if(['POST','PATCH','DELETE'].includes(req.method)){const o=req.headers.get('origin');if(!o||o!==new URL(req.url).origin)throw fail(403,'Invalid origin')}}
async function audit(db,user,clinic,action,detail=''){await db.insert('audit',{id:uuid(),actor:user?.email||null,clinic_id:clinic||null,action,detail:String(detail).slice(0,200),created_at:now()})}
const DEFAULT_TRIAL={days:7};
function validateTrialDays(days){if(!Number.isInteger(days)||days<1||days>365)throw fail(400,'Trial duration must be 1–365 days');return days}
async function trialPolicy(db){const row=await db.findOne('platform_settings',{key:'trial_policy'});if(!row)return {...DEFAULT_TRIAL};try{const p=JSON.parse(row.value);return {days:validateTrialDays(p.days)}}catch{return {...DEFAULT_TRIAL}}}
function extensionRequest(t){return t?.extension_request_id?{id:t.extension_request_id,status:t.extension_status,reason:t.extension_reason||'',requestedAt:t.extension_requested_at,decidedAt:t.extension_decided_at,days:t.extension_days}:null}
async function trialInfo(db,cid){const t=await db.findOne('clinic_trials',{clinic_id:cid});if(!t)return {status:'Not granted',expiresAt:null,daysRemaining:0};const status=t.revoked_at!==null?'Revoked':t.expires_at>now()?'Active':'Expired';return {status,extensionRequest:extensionRequest(t),grantedAt:t.granted_at,expiresAt:t.expires_at,daysRemaining:status==='Active'?Math.ceil((t.expires_at-now())/DAY):0}}
async function subscription(db,cid){const a=await db.findOne('orders',paidFilter(cid,now()),{expires_at:-1});if(a)return {status:'Active',source:'paid',plan:a.plan_name,period:a.period,expiresAt:a.expires_at};const trial=await trialInfo(db,cid);if(trial.status==='Active')return {status:'Active',source:'trial',plan:'Free trial',expiresAt:trial.expiresAt,daysRemaining:trial.daysRemaining,extensionRequest:trial.extensionRequest};const p=await db.findOne('orders',{clinic_id:cid,mode:'live',status:'Paid'},{expires_at:-1});if(p&&(!trial.expiresAt||p.expires_at>=trial.expiresAt))return {status:'Expired',source:'paid',plan:p.plan_name,expiresAt:p.expires_at};if(trial.status==='Expired'||trial.status==='Revoked')return {status:'Expired',source:'trial',plan:'Free trial',expiresAt:trial.status==='Revoked'?null:trial.expiresAt,daysRemaining:0,canRequestExtension:trial.status==='Expired',extensionRequest:trial.extensionRequest};return {status:'No plan',source:null,plan:null,expiresAt:null}}
async function membership(db,cid,u,roles=['clinic','reception'],active=true){const m=await db.findOne('members',{clinic_id:cid,email:u.email}),c=await db.findOne('clinics',{id:cid});if(!c||!m||!roles.includes(m.role)||(m.user_id&&m.user_id!==u.id))throw fail(403,'Access denied');if(!m.user_id){if(!u.verified)throw fail(403,'Accept the clinic invitation code first');await db.update('members',{clinic_id:cid,email:u.email,user_id:null},{$set:{user_id:u.id}});const bound=await db.findOne('members',{clinic_id:cid,email:u.email});if(bound?.user_id!==u.id)throw fail(403,'Access denied')}const sub=await subscription(db,cid);if(active&&(c.status!=='Active'||sub.status!=='Active'))throw fail(402,'Active subscription required');return {u,clinic:{...c,role:m.role,user_id:u.id},sub}}
async function member(req,env,cid,roles=['clinic','reception'],active=true){return membership(env.DB,cid,await clinicAuth(req,env),roles,active)}
// Cheap authorization preflight before a serialized queue mutation; full
// membership and entitlement validation remains inside the transaction.
async function queueActor(req,env,cid){
 const u=await clinicAuth(req,env),m=await env.DB.findOne('members',{clinic_id:cid,email:u.email});
 if(!m||!['clinic','reception'].includes(m.role)||(m.user_id&&m.user_id!==u.id))throw fail(403,'Access denied');
 if(!m.user_id&&!u.verified)throw fail(403,'Accept the clinic invitation code first');
 return u;
}
async function publicClinic(db,cid,batch={}){const c=await db.findOne('clinics',{id:cid});if(!c||c.status!=='Active'||(await (batch.sub??=subscription(db,cid))).status!=='Active')throw fail(423,'Online booking is unavailable. Please contact clinic reception.');return c}
const terms={'term-3':3,'term-6':6,'term-12':12};
const termIds=Object.keys(terms);
function paidExpiry(start,period){
 if(period==='monthly'||period==='yearly')return start+(period==='monthly'?30:365)*DAY;
 const date=new Date(start),day=date.getUTCDate();
 date.setUTCMonth(date.getUTCMonth()+parseInt(period,10),1);
 const last=new Date(Date.UTC(date.getUTCFullYear(),date.getUTCMonth()+1,0)).getUTCDate();
 return date.setUTCDate(Math.min(day,last));
}
async function seedPlans(db){for(const [id,price] of [['term-3',499],['term-6',999],['term-12',1999]]){
 const name=terms[id]+' months',description='Queue management, QR booking and patient tracking';
 try{await db.update('plans',{id},{$setOnInsert:{name,price,description,enabled:1,created_at:now()}},{upsert:true})}catch(e){if(e.code!==11000)throw e}}}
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
async function limited(db,key,max,window){const n=now(),bucket=Math.floor(n/window),k=key+':'+bucket,expiry=(bucket+1)*window;try{await db.update('rate_buckets',{key:k},{$inc:{count:1},$setOnInsert:{expires_at:expiry,expiresAt:new Date(expiry)}},{upsert:true})}catch(e){if(e.code!==11000)throw e;await db.update('rate_buckets',{key:k},{$inc:{count:1}})}const row=await db.findOne('rate_buckets',{key:k});if(row.count>max)throw fail(429,'Too many requests. Try again shortly.')}
async function hash(s){return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',enc.encode(s)))).map(i=>i.toString(16).padStart(2,'0')).join('')}
async function callWaiting(tx,next,time){
 if(!next)return null;
 const called_at=Math.max(time,(next.called_at??0)+1);
 await tx.update('tokens',{id:next.id,status:'Waiting'},{$set:{status:'Serving',called_at}});
 await tx.update('patient_push',{token_id:next.id},{$set:{delivery_turn:called_at,sent_at:null,last_attempt_at:null}},{many:true});
 return {...next,status:'Serving',called_at};
}
async function allocateToken(tx,cid,visitor,alias,idempotent,user,deferCall=false){
 const day=isoDay(),id=uuid(),time=now();
 // Read only active queue rows and any matching retry key in one indexed
 // clinic/day query. The clinic transaction still serializes all writers.
 const rows=await tx.find('tokens',{clinic_id:cid,day,$or:[{visitor_key:visitor,...(idempotent?{}:{active:true})},{status:{$in:['Waiting','Serving']}}]},{number:-1});
 const existing=rows.find(t=>t.visitor_key===visitor&&(idempotent||t.active===true));
 if(existing)return {...existing,created:false};
 const last=await tx.findOne('tokens',{clinic_id:cid,day},{number:-1});
 const waiting=orderWaiting(rows);
 const number=(last?.number||0)+1,queue_order=endPosition(waiting,number-1);
 const current=rows.find(t=>t.status==='Serving');
 // A brand-new first token cannot have any notification subscriptions yet.
 // Save it directly as Serving instead of inserting then updating two collections.
 const immediate=!deferCall&&!current&&!waiting.length;
 const token=await tx.insert('tokens',{id,clinic_id:cid,day,number,queue_order,visitor_key:visitor,alias,status:immediate?'Serving':'Waiting',active:true,created_at:time,...(immediate?{called_at:time}:{})});
 if(user)await audit(tx,user,cid,'token.create',String(token.number));
 const called=deferCall?null:immediate?token:current?null:await callWaiting(tx,waiting[0],time);
 return {...token,created:true,called};
}
async function makeToken(env,ctx,origin,cid,visitor,alias,idempotent=false,user=null){
 const db=env.DB;
 const result=await db.clinicTransaction(cid,async tx=>{
 let deferCall=false;
 if(user)await membership(tx,cid,user);else{if(!await entitled(tx,cid))throw fail(423,'Booking unavailable');const c=await tx.findOne('clinics',{id:cid});const availability=clinicAvailability(c);if(availability.bookingOpen===false)throw fail(409,'Clinic is closed. Please try again during opening hours.');deferCall=availability.clinicStatus==='Break';}
 return allocateToken(tx,cid,visitor,alias,idempotent,user,deferCall);
 });
 if(result.called&&result.called.id!==result.id)await backgroundPush(ctx,notifyTurn(env,result.called,cid,origin));
 return result;
}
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
async function publicAppointments(db,cid){
 const batch={};await publicClinic(db,cid,batch);const schedule=await apSchedule(db,cid),sub=await batch.sub;
 const days=await Promise.all(appointmentDates().slice(1).map(async date=>({date,slots:apSlots(schedule,date,await apRead(db,cid,date),sub)})));
 return {enabled:schedule.enabled,days};
}
const hex=b=>Array.from(new Uint8Array(b)).map(x=>x.toString(16).padStart(2,'0')).join('');
const fromHex=s=>Uint8Array.from(s.match(/.{1,2}/g)||[],x=>parseInt(x,16));
async function keyFor(env){const key=env.CONFIG_ENCRYPTION_KEY;if(!/^[a-f0-9]{64}$/i.test(key||''))throw fail(503,'Secure settings are not initialized');return crypto.subtle.importKey('raw',fromHex(key),'AES-GCM',false,['encrypt','decrypt'])}
async function encrypt(env,obj){const iv=crypto.getRandomValues(new Uint8Array(12));const encrypted=await crypto.subtle.encrypt({name:'AES-GCM',iv},await keyFor(env),enc.encode(JSON.stringify(obj)));return hex(iv)+':'+hex(encrypted)}
// Web Push: stable encrypted VAPID keypair and RFC 8291 aes128gcm payloads.
const b64url=bytes=>btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
const unb64=s=>{if(typeof s!=='string'||!(/^[A-Za-z0-9_-]+$/.test(s)))throw fail(400,'Invalid push key');try{return Uint8Array.from(atob(s.replace(/-/g,'+').replace(/_/g,'/')+'='.repeat((4-s.length%4)%4)),c=>c.charCodeAt(0))}catch{throw fail(400,'Invalid push key')}};
function joinBytes(...parts){const a=parts.map(x=>new Uint8Array(x));const out=new Uint8Array(a.reduce((n,x)=>n+x.length,0));let off=0;for(const x of a){out.set(x,off);off+=x.length}return out}
async function decryptObject(env,value){const [iv,cipher]=value.split(':');return JSON.parse(dec.decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:fromHex(iv)},await keyFor(env),fromHex(cipher))))}
// The platform VAPID identity is supplied only by server-side environment.
async function vapidKeys(env){
 const value=env.WEB_PUSH_VAPID_ENCRYPTED;
 if(typeof value!=='string'||!(/^[a-f0-9]{24}:[a-f0-9]+$/i.test(value)))throw fail(503,'Notifications are not configured');
 try{const record=await decryptObject(env,value);const jwk=record.privateKey;
  if(!jwk||jwk.kty!=='EC'||jwk.crv!=='P-256'||!jwk.d||record.publicKey!==b64url(joinBytes(new Uint8Array([4]),unb64(jwk.x),unb64(jwk.y))))throw Error('Invalid VAPID identity');
  await crypto.subtle.importKey('jwk',jwk,{name:'ECDSA',namedCurve:'P-256'},false,['sign']);
  return record;
 }catch{throw fail(503,'Notifications are not configured correctly')}
}
// Remove the old encrypted DB copy only after validating the identical provisioned
// environment secret. Never rotate the key or remove a different record.
async function reconcileVapidEnvironment(env){
 await vapidKeys(env);
 await env.DB.remove('platform_settings',{key:'web_push_vapid',value:env.WEB_PUSH_VAPID_ENCRYPTED});
}

function normalizePushSubscription(b){let u;try{u=new URL(b?.endpoint)}catch{throw fail(400,'Invalid push endpoint')}const h=u.hostname;const supported=h==='fcm.googleapis.com'||h==='updates.push.services.mozilla.com'||h==='web.push.apple.com'||h.endsWith('.push.apple.com')||h.endsWith('.notify.windows.com');if(u.protocol!=='https:'||u.port||u.username||u.password||u.hash||!supported||u.href.length>2048)throw fail(400,'Unsupported browser notification provider');const pub=unb64(b?.keys?.p256dh),auth=unb64(b?.keys?.auth);if(pub.length!==65||pub[0]!==4||auth.length!==16)throw fail(400,'Invalid notification subscription');return {endpoint:u.href,keys:{p256dh:b64url(pub),auth:b64url(auth)}}}
async function hkdf(material,salt,info,bits){const key=await crypto.subtle.importKey('raw',material,'HKDF',false,['deriveBits']);return new Uint8Array(await crypto.subtle.deriveBits({name:'HKDF',hash:'SHA-256',salt,info},key,bits))}
async function encryptedPush(sub,payload){const ua=unb64(sub.keys.p256dh),auth=unb64(sub.keys.auth),pair=await crypto.subtle.generateKey({name:'ECDH',namedCurve:'P-256'},true,['deriveBits']),as=new Uint8Array(await crypto.subtle.exportKey('raw',pair.publicKey)),remote=await crypto.subtle.importKey('raw',ua,{name:'ECDH',namedCurve:'P-256'},false,[]),shared=new Uint8Array(await crypto.subtle.deriveBits({name:'ECDH',public:remote},pair.privateKey,256));const ikm=await hkdf(shared,auth,joinBytes(enc.encode('WebPush: info'),new Uint8Array([0]),ua,as),256),salt=crypto.getRandomValues(new Uint8Array(16)),cek=await hkdf(ikm,salt,enc.encode('Content-Encoding: aes128gcm\0'),128),nonce=await hkdf(ikm,salt,enc.encode('Content-Encoding: nonce\0'),96),key=await crypto.subtle.importKey('raw',cek,'AES-GCM',false,['encrypt']),message=joinBytes(enc.encode(JSON.stringify(payload)),new Uint8Array([2])),cipher=await crypto.subtle.encrypt({name:'AES-GCM',iv:nonce},key,message),head=new Uint8Array(21);head.set(salt);new DataView(head.buffer).setUint32(16,4096);head[20]=as.length;return joinBytes(head,as,cipher)}
async function vapidHeader(keys,endpoint,origin){const jwt=b64url(enc.encode(JSON.stringify({typ:'JWT',alg:'ES256'})))+'.'+b64url(enc.encode(JSON.stringify({aud:new URL(endpoint).origin,exp:Math.floor(now()/1000)+12*3600,sub:origin})));const key=await crypto.subtle.importKey('jwk',keys.privateKey,{name:'ECDSA',namedCurve:'P-256'},false,['sign']);const sig=await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},key,enc.encode(jwt));return 'vapid t='+jwt+'.'+b64url(sig)+', k='+keys.publicKey}
async function notifyTurn(env,token,clinicId,origin){const db=env.DB;if(!token||token.status!=='Serving'||!await db.findOne('tokens',{id:token.id,clinic_id:clinicId,status:'Serving',called_at:token.called_at}))return;const turn=token.called_at;const items=await db.find('patient_push',{token_id:token.id,delivery_turn:{$in:[null,turn]},sent_at:null,$or:[{last_attempt_at:null},{last_attempt_at:{$lt:now()-30000}}]}, {},5);if(!items.length)return;const keys=await vapidKeys(env);await Promise.allSettled(items.map(async row=>{const claim=await db.update('patient_push',{token_id:token.id,endpoint_hash:row.endpoint_hash,delivery_turn:{$in:[null,turn]},sent_at:null,$or:[{last_attempt_at:null},{last_attempt_at:{$lt:now()-30000}}]},{$set:{last_attempt_at:now(),delivery_turn:turn}});if(!found(claim))return;try{const sub=normalizePushSubscription(await decryptObject(env,row.encrypted_subscription)),payload={number:token.number,tokenId:token.id,clinicId,lang:row.language};const data=await encryptedPush(sub,payload),authorization=await vapidHeader(keys,sub.endpoint,origin);const response=await fetch(sub.endpoint,{method:'POST',headers:{Authorization:authorization,TTL:'180',Urgency:'high','Content-Encoding':'aes128gcm','Content-Type':'application/octet-stream'},body:data,redirect:'error',signal:AbortSignal.timeout(8000)});if(response.ok)await db.update('patient_push',{token_id:token.id,endpoint_hash:row.endpoint_hash,delivery_turn:turn},{$set:{sent_at:now()}});else if([404,410].includes(response.status))await db.remove('patient_push',{token_id:token.id,endpoint_hash:row.endpoint_hash,delivery_turn:turn});else console.warn('Patient push delivery was rejected',response.status)}catch(e){console.warn('Patient push delivery failed',e.name)}}))}
async function backgroundPush(ctx,promise){const safe=promise.catch(e=>console.warn('Patient notification error',e.name));if(ctx?.waitUntil){try{ctx.waitUntil(safe);return}catch{}}await safe}
const RAZORPAY_ENV=['RAZORPAY_KEY_ID','RAZORPAY_KEY_SECRET','RAZORPAY_WEBHOOK_SECRET'];
function paymentConfigStatus(env){
 const missing=RAZORPAY_ENV.filter(key=>typeof env[key]!=='string'||!env[key].trim());
 if(missing.length)return {configured:false,mode:null,missing,invalid:false,cfg:null};
 const keyId=env.RAZORPAY_KEY_ID.trim(),keySecret=env.RAZORPAY_KEY_SECRET.trim(),webhookSecret=env.RAZORPAY_WEBHOOK_SECRET.trim();
 if(!/^rzp_(test|live)_[A-Za-z0-9]+$/.test(keyId)||keyId.length>100||keySecret.length<8||keySecret.length>250||webhookSecret.length<16||webhookSecret.length>250)return {configured:false,mode:null,missing:[],invalid:true,cfg:null};
 const mode=keyId.startsWith('rzp_live_')?'live':'test';
 return {configured:true,mode,missing:[],invalid:false,cfg:{keyId,keySecret,webhookSecret,mode}};
}
async function config(env){return paymentConfigStatus(env).cfg}

async function rz(cfg,method,path,data){if(!cfg)throw fail(503,'Payments are not configured');const r=await fetch('https://api.razorpay.com/v1/'+path,{method,headers:{Authorization:'Basic '+btoa(cfg.keyId+':'+cfg.keySecret),'Content-Type':'application/json'},body:data?JSON.stringify(data):undefined,signal:AbortSignal.timeout(18000)});if(!r.ok)throw fail(502,'Razorpay request failed. Check account configuration.');return r.json()}
async function sigValid(secret,text,signature){if(!secret||!(/^[0-9a-f]{64}$/i.test(signature||'')))return false;const key=await crypto.subtle.importKey('raw',enc.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['verify']);return crypto.subtle.verify('HMAC',key,fromHex(signature),typeof text==='string'?enc.encode(text):text)}
async function settle(db,order,payment){if(payment.status!=='captured'||payment.order_id!==order.provider_order||payment.amount!==order.amount||payment.currency!=='INR'||payment.amount_refunded>0||!/^pay_/.test(payment.id||''))throw fail(409,'Captured payment could not be verified');return db.clinicTransaction(order.clinic_id,async tx=>{
 const current=await tx.findOne('orders',{id:order.id});if(!current)throw fail(404,'Order not found');if(current.status!=='Created')return current;
 const time=now();
 const prev=await tx.findOne('orders',{clinic_id:order.clinic_id,mode:order.mode,status:'Paid',expires_at:{$gt:time}},{expires_at:-1});
 await tx.update('orders',{id:order.id,status:'Created'},{$set:{status:'Paid',payment_id:payment.id,paid_at:time,expires_at:paidExpiry(Math.max(time,prev?.expires_at||0),order.period)}});
 return tx.findOne('orders',{id:order.id});
})}
const headers={'X-Content-Type-Options':'nosniff','Referrer-Policy':'strict-origin-when-cross-origin','Permissions-Policy':'camera=(),microphone=(),geolocation=()','Content-Security-Policy':"default-src 'self'; script-src 'self' https://checkout.razorpay.com; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; connect-src 'self' https://*.razorpay.com https://*.razorpay.in; frame-src https://*.razorpay.com https://*.razorpay.in; font-src 'self' data:; object-src 'none'; base-uri 'self'; form-action 'self' https://*.razorpay.com"};
const json=(v,status=200)=>new Response(JSON.stringify(v),{status,headers:{...headers,'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'}});
async function route(req,env,ctx){const db=env.DB,url=new URL(req.url),p=url.pathname,m=req.method;let match;
if(p==='/api/health'&&m==='GET'){await db.ping();if(env.WEB_PUSH_VAPID_ENCRYPTED)await reconcileVapidEnvironment(env);return json({ok:true,storage:'shared database',notifications:env.WEB_PUSH_VAPID_ENCRYPTED?'configured':'not configured'})}
if(p==='/api/payments/webhook'&&m==='POST'){const cfg=await config(env);if(!cfg)throw fail(503,'Payments not configured');const raw=new Uint8Array(await req.arrayBuffer());if(raw.byteLength>100000)throw fail(413,'Request too large');if(!await sigValid(cfg.webhookSecret,raw,req.headers.get('x-razorpay-signature')))throw fail(401,'Invalid signature');const event=JSON.parse(dec.decode(raw));const pe=event.payload?.payment?.entity;if(event.event==='payment.captured'&&pe?.order_id){const order=await db.findOne('orders',{provider_order:pe.order_id,mode:cfg.mode});if(order&&order.status==='Created'){const payment=await rz(cfg,'GET','payments/'+encodeURIComponent(pe.id));await settle(db,order,payment)}}else if(event.event==='refund.processed'){const refund=event.payload?.refund?.entity;if(refund?.payment_id){const order=await db.findOne('orders',{payment_id:refund.payment_id,mode:cfg.mode});if(order){const payment=await rz(cfg,'GET','payments/'+encodeURIComponent(refund.payment_id));if(payment.amount_refunded>=order.amount)await db.clinicTransaction(order.clinic_id,tx=>tx.update('orders',{id:order.id},{$set:{status:'Refunded'}}))}}}return json({ok:true})}
sameOrigin(req);
// Serverless-friendly one-shot queue reads use the same authorization and
// entitlement checks as the long-lived stream, without holding a function open.
if((match=p.match(/^\/api\/queue-snapshot\/(staff|patient)\/([\w-]{1,80})$/))&&m==='GET'){
 if(req.headers.get('sec-fetch-site')==='cross-site')throw fail(403,'Access denied');
 const token=url.searchParams.get('token');
 if(token&&!/^[\w-]{1,80}$/.test(token))throw fail(400,'Invalid token');
 const result=await live(req,env,match[1],match[2],token,{});
 return json(result.data);
}
if(p==='/api/auth/register'&&m==='POST'){const b=await body(req),mail=email(b.email);if(!isEmail(mail))throw fail(400,'Enter a valid email address');await accountLimit(req,env,mail,'register');const password=passwordValue(b.password);if(mail===email(env.OWNER_EMAIL))throw fail(409,'Use existing account setup for this email');if(await db.findOne('accounts',{email:mail}))throw fail(409,'An account already exists. Sign in instead.');const invite=b.inviteCode?await inviteFor(db,mail,b.inviteCode):null;if(b.inviteCode&&!invite)throw fail(400,'Invalid or expired invitation code');const membership=await db.findOne('members',{email:mail});if(membership&&!invite)throw fail(409,'This email belongs to an existing clinic. Set up your existing account or ask your clinic for an invitation code.');if(invite&&await db.findOne('members',{email:mail,user_id:{$ne:null}}))throw fail(409,'Set up your existing account first, then join the clinic');const salt=randomHex(16),id='local:'+uuid(),hashValue=await passwordHash(env,password,salt);try{await db.insert('accounts',{email:mail,principal_id:id,salt,password_hash:hashValue,trial_days:invite?undefined:(await trialPolicy(db)).days,legacy_verified:0,created_at:now()})}catch(e){if(await db.findOne('accounts',{email:mail}))throw fail(409,'Account already exists. Sign in.');throw e}let clinicId=null;if(invite){try{clinicId=await joinInvite(db,{id,email:mail},invite)}catch{}}await audit(db,{email:mail},clinicId,'account.register');return sessionResponse(req,env,mail,{ok:true,clinicId},201)}
if((p==='/api/auth/login'||p==='/api/auth/admin-login')&&m==='POST'){const b=await body(req),mail=email(b.email);if(!isEmail(mail)||typeof b.password!=='string'||b.password.length>128||!b.password)throw fail(400,'Enter your email and password');await accountLimit(req,env,mail,'login');const a=await db.findOne('accounts',{email:mail});const candidate=await passwordHash(env,b.password,a?.salt||'00'.repeat(16));if(!a||!constantEqual(candidate,a.password_hash))throw fail(401,'Incorrect email or password');
 const isAdmin=a.legacy_verified===1&&mail===email(env.OWNER_EMAIL);
 if(isAdmin!==(p==='/api/auth/admin-login'))throw fail(403,'This account cannot sign in to this panel.');
 const token=sessionToken(req,env);if(token)await db.remove('account_sessions',{token_hash:await hash(token)});return sessionResponse(req,env,mail,{ok:true,super:isAdmin})}
if(p==='/api/auth/logout'&&m==='POST'){const token=sessionToken(req,env);if(token)await db.remove('account_sessions',{token_hash:await hash(token)});const r=json({ok:true,legacySignedIn:!!legacyIdentity(req,env)});r.headers.append('Set-Cookie',sessionCookie(req,env,'',0));return r}
if(p==='/api/auth/legacy-setup'&&m==='GET'){const u=legacyIdentity(req,env);if(!u)return json({verified:false});const a=await db.findOne('accounts',{email:u.email});return json({verified:true,email:u.email,existing:!!a,linked:a?.principal_id===u.id})}
if(p==='/api/auth/legacy-setup'&&m==='POST'){const u=legacyIdentity(req,env);if(!u)throw fail(401,'Verify your existing account first');await accountLimit(req,env,u.email,'setup');const b=await body(req),password=passwordValue(b.password);const a=await db.findOne('accounts',{email:u.email});if(a)throw fail(409,a.principal_id===u.id?'Your password is already set. Sign in with it.':'Another account uses this email. Contact platform support.');if(u.super===false&&!await db.findOne('members',{email:u.email,$or:[{user_id:u.id},{user_id:null}]}))throw fail(403,'No existing clinic membership was found. Use the registration form instead.');const salt=randomHex(16),value=await passwordHash(env,password,salt);await db.insert('accounts',{email:u.email,principal_id:u.id,salt,password_hash:value,legacy_verified:1,created_at:now()});await audit(db,u,null,'account.legacy_setup');return sessionResponse(req,env,u.email,{ok:true,super:u.super},201)}
if(p==='/api/auth/accept-invite'&&m==='POST'){const u=await clinicAuth(req,env),b=await body(req);await accountLimit(req,env,u.email,'invite');const invite=await inviteFor(db,u.email,b.inviteCode);if(!invite)throw fail(400,'Invalid, expired or already used invitation code');return json({clinicId:await joinInvite(db,u,invite)})}

if(p==='/api/me'&&m==='GET'){const u=await identity(req,env);if(!u)return json({user:null,clinics:[]});const memberships=u.super?[]:await db.find('members',{email:u.email,...(u.verified?{$or:[{user_id:null},{user_id:u.id}]}:{user_id:u.id})});const clinics=[];for(const m of memberships){const c=await db.findOne('clinics',{id:m.clinic_id});if(c)clinics.push({id:c.id,name:c.name,doctor:c.doctor,status:c.status,role:m.role,subscription:await subscription(db,c.id)})}clinics.sort((a,b)=>a.name.localeCompare(b.name));return json({user:u,clinics,legacySignedIn:!!legacyIdentity(req,env)})}
if(p==='/api/plans'&&m==='GET'){await seedPlans(db);return json({plans:(await db.find('plans',{enabled:1,id:{$in:termIds}})).map(({id,name,price,description})=>({id,name,price,description}))})}
if(p==='/api/clinics'&&m==='POST'){const u=await clinicAuth(req,env);await limited(db,'register:'+u.id,10,DAY);const b=await body(req),name=clean(b.name),doctor=clean(b.doctor),cid=uuid(),time=now();await db.transaction(async tx=>{const account=await tx.findOne('accounts',{principal_id:u.id});
const start=account?.trial_days?account.created_at:time;
const days=account?.trial_days??(await trialPolicy(tx)).days;
await tx.insert('clinics',{id:cid,name,doctor,created_at:time});await tx.insert('members',{clinic_id:cid,email:u.email,user_id:u.id,role:'clinic',created_at:time});await tx.insert('clinic_trials',{clinic_id:cid,granted_at:start,expires_at:start+days*DAY,updated_at:time});await audit(tx,u,cid,'trial.auto',String(days));await audit(tx,u,cid,'clinic.create')});return json({id:cid},201)}
if((match=p.match(/^\/api\/public\/clinics\/([\w-]+)\/appointments$/))){
 const cid=match[1];
 if(m==='GET')return json(await publicAppointments(db,cid));
 if(m==='POST'){
  await publicClinic(db,cid);const b=await body(req),name=clean(b.name,50),date=b.date,time=b.time,requestId=b.requestId;
  if(!appointmentDates().slice(1).includes(date)||!Number.isFinite(apMinutes(time))||typeof requestId!=='string'||!(/^[a-f0-9-]{36}$/i.test(requestId)))throw fail(400,'Select an available appointment date and time');
  const ip=req.headers.get('cf-connecting-ip')||'unknown',rate=await hash((env.CONFIG_ENCRYPTION_KEY||'rate')+'|'+ip+'|'+cid);
  await limited(db,'appointment:'+rate,10,60000);await limited(db,'appointment-clinic:'+cid,100,60000);
  const record=await db.clinicTransaction(cid,async tx=>{
   const batch={};await publicClinic(tx,cid,batch);
   const records=await apRead(tx,cid,date),retry=records.find(r=>r.id===requestId);
   if(retry){if(retry.time!==time||retry.name!==name)throw fail(409,'Booking request already used');return retry}
   if(records.length>=500)throw fail(409,'Daily booking limit reached');
   const schedule=await apSchedule(tx,cid);
   if(!apSlots(schedule,date,records,await batch.sub).includes(time))throw fail(409,'This slot is no longer available. Please select another time.');
   const last=await tx.findOne('tokens',{clinic_id:cid,day:date},{number:-1}),tokenNumber=(last?.number||0)+1,tokenId=uuid();
   await tx.insert('tokens',{id:tokenId,clinic_id:cid,day:date,number:tokenNumber,visitor_key:'appointment:'+requestId,alias:name,status:'Reserved',active:false,created_at:now()});
   const r={id:requestId,date,time,minutes:schedule.minutes,name,status:'Confirmed',createdAt:now(),tokenId,tokenNumber};
   await apWrite(tx,cid,date,[...records,r]);return r;
  });
  return json({appointment:apPublic(record)},201);
 }
}
if((match=p.match(/^\/api\/public\/clinics\/([\w-]+)\/appointments\/(\d{4}-\d{2}-\d{2})\/([a-f0-9-]{36})$/))&&['GET','DELETE'].includes(m)){
 const [_,cid,date,id]=match;await publicClinic(db,cid);
 if(!appointmentDates().includes(date))throw fail(404,'Appointment not found');
 if(m==='DELETE'){
  const record=await db.clinicTransaction(cid,async tx=>{
   await publicClinic(tx,cid);const records=await apRead(tx,cid,date),r=records.find(x=>x.id===id);
   if(!r)throw fail(404,'Appointment not found');
   if(r.status==='Cancelled')return r;
   if(r.status!=='Confirmed')throw fail(409,'Contact reception to cancel this token');
   r.status='Cancelled';await tx.update('tokens',{id:r.tokenId,clinic_id:cid,day:date,status:'Reserved'},{$set:{status:'Cancelled',active:false,completed_at:now()}});await apWrite(tx,cid,date,records);return r;
  });return json({appointment:apPublic(record)});
 }
 const record=(await apRead(db,cid,date)).find(r=>r.id===id);
 if(!record)throw fail(404,'Appointment not found');return json({appointment:apPublic(record)});
}
if((match=p.match(/^\/api\/public\/clinics\/([\w-]+)$/))&&m==='GET'){const c=await publicClinic(db,match[1]);return json(await publicStatus(db,c))}
if((match=p.match(/^\/api\/public\/clinics\/([\w-]+)\/tokens$/))&&m==='POST'){const cid=match[1],c=await publicClinic(db,cid),b=await body(req);const visitor=clean(b.visitor,100);if(!/^[a-f0-9-]{36}$/i.test(visitor))throw fail(400,'Invalid booking session');const ip=req.headers.get('cf-connecting-ip')||'unknown';const key=await hash((env.CONFIG_ENCRYPTION_KEY||'rate')+'|'+ip+'|'+cid);await limited(db,'book:'+key,20,60000);await limited(db,'clinic:'+cid,300,60000);const t=await makeToken(env,ctx,url.origin,cid,await hash(visitor),'Walk-in visitor');return json(await tokenStatus(db,c,t),201)}
if((match=p.match(/^\/api\/public\/tokens\/([\w-]+)\/push-key$/))&&m==='GET'){const t=await db.findOne('tokens',{id:match[1]});if(!t||t.day!==isoDay()||!['Waiting','Serving','Missed'].includes(t.status))throw fail(404,'Active token not found');await publicClinic(db,t.clinic_id);return json({publicKey:(await vapidKeys(env)).publicKey})}
if((match=p.match(/^\/api\/public\/tokens\/([\w-]+)\/push$/))&&m==='POST'){const t=await db.findOne('tokens',{id:match[1]});if(!t||t.day!==isoDay()||!['Waiting','Serving','Missed'].includes(t.status))throw fail(404,'Active token not found');await publicClinic(db,t.clinic_id);await limited(db,'push:'+t.id,20,DAY);const b=await body(req),sub=normalizePushSubscription(b.subscription),lang=['hi','gu','en'].includes(b.language)?b.language:'en',endpointHash=await hash(sub.endpoint),value=await encrypt(env,sub);await db.remove('patient_push',{created_at:{$lt:now()-2*DAY}});const current=await db.clinicTransaction(t.clinic_id,async tx=>{const active=await tx.findOne('tokens',{id:t.id,day:isoDay(),active:true});if(!active||!await entitled(tx,t.clinic_id))throw fail(404,'Active token not found');const filter={token_id:t.id,endpoint_hash:endpointHash};if(!await tx.findOne('patient_push',filter)&&await tx.count('patient_push',{token_id:t.id})>=5)throw fail(429,'Too many devices for this token');await tx.update('patient_push',filter,{$set:{encrypted_subscription:value,language:lang},$setOnInsert:{created_at:now(),delivery_turn:active.status==='Serving'?active.called_at:null}},{upsert:true});return active});if(current?.status==='Serving')await backgroundPush(ctx,notifyTurn(env,current,t.clinic_id,url.origin));return json({enabled:true})}
if((match=p.match(/^\/api\/public\/tokens\/([\w-]+)\/push$/))&&m==='DELETE'){const b=await body(req),sub=normalizePushSubscription(b.subscription);await db.remove('patient_push',{token_id:match[1],endpoint_hash:await hash(sub.endpoint)});return json({enabled:false})}
if((match=p.match(/^\/api\/public\/tokens\/([\w-]+)$/))&&m==='GET'){const t=await db.findOne('tokens',{id:match[1]});if(!t)throw fail(404,'Token not found');const c=await publicClinic(db,t.clinic_id);return json(await tokenStatus(db,c,t))}
if((match=p.match(/^\/api\/clinic\/([\w-]+)(?:\/(.*))?$/))){const cid=match[1],action=match[2]||'';
if(action===''&&m==='GET'){const {clinic,sub}=await member(req,env,cid,undefined,false);return json({clinic:{id:clinic.id,name:clinic.name,doctor:clinic.doctor,timing:clinic.timing,duration:clinic.duration,status:clinic.status,role:clinic.role},subscription:sub})}
if(action==='appointments'&&m==='GET'){
 await member(req,env,cid);
 const schedule=await apSchedule(db,cid),dates=appointmentDates();
 const lists=await Promise.all(dates.map(date=>apRead(db,cid,date)));
 return json({schedule,dates,appointments:lists.flat().sort((a,b)=>a.date.localeCompare(b.date)||a.time.localeCompare(b.time)).map(apStaff)});
}
if(action==='appointments/schedule'&&m==='PATCH'){
 const {u}=await member(req,env,cid,['clinic']);const b=await body(req);
 const schedule=await db.clinicTransaction(cid,async tx=>{
  const {clinic}=await membership(tx,cid,u,['clinic']);const previous=await apSchedule(tx,cid,clinic);
  const schedule=apValidateSchedule({...previous,...b,autoPause:previous.autoPause});
  const {enabled,minutes,...hours}=schedule;
  await tx.update('platform_settings',{key:apConfigKey(cid)},{$set:{value:JSON.stringify(schedule),updated_at:now()}},{upsert:true});
  // Existing clinics only opt into automatic QR pauses through Clinic settings.
  await tx.update('clinics',{id:cid},{$set:{timing:hoursLabel(hours),...(clinicHours(clinic)?{schedule_hours:JSON.stringify(hours)}:{})}});
  await audit(tx,u,cid,'appointment.schedule');return schedule;
 });
 return json({schedule});
}
if((match=action.match(/^appointments\/(\d{4}-\d{2}-\d{2})\/([a-f0-9-]{36})\/(check-in|cancel)$/))&&m==='POST'){
 const {u}=await member(req,env,cid),[_,date,id,decision]=match;
 if(!appointmentDates().includes(date)||decision==='check-in'&&date!==appointmentDate())throw fail(409,'Check-in is available only on the appointment date');
 const result=await db.clinicTransaction(cid,async tx=>{
  await membership(tx,cid,u);
  const records=await apRead(tx,cid,date),record=records.find(r=>r.id===id);
  if(!record)throw fail(404,'Appointment not found');
  if(decision==='check-in'&&record.status==='Checked in')return {record,called:null};
  if(record.status!=='Confirmed')throw fail(409,'Appointment is no longer confirmed');
  if(decision==='cancel'){record.status='Cancelled';await tx.update('tokens',{id:record.tokenId,clinic_id:cid,day:date,status:'Reserved'},{$set:{status:'Cancelled',active:false,completed_at:now()}});await apWrite(tx,cid,date,records);await audit(tx,u,cid,'appointment.cancel',id);return {record,called:null}}
  const token=await tx.findOne('tokens',{id:record.tokenId,clinic_id:cid,day:date,status:'Reserved'});
  if(!token)throw fail(409,'Reserved token not found');
  const rows=await tx.find('tokens',{clinic_id:cid,day:date,status:{$in:['Waiting','Serving']}},{number:1}),waiting=orderWaiting(rows),current=rows.find(t=>t.status==='Serving'),time=now();
  const immediate=!current&&!waiting.length;
  await tx.update('tokens',{id:token.id,status:'Reserved'},{$set:{status:immediate?'Serving':'Waiting',active:true,queue_order:endPosition(waiting,token.number-1),...(immediate?{called_at:time}:{})}});
  const called=!current&&!immediate?await callWaiting(tx,waiting[0],time):null;
  record.status='Checked in';
  await apWrite(tx,cid,date,records);await audit(tx,u,cid,'appointment.check-in',id);
  return {record,called:immediate?{...token,status:'Serving',called_at:time}:called};
 });
 if(result.called)await backgroundPush(ctx,notifyTurn(env,result.called,cid,url.origin));
 return json({appointment:apStaff(result.record)});
}
if(action==='trial-extension'&&m==='POST'){
 const u=await clinicAuth(req,env),b=await body(req);
 await membership(db,cid,u,['clinic'],false);
 if(b.reason!==undefined&&(typeof b.reason!=='string'||b.reason.trim().length>300))throw fail(400,'Reason must be at most 300 characters');
 const result=await db.clinicTransaction(cid,async tx=>{
  const {clinic,sub}=await membership(tx,cid,u,['clinic'],false);
  const t=await tx.findOne('clinic_trials',{clinic_id:cid});
  if(clinic.status!=='Active'||sub.status!=='Expired'||!sub.canRequestExtension)throw fail(409,'Only an expired free trial can be extended');
  if(t.extension_status==='Pending')return extensionRequest(t);
  const change={extension_request_id:uuid(),extension_status:'Pending',extension_reason:(b.reason||'').trim(),extension_requested_at:now(),extension_decided_at:null,extension_days:null,updated_at:now()};
  await tx.update('clinic_trials',{clinic_id:cid},{$set:change});
  await audit(tx,u,cid,'trial.extension.request',change.extension_request_id);
  return extensionRequest(change);
 });
 return json({request:result});
}
if(action==='billing'&&m==='GET'){const {sub}=await member(req,env,cid,['clinic'],false);const cfg=await config(env);return json({subscription:sub,paymentConfigured:!!cfg,mode:cfg?.mode||null,orders:await (await db.find('orders',{clinic_id:cid},{created_at:-1},50)).map(({provider_order,plan_name,period,amount,status,mode,paid_at,expires_at})=>({provider_order,plan_name,period,amount,status,mode,paid_at,expires_at}))})}
if(action==='payments/order'&&m==='POST'){const {u,clinic}=await member(req,env,cid,['clinic'],false);if(clinic.status!=='Active')throw fail(403,'Clinic suspended');await limited(db,'order:'+u.id,8,60000);const b=await body(req);if(!termIds.includes(b.planId)|| (b.period!==undefined&&b.period!==terms[b.planId]+' months'))throw fail(400,'Invalid billing period');const cfg=await config(env);if(!cfg)throw fail(503,'Razorpay is not configured. Contact platform support.');await seedPlans(db);const plan=await db.findOne('plans',{id:typeof b.planId==='string'?b.planId:'',enabled:1});if(!plan)throw fail(400,'Invalid plan');const amount=plan.price*100;const local=uuid();const order=await rz(cfg,'POST','orders',{amount,currency:'INR',receipt:'cf_'+local.replaceAll('-','').slice(0,30)});if(order.amount!==amount||order.currency!=='INR'||!order.id)throw fail(502,'Invalid provider response');await db.insert('orders',{id:local,provider_order:order.id,clinic_id:cid,plan_id:plan.id,plan_name:plan.name,period:terms[plan.id]+' months',mode:cfg.mode,amount,created_at:now()});return json({key:cfg.keyId,orderId:order.id,amount,currency:'INR',mode:cfg.mode})}
if(action==='payments/verify'&&m==='POST'){await member(req,env,cid,['clinic'],false);const b=await body(req),cfg=await config(env);if(!cfg)throw fail(503,'Payments not configured');const order=await db.findOne('orders',{provider_order:typeof b.razorpay_order_id==='string'?b.razorpay_order_id:'',clinic_id:cid,mode:cfg.mode});if(!order||!await sigValid(cfg.keySecret,order.provider_order+'|'+b.razorpay_payment_id,b.razorpay_signature))throw fail(400,'Invalid payment verification');const payment=await rz(cfg,'GET','payments/'+encodeURIComponent(b.razorpay_payment_id));const paid=await settle(db,order,payment);return json({status:paid.status,mode:paid.mode,subscription:await subscription(db,cid)})}
if(action==='queue'&&m==='GET'){await member(req,env,cid);return json({tokens:await queue(db,cid),day:isoDay()})}
if(action==='queue'&&m==='POST'){const u=await queueActor(req,env,cid); const b=await body(req);const alias=b.alias?clean(b.alias,50):'Walk-in visitor';const key=b.requestId;
if(key!==undefined&&(typeof key!=='string'||!(/^[a-f0-9-]{32,36}$/i.test(key))))throw fail(400,'Invalid token request ID');
const visitor=key?'manual:'+await hash(u.id+'|'+key):uuid();const t=await makeToken(env,ctx,url.origin,cid,visitor,alias,!!key,u);
return json({id:t.id,number:t.number},201)}
if(['queue/next','queue/skip'].includes(action)&&m==='POST'){
 const u=await queueActor(req,env,cid),b=await body(req),expected=b.expectedServingId,skip=action==='queue/skip';
 if(expected!==null&&(typeof expected!=='string'||!(/^[\w-]{1,100}$/.test(expected)))||skip&&expected===null)throw fail(428,'Refresh the dashboard or update the app before changing the current token.');
 const serving=await db.clinicTransaction(cid,async tx=>{
  await membership(tx,cid,u);
  const day=isoDay(),time=now(),current=await tx.findOne('tokens',{clinic_id:cid,day,status:'Serving'});
  if((current?.id??null)!==expected||b.expectedCalledAt!==undefined&&(current?.called_at??null)!==b.expectedCalledAt)throw fail(409,'Queue changed on another device. Refresh and check the current token.');
  if(current)await tx.update('tokens',{id:current.id},{$set:skip?{status:'Missed',active:true,completed_at:null}:{status:'Completed',active:false,completed_at:time}});
  const [next]=await waitingRows(tx,cid,day);
  await audit(tx,u,cid,skip?'queue.skip':'queue.next',expected||'none');
  return callWaiting(tx,next,time);
 });
 const tokens=await queue(db,cid);if(serving)await backgroundPush(ctx,notifyTurn(env,serving,cid,url.origin));return json({tokens,calledToken:serving?{id:serving.id,number:serving.number,calledAt:serving.called_at}:null});
}
if((match=action.match(/^queue\/([\w-]+)\/rejoin$/))&&m==='POST'){
 const {u}=await member(req,env,cid),b=await body(req),placement=b.placement??'end',id=match[1];
 if(!['end','next'].includes(placement))throw fail(400,'Choose end or next');
 await db.clinicTransaction(cid,async tx=>{
  await membership(tx,cid,u);
  const day=isoDay(),token=await tx.findOne('tokens',{id,clinic_id:cid,day,status:'Missed'});
  if(!token||b.expectedCalledAt!==undefined&&(token.called_at??null)!==b.expectedCalledAt)throw fail(409,'Token is no longer missed. Refresh the live queue.');
  const waiting=await waitingRows(tx,cid,day);
  const queue_order=placement==='next'&&waiting.length?position(waiting[0])-1:endPosition(waiting,token.number-1);
  await tx.update('tokens',{id,clinic_id:cid,day,status:'Missed'},{$set:{status:'Waiting',active:true,queue_order,completed_at:null}});
  await audit(tx,u,cid,'token.rejoin.'+placement,String(token.number));
 });
 return json({tokens:await queue(db,cid)});
}
if((match=action.match(/^queue\/([\w-]+)\/cancel$/))&&m==='POST'){const {u}=await member(req,env,cid);await db.clinicTransaction(cid,async tx=>{await membership(tx,cid,u);const result=await tx.update('tokens',{id:match[1],clinic_id:cid,day:isoDay(),status:{$in:['Waiting','Missed']}},{$set:{status:'Cancelled',active:false,completed_at:now()}});if(!found(result))throw fail(409,'Token is no longer waiting or missed');await audit(tx,u,cid,'token.cancel')});return json({ok:true})}


if(action==='staff'&&m==='GET'){await member(req,env,cid,['clinic']);return json({staff:(await db.find('members',{clinic_id:cid},{created_at:1})).map(({email,role,created_at,user_id})=>({email,role,created_at,linked:user_id?1:0}))})}
if(action==='staff'&&m==='POST'){const {u}=await member(req,env,cid,['clinic']);const b=await body(req),mail=email(b.email);if(!isEmail(mail)||b.role!=='reception')throw fail(400,'Invalid email or role');const code=await db.clinicTransaction(cid,async tx=>{await membership(tx,cid,u,['clinic']);if(await tx.findOne('members',{clinic_id:cid,email:mail}))throw fail(409,'Member already exists');await tx.insert('members',{clinic_id:cid,email:mail,role:'reception',created_at:now()});const code=await inviteStatement(tx,cid,mail);await audit(tx,u,cid,'staff.add',b.role);return code});return json({ok:true,inviteCode:code},201)}
if(action==='staff/invite'&&m==='POST'){const {u}=await member(req,env,cid,['clinic']);const b=await body(req),mail=email(b.email);const code=await db.clinicTransaction(cid,async tx=>{await membership(tx,cid,u,['clinic']);if(!await tx.findOne('members',{clinic_id:cid,email:mail,user_id:null,role:'reception'}))throw fail(409,'No pending staff invitation');const code=await inviteStatement(tx,cid,mail);await audit(tx,u,cid,'staff.invite.rotate');return code});return json({inviteCode:code})}
if(action==='staff/remove'&&m==='POST'){const {u}=await member(req,env,cid,['clinic']);const b=await body(req),mail=email(b.email);await db.clinicTransaction(cid,async tx=>{await membership(tx,cid,u,['clinic']);if(!await tx.findOne('members',{clinic_id:cid,email:mail,role:'reception'}))throw fail(403,'Only receptionist memberships can be removed');await tx.remove('members',{clinic_id:cid,email:mail,role:'reception'});await tx.remove('staff_invites',{clinic_id:cid,email:mail});await audit(tx,u,cid,'staff.remove')});return json({ok:true})}
if(action==='settings'&&m==='GET'){
 const {clinic}=await member(req,env,cid,['clinic']);const {enabled,minutes,...hours}=await apSchedule(db,cid,clinic);
 return json({hours,configured:!!clinicHours(clinic),appointmentEnabled:enabled,slotMinutes:minutes});
}
if(action==='settings'&&m==='PATCH'){
 const {u}=await member(req,env,cid,['clinic']);const b=await body(req),duration=Number(b.duration);
 if(!Number.isInteger(duration)||duration<1||duration>120)throw fail(400,'Invalid consultation duration');
 const data={name:clean(b.name),doctor:clean(b.doctor),duration};
 await db.clinicTransaction(cid,async tx=>{
  const {clinic}=await membership(tx,cid,u,['clinic']);
  if(b.hours!==undefined){
   if(!b.hours||typeof b.hours!=='object')throw fail(400,'Invalid clinic hours');
   const hours=validateHours(b.hours),previous=await apSchedule(tx,cid,clinic);
   if(previous.enabled&&apMinutes(hours.end)-apMinutes(hours.start)<previous.minutes)throw fail(400,'Clinic hours must accommodate at least one appointment slot');
   data.schedule_hours=JSON.stringify(hours);data.timing=hoursLabel(hours);
   await tx.update('platform_settings',{key:apConfigKey(cid)},{$set:{value:JSON.stringify({...previous,...hours}),updated_at:now()}},{upsert:true});
  }else{data.timing=clinicHours(clinic)?hoursLabel(clinicHours(clinic)):clean(b.timing,120);}
  await tx.update('clinics',{id:cid},{$set:data});await audit(tx,u,cid,'settings.update');
 });return json({ok:true})
}


throw fail(404,'Not found')}
if(p==='/api/super/overview'&&m==='GET'){await superAuth(req,env);await seedPlans(db);const clinics=await db.find('clinics',{}, {created_at:-1});const ownerEmails=new Map();for(const member of await db.find('members',{role:'clinic'},{created_at:1,email:1})){if(!ownerEmails.has(member.clinic_id))ownerEmails.set(member.clinic_id,member.email)}const data=await Promise.all(clinics.map(async ({id,name,doctor,status,created_at})=>({id,name,doctor,ownerEmail:ownerEmails.get(id)??null,status,created_at,subscription:await subscription(db,id),trial:await trialInfo(db,id)})));const lookup=new Map(clinics.map(c=>[c.id,c.name]));const tx=(await db.find('orders',{}, {created_at:-1},200)).map(({provider_order,plan_name,period,mode,amount,status,created_at,paid_at,expires_at,clinic_id})=>({provider_order,plan_name,period,mode,amount,status,created_at,paid_at,expires_at,clinic:lookup.get(clinic_id)||'Unknown clinic'}));const revenue=await db.sum('orders',{mode:'live',status:'Paid'},'amount');return json({clinics:data,orders:tx,revenue,trialPolicy:await trialPolicy(db),plans:await db.find('plans',{id:{$in:termIds}})})}
if(p==='/api/super/trial-policy'&&m==='PATCH'){const u=await superAuth(req,env),b=await body(req);const policy={days:validateTrialDays(b.days)};await db.update('platform_settings',{key:'trial_policy'},{$set:{value:JSON.stringify(policy),updated_at:now()}},{upsert:true});await audit(db,u,null,'trial.policy',JSON.stringify(policy));return json(policy)}

if((match=p.match(/^\/api\/super\/clinics\/([\w-]+)\/trial-extension$/))&&m==='PATCH'){
 const u=await superAuth(req,env),b=await body(req),cid=match[1];
 if(typeof b.requestId!=='string'||!['approve','reject'].includes(b.decision))throw fail(400,'Invalid trial request decision');
 const approve=b.decision==='approve',days=approve?validateTrialDays(b.days):null;
 const result=await db.clinicTransaction(cid,async tx=>{
  const t=await tx.findOne('clinic_trials',{clinic_id:cid});
  if(!t||t.extension_request_id!==b.requestId||t.extension_status!=='Pending')throw fail(409,'This request was already decided or replaced');
  const time=now(),change={extension_status:approve?'Approved':'Rejected',extension_decided_at:time,extension_days:days,updated_at:time};
  if(approve){
   const clinic=await tx.findOne('clinics',{id:cid}),sub=await subscription(tx,cid);
   if(clinic?.status!=='Active'||sub.status!=='Expired'||!sub.canRequestExtension)throw fail(409,'Clinic is no longer eligible for a trial extension');
   change.expires_at=time+days*DAY;
  }
  await tx.update('clinic_trials',{clinic_id:cid},{$set:change});
  await audit(tx,u,cid,'trial.extension.'+b.decision,b.requestId+(approve?':'+days:''));
  return extensionRequest({...t,...change});
 });
 return json({request:result});
}
if((match=p.match(/^\/api\/super\/clinics\/([\w-]+)$/))&&m==='PATCH'){const u=await superAuth(req,env),b=await body(req),cid=match[1];if(!['Active','Suspended'].includes(b.status))throw fail(400,'Invalid status');await db.clinicTransaction(cid,async tx=>{await tx.update('clinics',{id:cid},{$set:{status:b.status}});await audit(tx,u,cid,'clinic.status',b.status)});return json({ok:true})}
if((match=p.match(/^\/api\/super\/plans\/([\w-]+)$/))&&m==='PATCH'){const u=await superAuth(req,env),b=await body(req);if(!termIds.includes(match[1]))throw fail(404,'Plan not found');const price=Number(b.price);if(!Number.isInteger(price)||price<1||price>1000000)throw fail(400,'Invalid price');const result=await db.update('plans',{id:match[1]},{$set:{price}});if(!found(result))throw fail(404,'Plan not found');await audit(db,u,null,'plan.price',match[1]);return json({ok:true})}

if(p==='/api/super/settings'&&m==='GET'){await superAuth(req,env);const {configured,mode,missing,invalid}=paymentConfigStatus(env);return json({configured,mode,missing,invalid,source:'environment',webhookUrl:url.origin+'/api/payments/webhook'})}
if(p==='/api/super/settings'&&m==='POST'){const u=await superAuth(req,env);await limited(db,'setup:'+u.id,8,60000);const b=await body(req);if(!b||typeof b!=='object'||Object.keys(b).length)throw fail(400,'Payment credentials must be configured in server environment variables');const cfg=await config(env);if(!cfg)throw fail(503,'Configure all Razorpay environment variables first');await rz(cfg,'GET','orders?count=1');await audit(db,u,null,'razorpay.validate',cfg.mode);return json({configured:true,mode:cfg.mode,source:'environment'})}

throw fail(404,'Not found')}
async function live(req,env,role,id,token,batch){
 const db=env.DB;
 if(role==='staff'){
  const {clinic,sub}=await member(req,env,id,undefined,false);
  const {name,doctor,timing,duration,status,role:access}=clinic;
  const tokens=status==='Active'&&sub.status==='Active'?await (batch.rows??=queue(db,id)):[];
  return {expiry:sub.expiresAt,data:{clinic:{id,name,doctor,timing,duration,status,role:access},subscription:sub,tokens}};
 }
 const c=await (batch.clinic??=publicClinic(db,id,batch));
 const sub=await batch.sub;
 const rows=await (batch.rows??=queue(db,id));
 const info=await publicStatus(db,c,rows);
 const current=token&&rows.find(row=>row.id===token);
 const t=current?{...current,day:isoDay()}:token?await db.findOne('tokens',{clinic_id:id,id:token}):null;
 return {expiry:sub.expiresAt,data:{info,token:t?await tokenStatus(db,c,t,rows):null}};
}
export default {live,async fetch(req,env,ctx){try{const url=new URL(req.url),p=url.pathname;if(p.startsWith('/api/'))return await route(req,env,ctx);if(req.method!=='GET'&&req.method!=='HEAD')throw fail(405,'Method not allowed');if((p==='/dashboard'||p==='/dashboard/'||p==='/')&&env.DB&&(await identity(req,env))?.super)return Response.redirect(url.origin+'/super-admin',302);if(p==='/super-admin'||p==='/super-admin/'){const u=await identity(req,env);if(!u)return Response.redirect(url.origin+'/login?next=%2Fsuper-admin',302);if(!u.super)return new Response('<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Access denied</title><main style="font:16px system-ui;padding:32px;max-width:440px;margin:auto"><h1>Access denied</h1><p>This area is only available to the TokenCare owner. Sign in with your Super Admin account to continue.</p><p><a href="/login?next=%2Fsuper-admin" style="display:inline-block;padding:12px 18px;background:#087f75;color:white;text-decoration:none;border-radius:8px;font-weight:600">Sign in as owner</a></p><p><a href="/dashboard">Go to clinic dashboard</a></p></main>',{status:403,headers:{...headers,'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'}})}if(p==='/manifest.webmanifest'){const cid=url.searchParams.get('clinic');const start=cid&&/^[\w-]{1,80}$/.test(cid)?'/book/'+cid:'/';return new Response(JSON.stringify({name:'TokenCare Patient Tokens',short_name:'TokenCare',start_url:start,scope:'/',display:'standalone',background_color:'#f4f7fb',theme_color:'#164b79',icons:[{src:'/icon-192.png',sizes:'192x192',type:'image/png'},{src:'/icon-512.png',sizes:'512x512',type:'image/png'}]}),{headers:{...headers,'Content-Type':'application/manifest+json','Cache-Control':'no-store'}})}
if(/^\/icon-(192|512)\.png$/.test(p)){const bytes=ASSETS[p.slice(1)];return new Response(Uint8Array.from(atob(bytes),c=>c.charCodeAt(0)),{headers:{...headers,'Content-Type':'image/png','Cache-Control':'public,max-age=86400'}})}
const normalized=p.replace(/\/+$/,'')||'/';let file=normalized==='/'?'index.html':/^\/book(?:\/[\w-]+)?$/.test(normalized)?'book/index.html':['/dashboard','/login','/register','/setup-account','/super-admin'].includes(normalized)?normalized.slice(1)+'/index.html':p.slice(1);
const asset=ASSETS[file];if(asset===undefined)throw fail(404,'Not found');const type=ASSET_TYPES[file],html=type==='text/html',outHeaders={...headers,'Content-Type':type+(type.startsWith('text/')?'; charset=utf-8':''),'Cache-Control':html?'no-store':file==='sw.js'?'no-cache':file.startsWith('_next/static/')?'public, max-age=31536000, immutable':'public, max-age=300'};
if(html&&HTML_HASHES[file]?.length)outHeaders['Content-Security-Policy']=headers['Content-Security-Policy'].replace("script-src 'self' https://checkout.razorpay.com","script-src 'self' https://checkout.razorpay.com "+HTML_HASHES[file].join(' '));
return new Response(req.method==='HEAD'?null:ASSET_BINARY[file]?Uint8Array.from(atob(asset),c=>c.charCodeAt(0)):asset,{headers:outHeaders})}catch(e){if(!e.status)console.error('TokenCare error',e.name);return json({error:e.status?e.message:'Something went wrong. Please try again.'},e.status||500)}}};
