import {readFileSync,writeFileSync,mkdirSync,rmSync,readdirSync,existsSync,cpSync} from 'node:fs';
import {extname,join,relative} from 'node:path';
import {createHash} from 'node:crypto';
const assets={},types={},hashes={},binary={};
const mime={'.html':'text/html','.css':'text/css','.js':'text/javascript','.txt':'text/plain','.json':'application/json','.png':'image/png','.svg':'image/svg+xml','.woff2':'font/woff2','.ico':'image/x-icon','.webmanifest':'application/manifest+json','.map':'application/json','.jpg':'image/jpeg','.webp':'image/webp','.mp3':'audio/mpeg'};
function add(name,path){
 const data=readFileSync(path),ext=extname(name),type=mime[ext]||'application/octet-stream'; types[name]=type;
 if(type.startsWith('text/')||type==='application/json'||type==='image/svg+xml'||type==='application/manifest+json')assets[name]=data.toString('utf8');
 else {assets[name]=data.toString('base64');binary[name]=true}
 if(ext==='.html') hashes[name]=[...assets[name].matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)].filter(m=>!(/\bsrc\s*=/i.test(m[1]))&&m[2]).map(m=>"'sha256-"+createHash('sha256').update(m[2]).digest('base64')+"'");
}
function walk(dir){for(const entry of readdirSync(dir,{withFileTypes:true})){const path=join(dir,entry.name);if(entry.isDirectory())walk(path);else add(relative('out',path).replaceAll('\\','/'),path)}}
walk('out');
for(const file of ['qr.js','qr-license.txt','sw.js','icon-192.png','icon-512.png'])add(file,'worker/web/'+file);
const output=process.argv.includes('--test')?'dist-test':'dist';
rmSync(output,{recursive:true,force:true});mkdirSync(output+'/server',{recursive:true});
writeFileSync(output+'/server/index.js','const TRUST_SITES_IDENTITY='+JSON.stringify(process.argv.includes('--test'))+';\nconst ASSETS='+JSON.stringify(assets)+';\nconst ASSET_TYPES='+JSON.stringify(types)+';\nconst HTML_HASHES='+JSON.stringify(hashes)+';\nconst ASSET_BINARY='+JSON.stringify(binary)+';\n'+readFileSync('worker/api.mjs','utf8'));


for(const dir of ['core','domain'])cpSync('worker/'+dir,output+'/server/'+dir,{recursive:true});
