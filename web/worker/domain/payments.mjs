import {DAY,enc,fail,fromHex,now} from '../core/security.mjs';
function paidExpiry(start,period){
 if(period==='monthly'||period==='yearly')return start+(period==='monthly'?30:365)*DAY;
 const date=new Date(start),day=date.getUTCDate();
 date.setUTCMonth(date.getUTCMonth()+parseInt(period,10),1);
 const last=new Date(Date.UTC(date.getUTCFullYear(),date.getUTCMonth()+1,0)).getUTCDate();
 return date.setUTCDate(Math.min(day,last));
}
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

async function rz(cfg,method,path,data){if(!cfg)throw fail(503,'Payments are not configured');const r=await fetch('https://api.razorpay.com/v1/'+path,{method,headers:{Authorization:'Basic '+btoa(cfg.keyId+':'+cfg.keySecret),'Content-Type':'application/json'},body:data?JSON.stringify(data):undefined,redirect:'error',signal:AbortSignal.timeout(18000)});if(!r.ok)throw fail(502,'Razorpay request failed. Check account configuration.');return r.json()}
async function sigValid(secret,text,signature){if(!secret||typeof signature!=='string'||!(/^[0-9a-f]{64}$/i.test(signature)))return false;const key=await crypto.subtle.importKey('raw',enc.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['verify']);return crypto.subtle.verify('HMAC',key,fromHex(signature),typeof text==='string'?enc.encode(text):text)}
async function settle(db,order,payment){if(payment.status!=='captured'||payment.order_id!==order.provider_order||payment.amount!==order.amount||payment.currency!=='INR'||payment.amount_refunded>0||!isPaymentId(payment.id))throw fail(409,'Captured payment could not be verified');return db.clinicTransaction(order.clinic_id,async tx=>{
 const current=await tx.findOne('orders',{id:order.id});if(!current)throw fail(404,'Order not found');if(current.status!=='Created')return current;
 const time=now();
 const prev=await tx.findOne('orders',{clinic_id:order.clinic_id,mode:order.mode,status:'Paid',expires_at:{$gt:time}},{expires_at:-1});
 await tx.update('orders',{id:order.id,status:'Created'},{$set:{status:'Paid',payment_id:payment.id,paid_at:time,expires_at:paidExpiry(Math.max(time,prev?.expires_at||0),order.period)}});
 return tx.findOne('orders',{id:order.id});
})}

const isPaymentId=v=>typeof v==='string'&&/^pay_[A-Za-z0-9]{1,80}$/.test(v);
const isOrderId=v=>typeof v==='string'&&/^order_[A-Za-z0-9]{1,80}$/.test(v);

export {paymentConfigStatus,config,rz,sigValid,settle,isPaymentId,isOrderId};
