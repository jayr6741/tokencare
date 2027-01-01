'use client';
import {useEffect,useState,useCallback,useRef} from 'react';
import {api,Button} from './common';
import {AppLoader} from './Loading';
import Patient from './Patient';
import Auth from './Auth';
import Workspace from './Workspace';
import type {Session} from './types';

export default function ClinicFlow(){
 const [route,setRoute]=useState<{path:string;clinicId:string|null;owner:boolean;auth:boolean}|null>(null);
 const [session,setSession]=useState<Session|null>(null),[loading,setLoading]=useState(true),[error,setError]=useState(''),[toast,setToast]=useState('');
 const timer=useRef<ReturnType<typeof setTimeout>|null>(null);
 const notify=useCallback((message:string)=>{setToast(message);if(timer.current)clearTimeout(timer.current);timer.current=setTimeout(()=>setToast(''),4500)},[]);
 useEffect(()=>{
  const path=location.pathname.replace(/\/+$/,'')||'/',search=new URLSearchParams(location.search);
  const clinicId=path.match(/^\/book\/([\w-]+)$/)?.[1]||(search.get('portal')==='patient'?search.get('clinic'):null);
  const owner=path==='/super-admin'||search.get('next')==='/super-admin',auth=['/login','/register','/setup-account'].includes(path);
  setRoute({path,clinicId,owner,auth});
  if(clinicId||auth){setLoading(false);return}
  let live=true;
  api<Session>('/api/me').then(s=>{if(!live)return;if(s.user&&s.user.super!==(path==='/super-admin')){location.replace(s.user.super?'/super-admin':'/dashboard');return}setSession(s)}).catch(e=>{if(live)setError(e.message)}).finally(()=>{if(live)setLoading(false)});
  return ()=>{live=false};
 },[]);
 useEffect(()=>()=>{if(timer.current)clearTimeout(timer.current)},[]);
 return <div id="app" className="min-w-0">
  {!route||loading?<AppLoader/>:route.clinicId?<Patient clinicId={route.clinicId} notify={notify}/>:error?<main className="loading"><p role="alert">{error}</p><Button onClick={()=>location.reload()}>Try again</Button></main>:route.auth||!session?.user?<Auth path={route.path} owner={route.owner}/>:<Workspace initial={session} superRoute={route.path==='/super-admin'} notify={notify}/>}
  <div id="toast" role="status" className={toast?'show':''}>{toast}</div>
 </div>
}
