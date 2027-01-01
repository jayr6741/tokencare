import test from 'node:test';
import assert from 'node:assert/strict';
import {testRepository} from './test-repository.mjs';
import {definitions} from '../server/models.mjs';
import {readFileSync} from 'node:fs';
import {createHmac,randomUUID,createHash} from 'node:crypto';
import worker from '../dist-test/server/index.js';
import {createEncryptedVapid} from '../scripts/vapid-env.mjs';
const repo=await testRepository(),DB=repo.DB;
test.after(async()=>repo.close());
const env={DB,OWNER_EMAIL:'owner@example.com',CONFIG_ENCRYPTION_KEY:'42'.repeat(32)};
env.WEB_PUSH_VAPID_ENCRYPTED=await createEncryptedVapid(env.CONFIG_ENCRYPTION_KEY);
const clinicOwner={id:'clinic-owner',email:'clinic-owner@example.com'};
const owner={id:'owner',email:'owner@example.com'},doctor={id:'doctor',email:'doctor@example.com'},outsider={id:'outsider',email:'out@example.com'};
const origin='https://clinic.example';
async function call(path,{method='GET',user=null,body,extra={}}={}){const headers={...extra};if(user){headers['oai-authenticated-user-id']=user.id;headers['oai-authenticated-user-email']=user.email}if(body!==undefined){headers['content-type']='application/json';headers.origin=origin}const r=await worker.fetch(new Request(origin+path,{method,headers,body:body===undefined?undefined:JSON.stringify(body)}),env);return {status:r.status,json:await r.json()}}
const H=(secret,s)=>createHmac('sha256',secret).update(s).digest('hex');
let cid,other,patient,orderCounter=0,provider=new Map(),mode='live';
const orig=globalThis.fetch;
test('MongoDB model indexes enforce serving and active visitor uniqueness',()=>{
 const indexes=definitions.tokens.indexes;
 assert.ok(indexes.some(([keys,opts])=>keys.status===1&&opts.unique&&opts.partialFilterExpression?.status==='Serving'));
 assert.ok(indexes.some(([keys,opts])=>keys.visitor_key===1&&opts.unique&&opts.partialFilterExpression?.active===true));
 assert.deepEqual(definitions.members.fields.role.enum,['clinic','reception']);
});
test('platform credentials are env-only, cleanup preserves the existing VAPID identity',async()=>{
 const key=env.WEB_PUSH_VAPID_ENCRYPTED;
 await DB.insert('platform_settings',{key:'web_push_vapid',value:key,updated_at:Date.now()});
 env.WEB_PUSH_VAPID_ENCRYPTED='invalid';
 assert.equal((await call('/api/health')).status,503);
 assert.equal((await DB.findOne('platform_settings',{key:'web_push_vapid'})).value,key);
 env.WEB_PUSH_VAPID_ENCRYPTED=key;
 assert.equal((await call('/api/health')).json.notifications,'configured');
 assert.equal(await DB.findOne('platform_settings',{key:'web_push_vapid'}),null);
 const status=await call('/api/super/settings',{user:owner});assert.equal(status.json.configured,false);assert.equal(status.json.source,'environment');assert.equal(status.json.missing.length,3);
 assert.equal((await call('/api/super/settings',{method:'POST',user:owner,body:{keyId:'rzp_test_untrusted',keySecret:'some-secret',webhookSecret:'webhook-secret-long'}})).status,400);
 assert.equal(await DB.findOne('platform_settings',{key:'razorpay'}),null);
});
test('complete clinic lifecycle, access isolation, real payment validation contract and QR tracking',async()=>{
globalThis.fetch=async(url,opt)=>{
 const u=new URL(url);assert.equal(u.hostname,'api.razorpay.com');
 if(u.pathname==='/v1/orders'&&opt.method==='GET')return Response.json({items:[]});
 if(u.pathname==='/v1/orders'&&opt.method==='POST'){const body=JSON.parse(opt.body),id='order_'+(++orderCounter);provider.set(id,{id,amount:body.amount,currency:body.currency});return Response.json({id,amount:body.amount,currency:body.currency})}
 if(u.pathname.startsWith('/v1/payments/')){const id=u.pathname.split('/').pop(),n=id.split('_')[1],o=provider.get('order_'+n);return Response.json({id,status:'captured',amount:o.amount,currency:'INR',order_id:o.id,amount_refunded:0})}
 throw Error('Unexpected external request');
};
try{
 assert.equal((await call('/api/health')).status,200);
 assert.equal((await call('/api/super/overview')).status,401);
 assert.equal((await call('/api/super/overview',{user:outsider})).status,403);
 const created=await call('/api/clinics',{method:'POST',user:clinicOwner,body:{name:'Test Clinic',doctor:'Dr Test'}});assert.equal(created.status,201);cid=created.json.id;
 const c2=await call('/api/clinics',{method:'POST',user:outsider,body:{name:'Other Clinic',doctor:'Dr Other'}});other=c2.json.id;
 await DB.update('clinic_trials',{clinic_id:cid},{$set:{expires_at:Date.now()-1}});
 assert.equal((await call('/api/clinic/'+cid+'/queue',{user:clinicOwner})).status,402);
 assert.equal((await call('/api/clinic/'+cid+'/queue',{user:outsider})).status,403);
 assert.equal((await call('/api/public/clinics/'+cid)).status,423);
 assert.equal((await call('/api/clinic/'+cid+'/billing',{user:clinicOwner})).status,200);
 assert.equal((await call('/api/super/settings',{method:'POST',user:outsider,body:{}})).status,403);
 for(const testMode of ['test','live']){
  Object.assign(env,{RAZORPAY_KEY_ID:'rzp_'+testMode+'_ABCD1234',RAZORPAY_KEY_SECRET:'secret_key_123',RAZORPAY_WEBHOOK_SECRET:'webhook-secret-long'});
  const cfg=await call('/api/super/settings',{method:'POST',user:owner,body:{}});assert.equal(cfg.status,200);
  assert.equal(cfg.json.source,'environment');assert.equal(cfg.json.mode,testMode);
  assert.equal(await DB.findOne('platform_settings',{key:'razorpay'}),null);
  const status=await call('/api/super/settings',{user:owner});assert.equal(status.json.configured,true);assert.doesNotMatch(JSON.stringify(status.json),/secret_key_123|webhook-secret-long|ABCD1234/);
  assert.equal((await call('/api/super/settings',{method:'POST',user:owner,body:{keySecret:'attempted-overwrite'}})).status,400);
  const o=await call('/api/clinic/'+cid+'/payments/order',{method:'POST',user:clinicOwner,body:{planId:'term-3',amount:1}});assert.equal(o.status,200);assert.equal(o.json.amount,49900);const pay='pay_'+o.json.orderId.split('_')[1];
  const invalid=await call('/api/clinic/'+cid+'/payments/verify',{method:'POST',user:clinicOwner,body:{razorpay_order_id:o.json.orderId,razorpay_payment_id:pay,razorpay_signature:'0'.repeat(64)}});assert.equal(invalid.status,400);
  const validBody={razorpay_order_id:o.json.orderId,razorpay_payment_id:pay,razorpay_signature:H('secret_key_123',o.json.orderId+'|'+pay)};
  assert.equal((await call('/api/clinic/'+other+'/payments/verify',{method:'POST',user:outsider,body:validBody})).status,400);
  const v=await call('/api/clinic/'+cid+'/payments/verify',{method:'POST',user:clinicOwner,body:validBody});assert.equal(v.status,200);assert.equal(v.json.subscription.status,testMode==='live'?'Active':'Expired');
  const repeat=await call('/api/clinic/'+cid+'/payments/verify',{method:'POST',user:clinicOwner,body:validBody});assert.equal(repeat.status,200);assert.equal(repeat.json.subscription.expiresAt,v.json.subscription.expiresAt);
 }
 assert.equal((await call('/api/public/clinics/'+cid)).status,200);
 for(const [planId,amount] of [['term-6',99900],['term-12',199900]]){
  const result=await call('/api/clinic/'+cid+'/payments/order',{method:'POST',user:clinicOwner,body:{planId,amount:1}});
  assert.equal(result.json.amount,amount);
 }
 assert.equal((await call('/api/clinic/'+cid+'/payments/order',{method:'POST',user:clinicOwner,body:{planId:'term-3',period:'12 months'}})).status,400);
 let visitor=randomUUID();let first=await call('/api/public/clinics/'+cid+'/tokens',{method:'POST',body:{visitor}});assert.equal(first.status,201);patient=first.json;assert.equal(patient.number,1);
 let duplicate=await call('/api/public/clinics/'+cid+'/tokens',{method:'POST',body:{visitor}});assert.equal(duplicate.json.id,patient.id);
 let second=await call('/api/public/clinics/'+cid+'/tokens',{method:'POST',body:{visitor:randomUUID()}});assert.equal(second.json.number,2);assert.equal(second.json.ahead,1);assert.equal('estimatedMinutes' in second.json,false);
 assert.equal((await call('/api/clinic/'+cid+'/staff',{method:'POST',user:clinicOwner,body:{email:doctor.email,role:'reception'}})).status,201);
 assert.equal((await call('/api/clinic/'+cid+'/staff',{user:doctor})).status,403);
 assert.equal((await call('/api/clinic/'+cid+'/queue/next',{method:'POST',user:doctor,body:{expectedServingId:null}})).status,409);
 let tracked=await call('/api/public/tokens/'+patient.id);assert.equal(tracked.json.status,'Serving');assert.equal(tracked.json.nowServing,1);
 let tracked2=await call('/api/public/tokens/'+second.json.id);assert.equal(tracked2.json.ahead,1);
 assert.equal((await call('/api/clinic/'+cid+'/queue/next',{method:'POST',user:clinicOwner,body:{expectedServingId:patient.id}})).status,200);
 tracked=await call('/api/public/tokens/'+patient.id);assert.equal(tracked.json.status,'Completed');assert.equal(tracked.json.nowServing,2);
 assert.equal((await call('/api/super/clinics/'+cid,{method:'PATCH',user:owner,body:{status:'Suspended'}})).status,200);
 assert.equal((await call('/api/public/clinics/'+cid)).status,423);
 assert.equal((await call('/api/super/clinics/'+cid,{method:'PATCH',user:owner,body:{status:'Active'}})).status,200);
 await DB.update('orders',{clinic_id:cid,mode:'live'},{$set:{expires_at:Date.now()-1000}},{many:true});
 assert.equal((await call('/api/clinic/'+cid+'/queue',{user:clinicOwner})).status,402);
 assert.equal((await call('/api/public/tokens/'+patient.id)).status,423);
 assert.equal((await call('/api/clinic/'+cid,{user:clinicOwner})).json.subscription.status,'Expired');
 const cross=await worker.fetch(new Request(origin+'/api/clinics',{method:'POST',headers:{'content-type':'application/json','origin':'https://evil.example','oai-authenticated-user-id':owner.id,'oai-authenticated-user-email':owner.email},body:'{}'}),env);assert.equal(cross.status,403);
 const html=await worker.fetch(new Request(origin+'/book/'+cid),env);assert.equal(html.status,200);assert.ok((await html.text()).includes('TokenCare'));
}finally{globalThis.fetch=orig}
});

