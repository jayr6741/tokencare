import mongoose from 'mongoose';
const S=mongoose.Schema;
const str=(required=true,extra={})=>({type:String,required,...extra});
const num=(required=true,extra={})=>({type:Number,required,...extra});
const nullableStr={type:String,default:null};
const nullableNum={type:Number,default:null};
const status=(values,def)=>str(true,{enum:values,default:def});
const schema=(fields,indexes)=>({fields,indexes});
const unique=(key,extra={})=>[key,{unique:true,...extra}];
const plain=(key)=>[key,{}];
export const definitions={
 clinics:schema({id:str(),name:str(),doctor:str(),timing:str(true,{default:'10:00 AM – 1:00 PM'}),duration:num(true,{default:7}),timezone:str(true,{default:'Asia/Kolkata'}),schedule_hours:nullableStr,status:status(['Active','Suspended'],'Active'),created_at:num(),revision:num(true,{default:0})},[unique({id:1})]),
 members:schema({clinic_id:str(),email:str(),user_id:nullableStr,role:status(['clinic','reception'],'reception'),created_at:num()},[unique({clinic_id:1,email:1}),plain({email:1,user_id:1})]),
 plans:schema({id:str(),name:str(),price:num(),description:str(),enabled:num(true,{default:1}),created_at:num()},[unique({id:1})]),
 orders:schema({id:str(),provider_order:str(),clinic_id:str(),plan_id:str(),plan_name:str(),period:status(['monthly','yearly','3 months','6 months','12 months']),mode:status(['test','live']),amount:num(),status:status(['Created','Paid','Refunded'],'Created'),payment_id:nullableStr,created_at:num(),paid_at:nullableNum,expires_at:nullableNum},[unique({id:1}),unique({provider_order:1}),unique({payment_id:1},{partialFilterExpression:{payment_id:{$type:'string'}}}),plain({clinic_id:1,mode:1,status:1,expires_at:-1})]),
 tokens:schema({id:str(),clinic_id:str(),day:str(),number:num(),visitor_key:str(),alias:str(true,{default:'Walk-in visitor'}),status:status(['Reserved','Waiting','Serving','Missed','Completed','Cancelled'],'Waiting'),active: {type:Boolean,default:true},created_at:num(),queue_order:nullableNum,called_at:nullableNum,completed_at:nullableNum},[unique({id:1}),unique({clinic_id:1,day:1,number:1}),unique({clinic_id:1,day:1,visitor_key:1},{partialFilterExpression:{active:true}}),unique({clinic_id:1,day:1,status:1},{partialFilterExpression:{status:'Serving'}}),plain({clinic_id:1,day:1,status:1,number:1})]),
 platform_settings:schema({key:str(),value:str(),updated_at:num()},[unique({key:1})]),
 rate_buckets:schema({key:str(),count:num(),expires_at:num(),expiresAt:{type:Date,required:true}},[unique({key:1}),[{expiresAt:1},{expireAfterSeconds:0}]]),
 audit:schema({id:str(),actor:nullableStr,clinic_id:nullableStr,action:str(),detail:{type:String,default:''},created_at:num()},[unique({id:1}),plain({clinic_id:1,created_at:-1})]),
 clinic_trials:schema({clinic_id:str(),granted_at:num(),expires_at:num(),revoked_at:nullableNum,updated_at:num(),extension_request_id:nullableStr,extension_status:{type:String,enum:[null,"Pending","Approved","Rejected"],default:null},extension_reason:nullableStr,extension_requested_at:nullableNum,extension_decided_at:nullableNum,extension_days:nullableNum},[unique({clinic_id:1})]),
 accounts:schema({trial_days:num(false),email:str(),principal_id:str(),salt:str(),password_hash:str(),legacy_verified:num(true,{default:0}),created_at:num()},[unique({email:1}),unique({principal_id:1})]),
 account_sessions:schema({token_hash:str(),email:str(),expires_at:num(),created_at:num(),expiresAt:{type:Date,required:true}},[unique({token_hash:1}),[{expiresAt:1},{expireAfterSeconds:0}]]),
 staff_invites:schema({clinic_id:str(),email:str(),code_hash:str(),expires_at:num(),created_at:num()},[unique({clinic_id:1,email:1}),unique({code_hash:1})]),
 patient_push:schema({token_id:str(),endpoint_hash:str(),encrypted_subscription:str(),language:status(['en','hi','gu'],'en'),created_at:num(),last_attempt_at:nullableNum,sent_at:nullableNum,delivery_turn:nullableNum},[unique({token_id:1,endpoint_hash:1}),plain({created_at:1})])
};
export function createModels(conn){
 return Object.fromEntries(Object.entries(definitions).map(([name,{fields,indexes}])=>{
  const s=new S(fields,{collection:name,versionKey:false,strict:'throw',autoCreate:false,autoIndex:false});
  for(const [key,opts] of indexes)s.index(key,opts);
  return [name,conn.model(name,s)];
 }));
}
