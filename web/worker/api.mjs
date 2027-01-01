// API composition root. Domain modules have no framework or deployment dependency.
import {DAY,enc,dec,fail,found,uuid,now,isoDay,email,clean,isEmail,body,readBytes,parseObject,sameOrigin,limited,hash,headers,json} from './core/security.mjs';
import {legacyIdentity as readLegacyIdentity,nativeIdentity,sessionToken,sessionCookie,passwordValue,passwordHash,constantEqual,randomHex,sessionResponse,accountLimit} from './core/auth.mjs';
import {appointmentDate,appointmentDates,apConfigKey,apMinutes,clinicHours,validateHours,hoursLabel,clinicAvailability,apSchedule,apRead,apWrite,apValidateSchedule,apSlots,apPublic,apStaff} from './domain/scheduling.mjs';
import {encrypt,vapidKeys,reconcileVapidEnvironment,normalizePushSubscription,notifyTurn,backgroundPush} from './domain/notifications.mjs';
import {paymentConfigStatus,config,rz,sigValid,settle,isPaymentId,isOrderId} from './domain/payments.mjs';
import {position,orderWaiting,waitingRows,endPosition,queue,publicStatus,tokenStatus,callWaiting} from './domain/queue.mjs';
// Legacy proxy identity is enabled only by the isolated test bundle. Source imports fail closed.
const legacyIdentity=(req,env)=>readLegacyIdentity(req,env,typeof TRUST_SITES_IDENTITY!=='undefined'&&TRUST_SITES_IDENTITY===true);
async function identity(req,env){return await nativeIdentity(req,env)||legacyIdentity(req,env)}
async function auth(req,env){const u=await identity(req,env);if(!u)throw fail(401,'Sign in required');return u}
async function clinicAuth(req,env){
 const u=await auth(req,env);
 if(u.super)throw fail(403,'A clinic account is required.');
 return u;
}
async function superAuth(req,env){const u=await auth(req,env);if(!u.super)throw fail(403,'Access denied');return u}
const paidFilter=(cid,time)=>({clinic_id:cid,mode:'live',status:'Paid',payment_id:{$type:'string'},expires_at:{$gt:time}});
const validTrial=(cid,time)=>({clinic_id:cid,revoked_at:null,expires_at:{$gt:time}});
async function entitled(db,cid,time=Date.now()){
 const c=await db.findOne('clinics',{id:cid,status:'Active'});
 return !!c&&(!!await db.findOne('orders',paidFilter(cid,time))||!!await db.findOne('clinic_trials',validTrial(cid,time)));
}
async function inviteFor(db,mail,code){if(typeof code!=='string'||!(/^[a-f0-9]{32}$/i.test(code.trim())))return null;const i=await db.findOne('staff_invites',{email:mail,code_hash:await hash(code.trim().toLowerCase()),expires_at:{$gt:now()}});if(!i||!await db.findOne('members',{clinic_id:i.clinic_id,email:mail,user_id:null}))return null;return i}
async function joinInvite(db,u,invite){return db.clinicTransaction(invite.clinic_id,async tx=>{const current=await tx.findOne('staff_invites',{clinic_id:invite.clinic_id,email:u.email,code_hash:invite.code_hash,expires_at:{$gt:now()}});if(!current)throw fail(409,'Invitation has expired or already been used');const updated=await tx.update('members',{clinic_id:invite.clinic_id,email:u.email,user_id:null},{$set:{user_id:u.id}});if(!found(updated))throw fail(409,'Invitation has expired or already been used');await tx.remove('staff_invites',{clinic_id:invite.clinic_id,email:u.email,code_hash:invite.code_hash});await audit(tx,u,invite.clinic_id,'staff.invite.accept');return invite.clinic_id})}
async function inviteStatement(db,cid,mail){const code=randomHex(16),time=now();await db.update('staff_invites',{clinic_id:cid,email:mail},{$set:{code_hash:await hash(code),expires_at:time+7*DAY,created_at:time}},{upsert:true});return code}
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
async function seedPlans(db){for(const [id,price] of [['term-3',499],['term-6',999],['term-12',1999]]){
 const name=terms[id]+' months',description='Queue management, QR booking and patient tracking';
 try{await db.update('plans',{id},{$setOnInsert:{name,price,description,enabled:1,created_at:now()}},{upsert:true})}catch(e){if(e.code!==11000)throw e}}}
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
async function publicAppointments(db,cid){
 const batch={};await publicClinic(db,cid,batch);const schedule=await apSchedule(db,cid),sub=await batch.sub;
 const days=await Promise.all(appointmentDates().slice(1).map(async date=>({date,slots:apSlots(schedule,date,await apRead(db,cid,date),sub)})));
 return {enabled:schedule.enabled,days};
}
async function route(req,env,ctx){const db=env.DB,url=new URL(req.url),p=url.pathname,m=req.method;let match;
if(p==='/api/health'&&m==='GET'){await db.ping();if(env.WEB_PUSH_VAPID_ENCRYPTED)await reconcileVapidEnvironment(env);return json({ok:true,storage:'shared database',notifications:env.WEB_PUSH_VAPID_ENCRYPTED?'configured':'not configured'})}
if(p==='/api/payments/webhook'&&m==='POST'){const cfg=await config(env);if(!cfg)throw fail(503,'Payments not configured');const raw=await readBytes(req,100000);if(!await sigValid(cfg.webhookSecret,raw,req.headers.get('x-razorpay-signature')))throw fail(401,'Invalid signature');const event=parseObject(raw);const pe=event.payload?.payment?.entity;if(event.event==='payment.captured'&&isOrderId(pe?.order_id)&&isPaymentId(pe?.id)){const order=await db.findOne('orders',{provider_order:pe.order_id,mode:cfg.mode});if(order&&order.status==='Created'){const payment=await rz(cfg,'GET','payments/'+encodeURIComponent(pe.id));await settle(db,order,payment)}}else if(event.event==='refund.processed'){const refund=event.payload?.refund?.entity;if(isPaymentId(refund?.payment_id)){const order=await db.findOne('orders',{payment_id:refund.payment_id,mode:cfg.mode});if(order){const payment=await rz(cfg,'GET','payments/'+encodeURIComponent(refund.payment_id));if(payment.amount_refunded>=order.amount)await db.clinicTransaction(order.clinic_id,tx=>tx.update('orders',{id:order.id},{$set:{status:'Refunded'}}))}}}return json({ok:true})}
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
if(action==='payments/order'&&m==='POST'){const {u,clinic}=await member(req,env,cid,['clinic'],false);if(clinic.status!=='Active')throw fail(403,'Clinic suspended');await limited(db,'order:'+u.id,8,60000);const b=await body(req);if(!termIds.includes(b.planId)|| (b.period!==undefined&&b.period!==terms[b.planId]+' months'))throw fail(400,'Invalid billing period');const cfg=await config(env);if(!cfg)throw fail(503,'Razorpay is not configured. Contact platform support.');await seedPlans(db);const plan=await db.findOne('plans',{id:typeof b.planId==='string'?b.planId:'',enabled:1});if(!plan)throw fail(400,'Invalid plan');const amount=plan.price*100;const local=uuid();const order=await rz(cfg,'POST','orders',{amount,currency:'INR',receipt:'cf_'+local.replaceAll('-','').slice(0,30)});if(order.amount!==amount||order.currency!=='INR'||!isOrderId(order.id))throw fail(502,'Invalid provider response');await db.insert('orders',{id:local,provider_order:order.id,clinic_id:cid,plan_id:plan.id,plan_name:plan.name,period:terms[plan.id]+' months',mode:cfg.mode,amount,created_at:now()});return json({key:cfg.keyId,orderId:order.id,amount,currency:'INR',mode:cfg.mode})}
if(action==='payments/verify'&&m==='POST'){await member(req,env,cid,['clinic'],false);const b=await body(req),cfg=await config(env);if(!cfg)throw fail(503,'Payments not configured');if(!isOrderId(b.razorpay_order_id)||!isPaymentId(b.razorpay_payment_id))throw fail(400,'Invalid payment verification');const order=await db.findOne('orders',{provider_order:b.razorpay_order_id,clinic_id:cid,mode:cfg.mode});if(!order||!await sigValid(cfg.keySecret,order.provider_order+'|'+b.razorpay_payment_id,b.razorpay_signature))throw fail(400,'Invalid payment verification');const payment=await rz(cfg,'GET','payments/'+encodeURIComponent(b.razorpay_payment_id));const paid=await settle(db,order,payment);return json({status:paid.status,mode:paid.mode,subscription:await subscription(db,cid)})}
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
export default {live,async fetch(req,env,ctx){try{const url=new URL(req.url),p=url.pathname;if(p.startsWith('/api/'))return await route(req,env,ctx);if(req.method!=='GET'&&req.method!=='HEAD')throw fail(405,'Method not allowed');if((p==='/dashboard'||p==='/dashboard/'||p==='/')&&env.DB&&(await identity(req,env))?.super)return Response.redirect(url.origin+'/super-admin',302);if(/^\/super-admin(?:\/index\.html|\/)?$/.test(p)){const u=await identity(req,env);if(!u)return Response.redirect(url.origin+'/login?next=%2Fsuper-admin',302);if(!u.super)return new Response('<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Access denied</title><main style="font:16px system-ui;padding:32px;max-width:440px;margin:auto"><h1>Access denied</h1><p>This area is only available to the TokenCare owner. Sign in with your Super Admin account to continue.</p><p><a href="/login?next=%2Fsuper-admin" style="display:inline-block;padding:12px 18px;background:#087f75;color:white;text-decoration:none;border-radius:8px;font-weight:600">Sign in as owner</a></p><p><a href="/dashboard">Go to clinic dashboard</a></p></main>',{status:403,headers:{...headers,'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'}})}if(p==='/manifest.webmanifest'){const cid=url.searchParams.get('clinic');const start=cid&&/^[\w-]{1,80}$/.test(cid)?'/book/'+cid:'/';return new Response(JSON.stringify({name:'TokenCare Patient Tokens',short_name:'TokenCare',start_url:start,scope:'/',display:'standalone',background_color:'#f4f7fb',theme_color:'#164b79',icons:[{src:'/icon-192.png',sizes:'192x192',type:'image/png'},{src:'/icon-512.png',sizes:'512x512',type:'image/png'}]}),{headers:{...headers,'Content-Type':'application/manifest+json','Cache-Control':'no-store'}})}
if(/^\/icon-(192|512)\.png$/.test(p)){const bytes=ASSETS[p.slice(1)];return new Response(Uint8Array.from(atob(bytes),c=>c.charCodeAt(0)),{headers:{...headers,'Content-Type':'image/png','Cache-Control':'public,max-age=86400'}})}
const normalized=p.replace(/\/+$/,'')||'/';let file=normalized==='/'?'index.html':/^\/book(?:\/[\w-]+)?$/.test(normalized)?'book/index.html':['/dashboard','/login','/register','/setup-account','/super-admin'].includes(normalized)?normalized.slice(1)+'/index.html':p.slice(1);
const asset=Object.hasOwn(ASSETS,file)?ASSETS[file]:undefined;if(asset===undefined)throw fail(404,'Not found');const type=ASSET_TYPES[file],html=type==='text/html',outHeaders={...headers,'Content-Type':type+(type.startsWith('text/')?'; charset=utf-8':''),'Cache-Control':html?'no-store':file==='sw.js'?'no-cache':file.startsWith('_next/static/')?'public, max-age=31536000, immutable':'public, max-age=300'};
if(html&&HTML_HASHES[file]?.length)outHeaders['Content-Security-Policy']=headers['Content-Security-Policy'].replace("script-src 'self' https://checkout.razorpay.com","script-src 'self' https://checkout.razorpay.com "+HTML_HASHES[file].join(' '));
return new Response(req.method==='HEAD'?null:ASSET_BINARY[file]?Uint8Array.from(atob(asset),c=>c.charCodeAt(0)):asset,{headers:outHeaders})}catch(e){if(!e.status)console.error('TokenCare error',e.name);return json({error:e.status?e.message:'Something went wrong. Please try again.'},e.status||500)}}};