test('manual Super Admin URL is protected without exposing an admin switch in the normal dashboard',async()=>{
 const page=(path,user)=>worker.fetch(new Request(origin+path,{headers:user?{'oai-authenticated-user-id':user.id,'oai-authenticated-user-email':user.email}:{}}),env);
 for(const path of ['/super-admin','/super-admin/']){
  const anon=await page(path);assert.equal(anon.status,302);assert.equal(anon.headers.get('location'),origin+'/login?next=%2Fsuper-admin');
  assert.equal((await page(path,outsider)).status,403);
  assert.equal((await page(path,owner)).status,200);
 }
 assert.equal((await page('/dashboard',owner)).status,302);
 assert.equal((await page('/dashboard',outsider)).status,200);
 const src=readFileSync('components/Workspace.tsx','utf8');
 assert.doesNotMatch(src,/switchMode/);
 assert.match(src,/if\(superRoute\)/);
});

test('free trial access, admin adjustment, expiration, suspension, auto policy and genuine revenue isolation',async()=>{

 const clinicPath=id=>'/api/clinic/'+id;
 const policy='/api/super/trial-policy';
 const revenueBefore=(await call('/api/super/overview',{user:owner})).json.revenue;
 const newClinic=await call('/api/clinics',{method:'POST',user:outsider,body:{name:'Trial clinic',doctor:'Dr Trial'}});
 assert.equal(newClinic.status,201);const trialId=newClinic.json.id;
 assert.equal((await call(clinicPath(trialId)+'/queue',{user:outsider})).status,200);

 const granted=await call(clinicPath(trialId),{user:outsider});
 assert.equal(granted.status,200);assert.equal(granted.json.subscription.source,'trial');assert.equal(granted.json.subscription.status,'Active');assert.equal(granted.json.subscription.daysRemaining,7);
 assert.equal((await call(clinicPath(trialId)+'/queue',{user:outsider})).status,200);
 assert.equal((await call('/api/public/clinics/'+trialId)).status,200);
 const token=await call('/api/public/clinics/'+trialId+'/tokens',{method:'POST',body:{visitor:randomUUID()}});assert.equal(token.status,201);
 assert.equal((await call(clinicPath(trialId)+'/queue/next',{method:'POST',user:outsider,body:{expectedServingId:null}})).status,409);
 assert.equal((await call('/api/public/tokens/'+token.json.id)).json.status,'Serving');

 assert.equal((await call('/api/super/clinics/'+trialId,{method:'PATCH',user:owner,body:{status:'Suspended'}})).status,200);
 assert.equal((await call(clinicPath(trialId)+'/queue',{user:outsider})).status,402);
 assert.equal((await call('/api/public/tokens/'+token.json.id)).status,423);
 assert.equal((await call('/api/super/clinics/'+trialId,{method:'PATCH',user:owner,body:{status:'Active'}})).status,200);

 await DB.update('clinic_trials',{clinic_id:trialId},{$set:{expires_at:Date.now()-1}});
 assert.equal((await call(clinicPath(trialId),{user:outsider})).json.subscription.status,'Expired');
 assert.equal((await call('/api/public/clinics/'+trialId+'/tokens',{method:'POST',body:{visitor:randomUUID()}})).status,423);
 // Restoring a previously paid clinic's entitlement is a test fixture only.
 await DB.update('orders',{clinic_id:cid,mode:'live',status:'Paid'},{$set:{expires_at:Date.now()+86400000}},{many:true});

 assert.equal((await call(policy,{method:'PATCH',user:outsider,body:{days:14}})).status,403);
 assert.equal((await call(policy,{method:'PATCH',user:owner,body:{days:366}})).status,400);
 assert.equal((await call(policy,{method:'PATCH',user:owner,body:{days:14}})).status,200);
 const auto=await call('/api/clinics',{method:'POST',user:outsider,body:{name:'Automatic clinic',doctor:'Dr Auto'}});assert.equal(auto.status,201);
 const sub=(await call(clinicPath(auto.json.id),{user:outsider})).json.subscription;assert.equal(sub.source,'trial');assert.equal(sub.daysRemaining,14);
 assert.equal((await call(clinicPath(trialId),{user:outsider})).json.subscription.status,'Expired');
 const overview=await call('/api/super/overview',{user:owner});assert.equal(overview.json.revenue,revenueBefore);assert.equal(overview.json.trialPolicy.days,14);assert.equal(overview.json.clinics.find(c=>c.id===auto.json.id).trial.status,'Active');
 assert.equal(await DB.count('orders',{clinic_id:{$in:[trialId,auto.json.id]}}),0);
 assert.equal((await call(policy,{method:'PATCH',user:owner,body:{autoEnabled:false,days:7}})).status,200);
 const without=await call('/api/clinics',{method:'POST',user:outsider,body:{name:'Automatic trial',doctor:'Dr No Auto'}});assert.equal(without.status,201);
 assert.equal((await call(clinicPath(without.json.id),{user:outsider})).json.subscription.status,'Active');
 assert.equal((await call(clinicPath(auto.json.id),{user:outsider})).json.subscription.status,'Active');
});

