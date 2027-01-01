const DAY=86400000;
const enc=new TextEncoder(),dec=new TextDecoder();
const fail=(status,message)=>Object.assign(new Error(message),{status});
const found=(r)=>!!r.matchedCount;
const uuid=()=>crypto.randomUUID();
const now=()=>Date.now();
const isoDay=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
const email=v=>typeof v==='string'?v.trim().toLowerCase():'';
function clean(v,max=80){if(typeof v!=='string'||!v.trim()||v.trim().length>max)throw fail(400,'Invalid text field');return v.trim()}
function isEmail(v){return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)&&v.length<=160}
// Bound bytes before parsing; a malformed or oversized body cannot reach MongoDB.
async function readBytes(req,max=20000){
 const declared=req.headers.get('content-length');
 if(declared!==null&&(!/^\d+$/.test(declared)||Number(declared)>max))throw fail(413,'Request too large');
 if(!req.body)return new Uint8Array();
 const reader=req.body.getReader(),chunks=[];let size=0;
 try{for(;;){const {value,done}=await reader.read();if(done)break;size+=value.byteLength;if(size>max){await reader.cancel();throw fail(413,'Request too large')}chunks.push(value)}}
 finally{reader.releaseLock()}
 const result=new Uint8Array(size);let offset=0;for(const chunk of chunks){result.set(chunk,offset);offset+=chunk.length}return result;
}
function parseObject(bytes){
 try{const parsed=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
 if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))throw Error('Expected object');
 // Reject dangerous keys at every depth; application query operators are constructed server-side.
 const stack=[parsed];let visited=0;
 while(stack.length){const value=stack.pop();for(const [key,child] of Object.entries(value)){if(++visited>5000||key==='__proto__'||key==='prototype'||key==='constructor'||key.startsWith('$')||key.includes('.'))throw Error('Invalid field');if(child&&typeof child==='object')stack.push(child)}}
 return parsed}catch{throw fail(400,'Invalid JSON object')}
}
async function body(req){const type=(req.headers.get('content-type')||'').split(';')[0].trim().toLowerCase();if(type!=='application/json')throw fail(415,'JSON required');return parseObject(await readBytes(req))}
function sameOrigin(req){if(['POST','PATCH','DELETE'].includes(req.method)){const o=req.headers.get('origin');if(!o||o!==new URL(req.url).origin)throw fail(403,'Invalid origin')}}
async function limited(db,key,max,window){const n=now(),bucket=Math.floor(n/window),k=key+':'+bucket,expiry=(bucket+1)*window;try{await db.update('rate_buckets',{key:k},{$inc:{count:1},$setOnInsert:{expires_at:expiry,expiresAt:new Date(expiry)}},{upsert:true})}catch(e){if(e.code!==11000)throw e;await db.update('rate_buckets',{key:k},{$inc:{count:1}})}const row=await db.findOne('rate_buckets',{key:k});if(row.count>max)throw fail(429,'Too many requests. Try again shortly.')}
async function hash(s){return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',enc.encode(s)))).map(i=>i.toString(16).padStart(2,'0')).join('')}
const hex=b=>Array.from(new Uint8Array(b)).map(x=>x.toString(16).padStart(2,'0')).join('');
const fromHex=s=>Uint8Array.from(s.match(/.{1,2}/g)||[],x=>parseInt(x,16));
const headers={'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','X-Frame-Options':'DENY','Permissions-Policy':'camera=(),microphone=(),geolocation=()','Content-Security-Policy':"default-src 'self'; script-src 'self' https://checkout.razorpay.com; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; connect-src 'self' https://*.razorpay.com https://*.razorpay.in; frame-src https://*.razorpay.com https://*.razorpay.in; font-src 'self' data:; object-src 'none'; frame-ancestors 'none'; base-uri 'self'; form-action 'self' https://*.razorpay.com"};
const json=(v,status=200)=>new Response(JSON.stringify(v),{status,headers:{...headers,'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'}});

export {DAY,enc,dec,fail,found,uuid,now,isoDay,email,clean,isEmail,readBytes,parseObject,body,sameOrigin,limited,hash,hex,fromHex,headers,json};
