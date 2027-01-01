const required=(env,name)=>{const v=env[name];if(typeof v!=='string'||!v.trim())throw Error(name+' is required');return v.trim()};
export function readConfig(env=process.env,{allowLocalHttp=false}={}){
 const PORT=Number(env.PORT||3000);
 if(!Number.isInteger(PORT)||PORT<1||PORT>65535)throw Error('PORT is invalid');
 let origin;
 try{origin=new URL(required(env,'PUBLIC_ORIGIN'))}catch{throw Error('PUBLIC_ORIGIN must be a valid website origin, e.g. http://localhost:3000 for npm run dev or https://your-domain.com for production')}
 const localDev=allowLocalHttp&&env.NODE_ENV!=='production'&&!env.VERCEL&&origin.protocol==='http:'&&['localhost','127.0.0.1'].includes(origin.hostname);
 if((origin.protocol!=='https:'&&!localDev)||origin.username||origin.password||origin.search||origin.hash||!['','/'].includes(origin.pathname)||origin.hostname==='your_domain')throw Error('PUBLIC_ORIGIN must be your HTTPS website origin (HTTP localhost is allowed only with npm run dev and local initialization)');
 if(localDev&&Number(origin.port||80)!==PORT)throw Error('Local PUBLIC_ORIGIN port must match PORT');
 const OWNER_EMAIL=required(env,'OWNER_EMAIL').toLowerCase();
 if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(OWNER_EMAIL)||OWNER_EMAIL.length>160)throw Error('OWNER_EMAIL must be a valid email address');
 const CONFIG_ENCRYPTION_KEY=required(env,'CONFIG_ENCRYPTION_KEY');
 if(!/^[a-f0-9]{64}$/i.test(CONFIG_ENCRYPTION_KEY))throw Error('CONFIG_ENCRYPTION_KEY must be 64 hex characters');
 const WEB_PUSH_VAPID_ENCRYPTED=required(env,'WEB_PUSH_VAPID_ENCRYPTED');
 if(!/^[a-f0-9]{24}:[a-f0-9]+$/i.test(WEB_PUSH_VAPID_ENCRYPTED))throw Error('WEB_PUSH_VAPID_ENCRYPTED is invalid');
 const paymentKeys=['RAZORPAY_KEY_ID','RAZORPAY_KEY_SECRET','RAZORPAY_WEBHOOK_SECRET'];
 const entries=Object.fromEntries(paymentKeys.map(k=>[k,(env[k]||'').trim()]));
 const set=Object.values(entries).filter(Boolean).length;
 if(set&&set!==3)throw Error('Configure all three Razorpay values, or leave all three blank');
 const MONGODB_URI=required(env,'MONGODB_URI'),MONGODB_DB=(env.MONGODB_DB||'clinicflow').trim();
 if(!/^mongodb(\+srv)?:\/\//.test(MONGODB_URI)||!/^[-a-zA-Z0-9_]{1,60}$/.test(MONGODB_DB))throw Error('Invalid MongoDB configuration');
 {const query=new URLSearchParams(MONGODB_URI.split('?')[1]||'');for(const [key,val] of query){if((/^tls(?:Insecure|AllowInvalidCertificates|AllowInvalidHostnames)$/i.test(key)&&/^(true|1)$/i.test(val))||(/^sslValidate$/i.test(key)&&/^(false|0)$/i.test(val)))throw Error('MongoDB TLS certificate validation must not be disabled')}}
 return {origin:origin.origin,PORT,MONGODB_URI,MONGODB_DB,localDev,workerEnv:{OWNER_EMAIL,CONFIG_ENCRYPTION_KEY,WEB_PUSH_VAPID_ENCRYPTED,...entries,...(localDev?{LOCAL_DEV_HTTP:true}:{})}};
}
