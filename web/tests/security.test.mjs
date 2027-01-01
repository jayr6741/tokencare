import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../worker/api.mjs';
import {body,parseObject,readBytes,headers} from '../worker/core/security.mjs';
import {accountLimit,legacyIdentity} from '../worker/core/auth.mjs';
import {isOrderId,isPaymentId,sigValid} from '../worker/domain/payments.mjs';
import {testRepository} from './test-repository.mjs';

const origin='https://clinic.example';
const request=(raw,contentType='application/json')=>new Request(origin+'/api/auth/login',{method:'POST',headers:{'content-type':contentType,origin},body:raw});
const rejects=(promise,status)=>assert.rejects(promise,e=>e.status===status);

test('request boundary rejects invalid content type, arrays, nested Mongo operators and prototype pollution',async()=>{
 assert.deepEqual(await body(request('{"email":"user@example.test","name":"Dr. Example"}')),{email:'user@example.test',name:'Dr. Example'});
 await rejects(body(request('{}','text/application/json')),415);
 await rejects(body(request('[]')),400);
 for(const input of ['{"name":{"$ne":null}}','{"nested":[{"__proto__":{"isAdmin":true}}]}','{"a.b":true}','{"constructor":{}}','{"name":'] ){
  await rejects(body(request(input)),400);
 }
 await rejects(body(request(JSON.stringify({name:'あ'.repeat(7000)}))),413);
 await rejects(readBytes(new Request(origin,{method:'POST',headers:{'content-length':'1000000'},body:'x'}),20000),413);
 assert.throws(()=>parseObject(new Uint8Array([0xff])),e=>e.status===400);
});

test('source identity is fail-closed: caller-supplied legacy identity headers never grant ownership',async()=>{
 const spoof={'oai-authenticated-user-id':'attacker','oai-authenticated-user-email':'owner@example.test'};
 const req=new Request(origin+'/api/super/overview',{headers:spoof});
 const env={DB:{},OWNER_EMAIL:'owner@example.test'};
 assert.equal(legacyIdentity(req,env),null);
 const result=await worker.fetch(req,env);
 assert.equal(result.status,401);
 assert.equal(result.headers.get('x-frame-options'),'DENY');
 assert.match(headers['Content-Security-Policy'],/frame-ancestors 'none'/);
 assert.equal(headers['Referrer-Policy'],'no-referrer');
});

test('account-wide login rate limit cannot be bypassed by changing IP address',async()=>{
 const repo=await testRepository();
 try{
  const env={DB:repo.DB},mail='rate-test@example.test';
  for(let i=1;i<=30;i++){
   await accountLimit(new Request(origin,{headers:{'cf-connecting-ip':'192.0.2.'+i}}),env,mail,'login');
  }
  await rejects(accountLimit(new Request(origin,{headers:{'cf-connecting-ip':'192.0.2.31'}}),env,mail,'login'),429);
  await accountLimit(new Request(origin,{headers:{'cf-connecting-ip':'192.0.2.31'}}),env,'another@example.test','login');
 }finally{await repo.close()}
});

test('Razorpay identifiers and signatures reject coercion and injection inputs',async()=>{
 assert.equal(isOrderId('order_123abc'),true);assert.equal(isPaymentId('pay_123abc'),true);
 for(const value of [null,{},['pay_1'],'pay_1/../../orders','pay_1?query=1','pay_1'.repeat(100)]){
  assert.equal(isPaymentId(value),false);
 }
 assert.equal(await sigValid('secret','text',['a'.repeat(64)]),false);
});

test('MongoDB config rejects insecure TLS options without exposing connection credentials',async()=>{
 const {readConfig}=await import('../server/config.mjs');
 const base={PUBLIC_ORIGIN:'https://clinic.example',OWNER_EMAIL:'admin@example.test',CONFIG_ENCRYPTION_KEY:'ab'.repeat(32),WEB_PUSH_VAPID_ENCRYPTED:'aa'.repeat(12)+':aa',MONGODB_DB:'clinicflow'};
 for(const option of ['tlsInsecure=true','tlsAllowInvalidCertificates=true','tlsAllowInvalidHostnames=true','sslValidate=false','%74lsInsecure=true']){
  assert.throws(()=>readConfig({...base,MONGODB_URI:'mongodb://localhost/?'+option}),/TLS certificate validation/);
 }
});