test('native accounts, password login, protected owner migration and staff invite codes',async()=>{
 const password='test-passphrase-42';
 async function request(path,{method='GET',email,body,cookie,user}={}){const headers={};if(cookie)headers.cookie=cookie;if(user){headers['oai-authenticated-user-id']=user.id;headers['oai-authenticated-user-email']=user.email}if(body){headers['content-type']='application/json';headers.origin=origin}const r=await worker.fetch(new Request(origin+path,{method,headers,body:body?JSON.stringify(body):undefined}),env);const j=await r.json();return {status:r.status,json:j,cookie:r.headers.get('set-cookie')?.split(';')[0],setCookie:r.headers.get('set-cookie')}}
 const reg=(email,pw=password,inviteCode)=>request('/api/auth/register',{method:'POST',body:{email,password:pw,inviteCode}});
 const login=(email,pw=password)=>request('/api/auth/login',{method:'POST',body:{email,password:pw}});
 assert.equal((await reg(owner.email)).status,409);
 assert.equal((await reg(outsider.email)).status,409);
 assert.equal((await reg('newclinic@example.com','short')).status,400);
 const registered=await reg('newclinic@example.com');assert.equal(registered.status,201);assert.match(registered.setCookie,/HttpOnly; SameSite=Lax/);assert.match(registered.setCookie,/Secure/);
 assert.equal((await reg('newclinic@example.com')).status,409);
 assert.equal((await login('newclinic@example.com','wrong-password')).status,401);
 const native=await login('newclinic@example.com');assert.equal(native.status,200);assert.equal(native.json.super,false);
 const account=(await request('/api/me',{cookie:native.cookie})).json.user;
 assert.equal(account.email,'newclinic@example.com');assert.equal(account.legacy,false);assert.equal(account.super,false);
 const stored=await DB.findOne('accounts',{email:account.email});assert.notEqual(stored.password_hash,password);assert.equal(stored.password_hash.length,64);assert.ok(stored.salt);
 assert.equal((await request('/api/super/overview',{cookie:native.cookie})).status,403);
 const denied=await worker.fetch(new Request(origin+'/super-admin',{headers:{cookie:native.cookie}}),env);assert.equal(denied.status,403);
 const clinic=await request('/api/clinics',{method:'POST',cookie:native.cookie,body:{name:'Native form clinic',doctor:'Dr New'}});assert.equal(clinic.status,201);
 const newId=clinic.json.id;
 const trial=await DB.findOne('clinic_trials',{clinic_id:newId});
 assert.equal(trial.granted_at,stored.created_at);
 assert.equal(trial.expires_at,stored.created_at+7*86400000);
 assert.equal((await request('/api/clinic/'+newId+'/queue',{cookie:native.cookie})).status,200);
 const adminSetup=await request('/api/auth/legacy-setup',{method:'POST',user:owner,body:{password}});assert.equal(adminSetup.status,201);assert.equal(adminSetup.json.super,true);
 assert.equal((await request('/api/auth/legacy-setup',{method:'POST',body:{password}})).status,401);
 assert.equal((await request('/api/auth/legacy-setup',{method:'POST',user:owner,body:{password}})).status,409);
 const adminSignIn=email=>request('/api/auth/admin-login',{method:'POST',body:{email,password}});
 const before=await DB.count('account_sessions',{});
 for(const wrong of [await login(owner.email),await adminSignIn(account.email)]){
  assert.equal(wrong.status,403);assert.equal(wrong.setCookie,null);
 }
 assert.equal(await DB.count('account_sessions',{}),before);
 const adminLogin=await adminSignIn(owner.email);
 assert.equal(adminLogin.status,200);assert.equal(adminLogin.json.super,true);
 assert.equal((await request('/api/clinics',{method:'POST',cookie:adminLogin.cookie,body:{name:'Forbidden',doctor:'Test'}})).status,403);
 assert.equal((await request('/api/clinic/'+newId+'/queue',{cookie:adminLogin.cookie})).status,403);
 assert.equal((await request('/api/super/overview',{cookie:native.cookie})).status,403);
 assert.equal((await request('/api/super/overview',{cookie:adminLogin.cookie})).status,200);
 assert.equal((await worker.fetch(new Request(origin+'/super-admin',{headers:{cookie:adminLogin.cookie}}),env)).status,200);

 assert.equal((await request('/api/clinic/'+newId+'/queue',{cookie:native.cookie})).status,200);
 const newStaff='new-staff@example.com';
 const invited=await request('/api/clinic/'+newId+'/staff',{method:'POST',cookie:native.cookie,body:{email:newStaff,role:'reception'}});assert.equal(invited.status,201);assert.equal(invited.json.inviteCode.length,32);
 assert.equal((await reg(newStaff)).status,409);
 assert.equal((await reg(newStaff,password,'0'.repeat(32))).status,400);
 const staff=await reg(newStaff,password,invited.json.inviteCode);assert.equal(staff.status,201);assert.equal(staff.json.clinicId,newId);
 assert.equal((await request('/api/clinic/'+newId+'/queue',{cookie:staff.cookie})).status,200);
 assert.equal((await request('/api/clinic/'+newId+'/staff',{cookie:staff.cookie})).status,403);
 assert.equal((await request('/api/me',{cookie:staff.cookie})).json.clinics.find(c=>c.id===newId).role,'reception');
 assert.equal((await request('/api/clinic/'+newId+'/billing',{cookie:staff.cookie})).status,403);
 assert.equal((await request('/api/clinic/'+newId+'/staff',{method:'POST',cookie:staff.cookie,body:{email:'bad@example.com',role:'reception'}})).status,403);
 assert.equal((await request('/api/clinic/'+newId+'/staff',{method:'POST',cookie:native.cookie,body:{email:'doctor@example.com',role:'doctor'}})).status,400);
 assert.equal((await request('/api/clinic/'+newId+'/staff/remove',{method:'POST',cookie:native.cookie,body:{email:account.email}})).status,403);
 const walkIn=await request('/api/clinic/'+newId+'/queue',{method:'POST',cookie:staff.cookie,body:{}});assert.equal(walkIn.status,201);assert.ok(walkIn.json.number>0);
 const walkInQueue=await request('/api/clinic/'+newId+'/queue',{cookie:native.cookie});assert.ok(walkInQueue.json.tokens.some(t=>t.id===walkIn.json.id&&t.number===walkIn.json.number));

 assert.equal((await request('/api/auth/accept-invite',{method:'POST',cookie:staff.cookie,body:{inviteCode:invited.json.inviteCode}})).status,400);
 const staff2=await reg('existing-staff@example.com');assert.equal(staff2.status,201);
 const code2=await request('/api/clinic/'+newId+'/staff',{method:'POST',cookie:native.cookie,body:{email:'existing-staff@example.com',role:'reception'}});assert.equal(code2.status,201);
 assert.equal((await request('/api/clinic/'+newId+'/queue',{cookie:staff2.cookie})).status,403);
 assert.equal((await request('/api/auth/accept-invite',{method:'POST',cookie:staff2.cookie,body:{inviteCode:code2.json.inviteCode}})).status,200);
 assert.equal((await request('/api/clinic/'+newId+'/queue',{cookie:staff2.cookie})).status,200);
 const migration=await request('/api/auth/legacy-setup',{method:'POST',user:outsider,body:{password}});assert.equal(migration.status,201);
 const oldClinic=(await request('/api/me',{cookie:migration.cookie})).json.clinics;assert.ok(oldClinic.some(c=>c.id===other));
 assert.equal((await request('/api/auth/logout',{method:'POST',cookie:native.cookie,body:{}})).status,200);
 assert.equal((await request('/api/me',{cookie:native.cookie})).json.user,null);
 assert.equal((await request('/api/auth/login',{method:'POST',body:{email:account.email,password}})).status,200);
 const cross=await worker.fetch(new Request(origin+'/api/auth/login',{method:'POST',headers:{'content-type':'application/json',origin:'https://evil.example'},body:JSON.stringify({email:account.email,password})}),env);assert.equal(cross.status,403);
 for(const p of ['/login','/register','/setup-account'])assert.equal((await worker.fetch(new Request(origin+p),env)).status,200);
});

test('web push subscription, real encryption, VAPID signature, turn trigger and opt-out',async()=>{
 const created=await call('/api/clinics',{method:'POST',user:clinicOwner,body:{name:'Push notification test',doctor:'Dr Push'}});assert.equal(created.status,201);const clinicId=created.json.id;

 const booked=await call('/api/public/clinics/'+clinicId+'/tokens',{method:'POST',body:{visitor:randomUUID()}});assert.equal(booked.status,201);
 const t=booked.json,pushPath='/api/public/tokens/'+t.id+'/push',keyPath=pushPath+'-key';
 const key=await call(keyPath);assert.equal(key.status,200);const b64=b=>Buffer.from(b).toString('base64url'),unb=s=>Buffer.from(s,'base64url');
 const serverPub=unb(key.json.publicKey);assert.equal(serverPub.length,65);assert.equal((await call(keyPath)).json.publicKey,key.json.publicKey);
 assert.equal(await DB.findOne('platform_settings',{key:'web_push_vapid'}),null);assert.ok(!env.WEB_PUSH_VAPID_ENCRYPTED.includes(key.json.publicKey));
 const browser=await crypto.subtle.generateKey({name:'ECDH',namedCurve:'P-256'},true,['deriveBits']);
 const browserPub=Buffer.from(await crypto.subtle.exportKey('raw',browser.publicKey)),auth=crypto.getRandomValues(new Uint8Array(16));
 const subscription={endpoint:'https://fcm.googleapis.com/fcm/send/test-subscription',keys:{p256dh:b64(browserPub),auth:b64(auth)}};
 const data={subscription,language:'gu'}, deliveries=[];
 const originalFetch=globalThis.fetch;
 globalThis.fetch=async(url,options)=>{assert.equal(url,subscription.endpoint);deliveries.push(options);return new Response(null,{status:201})};
 try{
  assert.equal((await call(pushPath,{method:'POST',body:{subscription:{...subscription,endpoint:'https://localhost/private'}}})).status,400);
  assert.equal((await call(pushPath,{method:'POST',body:data})).status,200);
  assert.equal(t.status,'Serving');

  assert.equal(deliveries.length,1);
  const message=deliveries[0];assert.equal(message.headers['Content-Encoding'],'aes128gcm');assert.equal(message.redirect,'error');
  assert.match(message.headers.Authorization,/^vapid t=.+, k=/);
  const [jwt,publicVapid]=message.headers.Authorization.slice(8).split(', k=');assert.equal(publicVapid,key.json.publicKey);
  const [h,p,sig]=jwt.split('.');const claims=JSON.parse(unb(p));assert.equal(claims.aud,'https://fcm.googleapis.com');
  const pub=await crypto.subtle.importKey('raw',serverPub,{name:'ECDSA',namedCurve:'P-256'},false,['verify']);assert.equal(await crypto.subtle.verify({name:'ECDSA',hash:'SHA-256'},pub,unb(sig),Buffer.from(h+'.'+p)),true);
  const encrypted=Buffer.from(message.body),salt=encrypted.subarray(0,16),length=encrypted[20],remotePub=encrypted.subarray(21,21+length),cipher=encrypted.subarray(21+length);
  assert.equal(length,65);assert.equal(encrypted.readUInt32BE(16),4096);
  const remote=await crypto.subtle.importKey('raw',remotePub,{name:'ECDH',namedCurve:'P-256'},false,[]);
  const shared=await crypto.subtle.deriveBits({name:'ECDH',public:remote},browser.privateKey,256);
  const hkdf=async(material,salt,info,bits)=>crypto.subtle.deriveBits({name:'HKDF',hash:'SHA-256',salt,info},await crypto.subtle.importKey('raw',material,'HKDF',false,['deriveBits']),bits);
  const ikm=await hkdf(shared,auth,Buffer.concat([Buffer.from('WebPush: info\0'),browserPub,remotePub]),256);
  const cek=await hkdf(ikm,salt,Buffer.from('Content-Encoding: aes128gcm\0'),128),nonce=await hkdf(ikm,salt,Buffer.from('Content-Encoding: nonce\0'),96);
  const clear=Buffer.from(await crypto.subtle.decrypt({name:'AES-GCM',iv:nonce},await crypto.subtle.importKey('raw',cek,'AES-GCM',false,['decrypt']),cipher));
  assert.equal(clear.at(-1),2);assert.deepEqual(JSON.parse(clear.subarray(0,-1)),{number:t.number,tokenId:t.id,clinicId,lang:'gu'});
  assert.ok((await DB.findOne('patient_push',{token_id:t.id})).sent_at);
  assert.equal((await call(pushPath,{method:'POST',body:data})).status,200);assert.equal(deliveries.length,1);
  const t2=(await call('/api/public/clinics/'+clinicId+'/tokens',{method:'POST',body:{visitor:randomUUID()}})).json;
  assert.equal((await call('/api/public/tokens/'+t2.id+'/push',{method:'POST',body:data})).status,200);
  assert.equal((await call('/api/public/tokens/'+t2.id+'/push',{method:'DELETE',body:{subscription}})).status,200);
  assert.equal((await call('/api/clinic/'+clinicId+'/queue/skip',{method:'POST',user:clinicOwner,body:{expectedServingId:t.id}})).status,200);assert.equal(deliveries.length,1);
  assert.equal((await call('/api/public/tokens/'+t.id)).json.status,'Missed');
  assert.equal((await call(pushPath,{method:'POST',body:data})).status,200);assert.equal(deliveries.length,1);
  assert.equal((await call('/api/clinic/'+clinicId+'/queue/'+t.id+'/rejoin',{method:'POST',user:clinicOwner,body:{placement:'next'}})).status,200);
  assert.equal((await call('/api/clinic/'+clinicId+'/queue/next',{method:'POST',user:clinicOwner,body:{expectedServingId:t2.id}})).status,200);
  assert.equal(deliveries.length,2,'recall sends a second turn alert for the original token');
  assert.equal((await call(pushPath,{method:'POST',body:data})).status,200);assert.equal(deliveries.length,2);
  // Asset and install manifest.
  const sw=await worker.fetch(new Request(origin+'/sw.js'),env);assert.equal(sw.status,200);assert.match(await sw.text(),/showNotification/);
  const manifest=await worker.fetch(new Request(origin+'/manifest.webmanifest?clinic='+clinicId),env);assert.equal((await manifest.json()).start_url,'/book/'+clinicId);
  const icon=await worker.fetch(new Request(origin+'/icon-192.png'),env);assert.equal(icon.headers.get('content-type'),'image/png');
 }finally{globalThis.fetch=originalFetch}
});

test('English is the patient booking default, with three language choices',async()=>{
 const common=readFileSync('components/common.tsx','utf8'),patient=readFileSync('components/Patient.tsx','utf8');
 assert.ok(common.includes("useState<Lang>('en')"));assert.ok(patient.includes("useLanguage('clinicflow-patient-lang')"));assert.ok(patient.includes("[['en','English'],['hi','हिन्दी'],['gu','ગુજરાતી']]"));
});
test('patient status, voice and staff queue contain no guessed waiting times',async()=>{
 const source=['Patient.tsx','Workspace.tsx','copy.ts'].map(f=>readFileSync('components/'+f,'utf8')).join(' ');
 assert.doesNotMatch(source,/estimatedMinutes|Estimated wait|Estimated queue|Est\. wait|Average consultation in minutes/);
 assert.match(source,/Patients ahead/);assert.match(source,/Now serving token/);
});
test('actual Next.js App Router export serves existing routes and hashed hydration scripts',async()=>{
 for(const path of ['/','/book/example-clinic','/login','/register','/dashboard','/setup-account','/super-admin']){
  const r=await worker.fetch(new Request(origin+path,{headers:path==='/super-admin'?{'oai-authenticated-user-id':owner.id,'oai-authenticated-user-email':owner.email}:{}}),env);
  assert.equal(r.status,200,path);const html=await r.text();assert.match(html,/\/_next\/static\//);assert.match(html,/self\.__next_f/);assert.doesNotMatch(html,/src="\/app\.js"/);
  const csp=r.headers.get('content-security-policy');assert.ok(csp);for(const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)){if(!/\bsrc\s*=/.test(m[1])&&m[2])assert.ok(csp.includes("'sha256-"+createHash('sha256').update(m[2]).digest('base64')+"'"),'inline Next script permitted by exact hash')}
  const asset=html.match(/src="(\/_next\/static\/[^"]+\.js)"/)?.[1];assert.ok(asset);const a=await worker.fetch(new Request(origin+asset),env);assert.equal(a.status,200);assert.match(a.headers.get('content-type'),/javascript/);
 }
 assert.equal((await worker.fetch(new Request(origin+'/app.js'),env)).status,404);
});

test('concurrency: simultaneous calls cannot skip patients; walk-in retries keep one token',async()=>{
 const created=await call('/api/clinics',{method:'POST',user:clinicOwner,body:{name:'Concurrency QA',doctor:'QA'}});assert.equal(created.status,201);const id=created.json.id,base='/api/clinic/'+id;

 const requestId=randomUUID();
 const results=await Promise.all([1,2,3].map(()=>call(base+'/queue',{method:'POST',user:clinicOwner,body:{alias:'QA visitor',requestId}})));
 assert.equal(new Set(results.map(r=>r.json.id)).size,1);assert.equal(results[0].json.number,1);
 const first=results[0].json.id;
 const nextToken=await call(base+'/queue',{method:'POST',user:clinicOwner,body:{requestId:randomUUID()}});
 const third=await call(base+'/queue',{method:'POST',user:clinicOwner,body:{requestId:randomUUID()}});
 assert.equal(third.json.number,3);
 assert.equal((await call(base+'/queue/next',{method:'POST',user:clinicOwner,body:{}})).status,428);
 const race=await Promise.all([1,2].map(()=>call(base+'/queue/next',{method:'POST',user:clinicOwner,body:{expectedServingId:null}})));
 assert.deepEqual(race.map(r=>r.status).sort(),[409,409]);
 const race2=await Promise.all([1,2].map(()=>call(base+'/queue/next',{method:'POST',user:clinicOwner,body:{expectedServingId:first}})));
 assert.deepEqual(race2.map(r=>r.status).sort(),[200,409]);
 const callResult=race2.find(r=>r.status===200).json;
 assert.deepEqual(callResult.calledToken,{id:nextToken.json.id,number:2,calledAt:callResult.tokens.find(t=>t.id===nextToken.json.id).called_at});
 assert.equal(race2.find(r=>r.status===409).json.calledToken,undefined);
 const queue=(await call(base+'/queue',{user:clinicOwner})).json.tokens;
 assert.equal(queue.find(t=>t.id===first).status,'Completed');
 assert.equal(queue.find(t=>t.id===nextToken.json.id).status,'Serving');
 assert.equal(queue.find(t=>t.id===third.json.id).status,'Waiting');
 const replay=await call(base+'/queue',{method:'POST',user:clinicOwner,body:{requestId,alias:'QA visitor'}});
 assert.equal(replay.json.id,first);assert.equal((await call(base+'/queue',{user:clinicOwner})).json.tokens.length,3);
 const lastCall=await call(base+'/queue/next',{method:'POST',user:clinicOwner,body:{expectedServingId:nextToken.json.id}});
 assert.equal(lastCall.status,200);assert.equal(lastCall.json.calledToken.number,3);
 const emptyCall=await call(base+'/queue/next',{method:'POST',user:clinicOwner,body:{expectedServingId:third.json.id}});
 assert.equal(emptyCall.status,200);assert.equal(emptyCall.json.calledToken,null);assert.equal(emptyCall.json.tokens.some(t=>t.status==='Serving'),false);
 const malformed=await worker.fetch(new Request(origin+base+'/queue',{method:'POST',headers:{origin,'content-type':'application/json','oai-authenticated-user-id':clinicOwner.id,'oai-authenticated-user-email':clinicOwner.email},body:'null'}),env);
 assert.equal(malformed.status,400);
});

test('missed token: default end, recall next, same original number, correct patient count and staff isolation',async()=>{
 const {json:{id}}=await call('/api/clinics',{method:'POST',user:clinicOwner,body:{name:'Missed token QA',doctor:'QA'}});
 const base='/api/clinic/'+id,bookPath='/api/public/clinics/'+id+'/tokens';

 assert.equal((await call(base+'/staff',{method:'POST',user:clinicOwner,body:{email:doctor.email,role:'reception'}})).status,201);
 const visitors=Array.from({length:5},()=>randomUUID()),tokens=[];
 for(const visitor of visitors){const r=await call(bookPath,{method:'POST',body:{visitor}});assert.equal(r.status,201);tokens.push(r.json)}
 const [first,second,third,fourth,fifth]=tokens;
 const post=(path,body,user=doctor)=>call(base+path,{method:'POST',user,body});
 const track=async(t)=>(await call('/api/public/tokens/'+t.id)).json;
 const waiting=async()=>(await call(base+'/queue',{user:doctor})).json.tokens.filter(t=>t.status==='Waiting').map(t=>t.number);
 // Old database rows can lack queue_order (null fallback here).
 await DB.update('tokens',{id:third.id},{$set:{queue_order:null}});
 assert.equal((await post('/queue/next',{expectedServingId:null})).status,409);
 const initial=(await DB.findOne('tokens',{id:first.id})).called_at;
 assert.equal((await post('/queue/skip',{expectedServingId:first.id},outsider)).status,403);
 const race=await Promise.all([post('/queue/skip',{expectedServingId:first.id,expectedCalledAt:initial}),post('/queue/skip',{expectedServingId:first.id,expectedCalledAt:initial})]);
 assert.deepEqual(race.map(r=>r.status).sort(),[200,409]);
 assert.equal(race.find(r=>r.status===200).json.calledToken.number,second.number);
 assert.equal((await track(first)).status,'Missed');
 assert.equal((await track(second)).status,'Serving');
 const same=await call(bookPath,{method:'POST',body:{visitor:visitors[0]}});
 assert.equal(same.json.id,first.id);assert.equal(same.json.number,1);assert.equal(same.json.status,'Missed');
 const rejoin='/queue/'+first.id+'/rejoin';
 assert.equal((await post(rejoin,{placement:'next'},outsider)).status,403);
 assert.equal((await post(rejoin,{placement:'elsewhere'})).status,400);
 assert.equal((await post(rejoin,{})).status,200);
 assert.deepEqual(await waiting(),[3,4,5,1]);
 assert.equal((await track(first)).ahead,4);
 assert.equal((await post(rejoin,{placement:'next'})).status,409);
 const sixth=(await call(bookPath,{method:'POST',body:{visitor:randomUUID()}})).json;
 assert.equal(sixth.number,6);assert.deepEqual(await waiting(),[3,4,5,1,6]);
 // Skip #2 and recall it as the next patient without replacing #3.
 const oldSecondCall=(await DB.findOne('tokens',{id:second.id})).called_at;
 assert.equal((await post('/queue/skip',{expectedServingId:second.id})).status,200);
 assert.equal((await post('/queue/'+second.id+'/rejoin',{placement:'next'})).status,200);
 assert.equal((await track(third)).status,'Serving');assert.deepEqual(await waiting(),[2,4,5,1,6]);
 assert.equal((await track(second)).ahead,1);
 assert.equal((await track(fourth)).ahead,2);
 assert.equal((await post('/queue/next',{expectedServingId:third.id})).status,200);
 assert.equal((await track(second)).status,'Serving');assert.equal((await track(second)).number,2);
 assert.equal((await post('/queue/skip',{expectedServingId:second.id,expectedCalledAt:oldSecondCall})).status,409);
 assert.equal((await post('/queue/skip',{expectedServingId:second.id})).status,200);
 assert.equal((await post('/queue/'+second.id+'/cancel',{})).status,200);
 assert.equal((await track(second)).status,'Cancelled');
 assert.equal((await post('/queue/'+second.id+'/rejoin',{})).status,409);
 // Prior-day missed tokens expire and cannot enter today's queue.
 await DB.update('tokens',{id:second.id},{$set:{status:'Missed',active:true,day:'2000-01-01'}});
 assert.equal((await track(second)).status,'Expired');
 assert.equal((await post('/queue/'+second.id+'/rejoin',{})).status,409);
 await DB.update('clinic_trials',{clinic_id:id},{$set:{expires_at:Date.now()-1}});
 assert.equal((await post('/queue/skip',{expectedServingId:fourth.id})).status,402);
});

test('IST midnight resets connected queues and restarts numbering without deleting yesterday',async t=>{
 const {FixtureRepository}=await import('./test-repository.mjs');
 const {liveHub}=await import('../server/live.mjs');
 const db=new FixtureRepository(),local={...env,DB:db};
 t.mock.timers.enable({apis:['Date','setTimeout','setInterval'],now:Date.parse('2026-12-14T23:59:59+05:30')});
 const headers={'oai-authenticated-user-id':clinicOwner.id,'oai-authenticated-user-email':clinicOwner.email,origin,'content-type':'application/json'};
 async function post(path,body){
  const response=await worker.fetch(new Request(origin+path,{headers,method:'POST',body:JSON.stringify(body)}),local);
  assert.equal(response.status,201);return response.json();
 }
 const {id}=await post('/api/clinics',{name:'Midnight clinic',doctor:'Test'});
 const path='/api/public/clinics/'+id+'/tokens';
 const visitor=randomUUID(),first=await post(path,{visitor});
 const second=await post(path,{visitor:randomUUID()});
 assert.equal(second.number,2);
 const hub=liveHub(worker,local);
 const reader=hub.subscribe(new Request(origin+'/api/live/staff/'+id,{headers})).body.getReader();
 const read=async()=>{for(;;){const {value,done}=await reader.read();assert.ok(!done);const event=new TextDecoder().decode(value).split('\n').find(line=>line.startsWith('data: '));if(event)return JSON.parse(event.slice(6)).tokens}};
 try{
  assert.deepEqual((await read()).map(x=>x.status),['Serving','Waiting']);
  t.mock.timers.tick(1000);
  t.mock.timers.tick(25);
  assert.deepEqual(await read(),[]);
  const fresh=await post(path,{visitor});
  assert.equal(fresh.number,1);assert.equal(fresh.status,'Serving');
  assert.notEqual(fresh.id,first.id);
  assert.equal(await db.count('tokens',{clinic_id:id,day:'2026-12-14'}),2);
  const old=await worker.fetch(new Request(origin+'/api/public/tokens/'+first.id),local);
  assert.equal((await old.json()).status,'Expired');
 }finally{await reader.cancel()}
});

test('Super Admin clinic list includes only the registered clinic owner email',async()=>{
 const created=await call('/api/clinics',{method:'POST',user:clinicOwner,body:{name:'Email display QA',doctor:'Dr QA'}});
 assert.equal(created.status,201);
 const id=created.json.id;
 const newStaff='email-qa-reception@example.com';
 await DB.insert('members',{clinic_id:id,email:newStaff,user_id:'qa-reception',role:'reception',created_at:Date.now()-10000});
 const legacyId=randomUUID();
 await DB.insert('clinics',{id:legacyId,name:'Legacy clinic without owner',doctor:'Dr Legacy',created_at:Date.now()});
 const overview=await call('/api/super/overview',{user:owner});
 assert.equal(overview.status,200);
 assert.equal(overview.json.clinics.find(c=>c.id===id).ownerEmail,clinicOwner.email);
 assert.equal(overview.json.clinics.find(c=>c.id===legacyId).ownerEmail,null);
 assert.equal(overview.json.clinics.find(c=>c.id===other).ownerEmail,outsider.email);
 assert.ok(!JSON.stringify(overview.json).includes(newStaff));
 assert.equal((await call('/api/super/overview',{user:clinicOwner})).status,403);
 assert.equal((await call('/api/super/overview')).status,401);
 const publicView=await call('/api/public/clinics/'+id);
 assert.equal(publicView.status,200);
 assert.equal('ownerEmail' in publicView.json,false);
 assert.equal('email' in publicView.json,false);
 assert.match(readFileSync('components/Workspace.tsx','utf8'),/Clinic email/);
});

test('expired trial extension requests require owner access and a single Super Admin decision',async()=>{
 const requester={id:'trial-extension-owner',email:'trial-extension@example.com'};
 const created=await call('/api/clinics',{method:'POST',user:requester,body:{name:'Extension test',doctor:'Dr Test'}});
 assert.equal(created.status,201);
 const id=created.json.id,path='/api/clinic/'+id+'/trial-extension',decision='/api/super/clinics/'+id+'/trial-extension';
 const request=(user=requester)=>call(path,{method:'POST',user,body:{reason:'Need more testing time'}});
 const decide=(requestId,decisionValue,days,user=owner)=>call(decision,{method:'PATCH',user,body:{requestId,decision:decisionValue,days}});
 assert.equal((await request()).status,409);
 await DB.update('clinic_trials',{clinic_id:id},{$set:{expires_at:Date.now()-1000}});
 assert.equal((await request(outsider)).status,403);
 await DB.insert('members',{clinic_id:id,email:doctor.email,user_id:doctor.id,role:'reception',created_at:Date.now()});
 assert.equal((await request(doctor)).status,403);
 const r=await request();assert.equal(r.status,200);
 assert.equal(r.json.request.status,'Pending');
 assert.equal((await request()).json.request.id,r.json.request.id);
 assert.equal((await call('/api/clinic/'+id+'/queue',{user:requester})).status,402);
 assert.equal((await call('/api/public/clinics/'+id)).status,423);
 assert.equal((await decide(r.json.request.id,'approve',7,requester)).status,403);
 assert.equal((await decide(r.json.request.id,'approve',0)).status,400);
 const rejected=await decide(r.json.request.id,'reject');assert.equal(rejected.json.request.status,'Rejected');
 const r2=await request();assert.notEqual(r2.json.request.id,r.json.request.id);
 assert.equal((await decide(r.json.request.id,'approve',7)).status,409);
 await DB.update('clinics',{id},{$set:{status:'Suspended'}});
 assert.equal((await decide(r2.json.request.id,'approve',7)).status,409);
 await DB.update('clinics',{id},{$set:{status:'Active'}});
 const start=Date.now();
 const approved=await decide(r2.json.request.id,'approve',7);
 assert.equal(approved.status,200);
 assert.equal(approved.json.request.status,'Approved');
 const profile=(await call('/api/clinic/'+id,{user:requester})).json.subscription;
 assert.equal(profile.status,'Active');assert.equal(profile.daysRemaining,7);
 assert.ok(profile.expiresAt>=start+7*86400000);
 assert.equal((await decide(r2.json.request.id,'approve',7)).status,409);
 assert.equal((await call('/api/public/clinics/'+id)).status,200);
 assert.equal((await call('/api/clinic/'+id+'/queue',{user:doctor})).status,200);
 assert.equal((await request()).status,409);
 const superData=await call('/api/super/overview',{user:owner});
 assert.equal(superData.json.clinics.find(c=>c.id===id).trial.extensionRequest.status,'Approved');
});

test('doctor and assistant use the same live queue controls while account permissions remain distinct',async()=>{
 const ownerUser={id:'roles-doctor',email:'roles-doctor@example.com'};
 const assistant={id:'roles-reception',email:'roles-reception@example.com'};
 const created=await call('/api/clinics',{method:'POST',user:ownerUser,body:{name:'Role workspace test',doctor:'Dr Roles'}});
 assert.equal(created.status,201);
 const id=created.json.id,base='/api/clinic/'+id;
 await DB.insert('members',{clinic_id:id,email:assistant.email,user_id:assistant.id,role:'reception',created_at:Date.now()});
 const post=(suffix,body,user)=>call(base+suffix,{method:'POST',body,user});
 assert.equal((await call(base,{user:ownerUser})).json.clinic.role,'clinic');
 assert.equal((await call(base,{user:assistant})).json.clinic.role,'reception');
 const a=await post('/queue',{alias:'First',requestId:randomUUID()},assistant);
 const b=await post('/queue',{alias:'Second',requestId:randomUUID()},ownerUser);
 const c=await post('/queue',{alias:'Third',requestId:randomUUID()},assistant);
 assert.equal(a.status,201);assert.equal(b.status,201);assert.equal(c.status,201);
 assert.equal((await post('/queue/next',{expectedServingId:a.json.id},assistant)).status,200);
 assert.equal((await post('/queue/skip',{expectedServingId:b.json.id},assistant)).status,200);
 assert.equal((await post('/queue/next',{expectedServingId:c.json.id},ownerUser)).status,200);
 assert.equal((await call(base+'/staff',{user:assistant})).status,403);
 assert.equal((await call(base+'/billing',{user:assistant})).status,403);
 assert.equal((await call(base+'/staff',{user:ownerUser})).status,200);
 const ui=readFileSync('components/Workspace.tsx','utf8');
 assert.match(ui,/if\(assistant\)return/);
 assert.match(ui,/assistant-intake/);
 assert.match(ui,/Doctor consultation/);
});

test('advance appointment reserves token immediately, prevents overlapping slots and checks in same token',async()=>{
 const doc={id:'appt-doc',email:'appt-doc@example.com'},staff={id:'appt-staff',email:'appt-staff@example.com'};
 const c=await call('/api/clinics',{method:'POST',user:doc,body:{name:'Appointment clinic',doctor:'Dr Appointment'}});
 assert.equal(c.status,201);
 const id=c.json.id,base='/api/clinic/'+id,publicBase='/api/public/clinics/'+id+'/appointments';
 await DB.update('clinic_trials',{clinic_id:id},{$set:{expires_at:Date.now()+7*86400000}});
 await DB.insert('members',{clinic_id:id,email:staff.email,user_id:staff.id,role:'reception',created_at:Date.now()});
 const schedule={enabled:true,start:'10:00',end:'13:00',minutes:15,weekdays:[0,1,2,3,4,5,6]};
 assert.equal((await call(base+'/appointments/schedule',{method:'PATCH',user:staff,body:schedule})).status,403);
 assert.equal((await call(base+'/appointments/schedule',{method:'PATCH',user:doc,body:schedule})).status,200);
 const slots=await call(publicBase);assert.equal(slots.status,200);assert.equal(slots.json.days.length,2);
 const {date,time}= {date:slots.json.days[0].date,time:slots.json.days[0].slots[0]};
 const payload={date,time,name:'Reserved Patient',requestId:randomUUID()};
 const book=b=>call(publicBase,{method:'POST',body:b});
 const results=await Promise.all([book(payload),book({...payload,requestId:randomUUID()})]);
 assert.deepEqual(results.map(x=>x.status).sort(),[201,409]);
 const a=results[0].status===201?results[0].json.appointment:results[1].json.appointment;
 assert.equal(a.tokenNumber,1);assert.equal(a.status,'Confirmed');assert.equal(a.name,undefined);
 const retry=await book({...payload,requestId:a.id});assert.equal(retry.status,201);assert.equal(retry.json.appointment.tokenId,a.tokenId);
 assert.equal((await call(publicBase)).json.days[0].slots.includes(time),false);
 assert.equal((await call(base+'/appointments',{user:outsider})).status,403);
 const list=await call(base+'/appointments',{user:staff});assert.equal(list.status,200);assert.equal(list.json.appointments[0].name,'Reserved Patient');
 assert.equal((await DB.findOne('tokens',{id:a.tokenId})).status,'Reserved');
 assert.equal((await call(base+'/queue',{user:doc})).json.tokens.some(t=>t.id===a.tokenId),false);
 const path=base+'/appointments/'+date+'/'+a.id;
 assert.equal((await call(path+'/check-in',{method:'POST',user:staff,body:{}})).status,409);
 const second=await book({...payload,time:slots.json.days[0].slots[1],requestId:randomUUID()});assert.equal(second.status,201);assert.equal(second.json.appointment.tokenNumber,2);
 const b=second.json.appointment;
 assert.equal((await call(publicBase+'/'+date+'/'+b.id,{method:'DELETE',extra:{origin}})).status,200);
 assert.equal((await call(publicBase)).json.days[0].slots.includes(b.time),true);
 // Simulate the appointment date without changing the real clock or production data.
 const today=list.json.dates[0],row=await DB.findOne('platform_settings',{key:'appointments:'+id+':'+date});
 const records=JSON.parse(row.value).filter(r=>r.id===a.id).map(r=>({...r,date:today}));
 await DB.insert('platform_settings',{key:'appointments:'+id+':'+today,value:JSON.stringify(records),updated_at:Date.now()});
 await DB.update('tokens',{id:a.tokenId},{$set:{day:today}});
 const check=()=>call(base+'/appointments/'+today+'/'+a.id+'/check-in',{method:'POST',user:staff,body:{}});
 const checked=await check();assert.equal(checked.status,200);assert.equal(checked.json.appointment.tokenId,a.tokenId);assert.equal(checked.json.appointment.tokenNumber,1);
 assert.equal((await check()).status,200);
 assert.equal((await DB.findOne('tokens',{id:a.tokenId})).status,'Serving');
});

test('clinic hours: QR tokens during breaks, closed-hours pause, break-aware slots and owner-only setup',async t=>{
 const doc={id:'hours-doc',email:'hours-doc@example.com'},staff={id:'hours-staff',email:'hours-staff@example.com'};
 const c=await call('/api/clinics',{method:'POST',user:doc,body:{name:'Hours clinic',doctor:'Dr Hours'}});
 assert.equal(c.status,201);const id=c.json.id,base='/api/clinic/'+id,pub='/api/public/clinics/'+id;
 await DB.update('clinic_trials',{clinic_id:id},{$set:{expires_at:Date.now()+7*86400000}});
 await DB.insert('members',{clinic_id:id,email:staff.email,user_id:staff.id,role:'reception',created_at:Date.now()});
 const token=await call(pub+'/tokens',{method:'POST',body:{visitor:randomUUID()}});assert.equal(token.status,201);
 const schedule={enabled:true,start:'10:00',end:'17:00',minutes:15,weekdays:[0,1,2,3,4,5,6]};
 assert.equal((await call(base+'/appointments/schedule',{method:'PATCH',user:doc,body:schedule})).status,200);
 const hours={start:'10:00',end:'17:00',breakStart:'11:00',breakEnd:'12:00',weekdays:schedule.weekdays,autoPause:true};
 const patchHours=(h,user=doc)=>call(base+'/settings',{method:'PATCH',user,body:{name:'Hours clinic',doctor:'Dr Hours',duration:7,hours:h}});
 assert.equal((await patchHours(hours,staff)).status,403);
 assert.equal((await patchHours({...hours,breakStart:'09:00'})).status,400);
 assert.equal((await patchHours({...hours,breakEnd:null})).status,400);
 assert.equal((await patchHours(hours)).status,200);
 const settings=await call(base+'/settings',{user:doc});assert.deepEqual(settings.json.hours,hours);
 const slots=await call(pub+'/appointments');assert.ok(slots.json.days[0].slots.includes('10:45'));assert.ok(slots.json.days[0].slots.includes('12:00'));assert.ok(!slots.json.days[0].slots.includes('11:00'));assert.ok(!slots.json.days[0].slots.includes('11:45'));
 const bad=await call(pub+'/appointments',{method:'POST',body:{date:slots.json.days[0].date,time:'11:15',name:'Break patient',requestId:randomUUID()}});assert.equal(bad.status,409);
 const actualDay=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
 const clock=t.mock.method(Date,'now',()=>Date.parse(actualDay+'T11:30:00+05:30'));
 try{
  const status=await call(pub);assert.equal(status.json.clinicStatus,'Break');assert.equal(status.json.bookingOpen,true);
  // No existing consultation: a break token is reserved in Waiting, not called immediately.
  await DB.update('tokens',{id:token.json.id},{$set:{status:'Completed',active:false}});
  const visitor=randomUUID();
  const during=await call(pub+'/tokens',{method:'POST',body:{visitor}});
  assert.equal(during.status,201);assert.equal(during.json.status,'Waiting');
  assert.equal(during.json.nowServing,null);
  const again=await call(pub+'/tokens',{method:'POST',body:{visitor}});
  assert.equal(again.status,201);assert.equal(again.json.id,during.json.id);
  // Staff can deliberately call the waiting patient.
  const serve=await call(base+'/queue/next',{method:'POST',user:staff,body:{expectedServingId:null}});
  assert.equal(serve.status,200);assert.equal(serve.json.calledToken.id,during.json.id);
  assert.equal((await call('/api/public/tokens/'+token.json.id)).status,200);
  assert.equal((await call(base+'/queue',{method:'POST',user:staff,body:{alias:'Staff patient',requestId:randomUUID()}})).status,201);
  // At closing time, the configured automatic pause still works.
  clock.mock.mockImplementation(()=>Date.parse(actualDay+'T17:00:00+05:30'));
  const closed=await call(pub);assert.equal(closed.json.clinicStatus,'Closed');assert.equal(closed.json.bookingOpen,false);
  assert.equal((await call(pub+'/tokens',{method:'POST',body:{visitor:randomUUID()}})).status,409);
  assert.equal((await patchHours({...hours,autoPause:false})).status,200);
  assert.equal((await call(pub)).json.bookingOpen,true);
  assert.equal((await call(pub+'/tokens',{method:'POST',body:{visitor:randomUUID()}})).status,201);
 }finally{clock.mock.restore()}
 const synced=await call(base+'/appointments',{user:doc});assert.equal(synced.json.schedule.breakStart,'11:00');assert.equal(synced.json.schedule.breakEnd,'12:00');
});
