'use client';
import {Skeleton} from './Loading';
import {useEffect,useState} from 'react';
import {api,patch,Form,Icon,ui,Button} from './common';
import type {Clinic,Lang,ClinicHours} from './types';
import type {Notify} from './common';

export function HoursFields({hours,lang,showAutoPause=false}:{hours:ClinicHours;lang:Lang;showAutoPause?:boolean}){
 const t=(s:string)=>ui(s,lang);
 const [hasBreak,setHasBreak]=useState(!!hours.breakStart);
 return <>
  <div className="fields">
   <label>{t('Opening time')}<input type="time" name="start" required defaultValue={hours.start}/></label>
   <label>{t('Closing time')}<input type="time" name="end" required defaultValue={hours.end}/></label>
  </div>
  <label className="appointment-check"><input type="checkbox" name="hasBreak" value="yes" checked={hasBreak} onChange={e=>setHasBreak(e.target.checked)}/>{t('Add a clinic break')}</label>
  {hasBreak&&<div className="fields">
   <label>{t('Break starts')}<input type="time" name="breakStart" required defaultValue={hours.breakStart||'13:00'}/></label>
   <label>{t('Break ends')}<input type="time" name="breakEnd" required defaultValue={hours.breakEnd||'14:00'}/></label>
  </div>}
  <label>{t('Working days')}</label>
  <div className="appointment-days">{['Sun','Mon','Tue','Wed','Thu','Fri','Sat'].map((d,i)=><label key={d}><input type="checkbox" name={'day'+i} value="yes" defaultChecked={hours.weekdays.includes(i)}/>{t(d)}</label>)}</div>
  {showAutoPause&&<div className="hours-pause"><label className="appointment-check"><input type="checkbox" name="autoPause" value="yes" defaultChecked={hours.autoPause}/>{t('Automatically pause QR tokens when clinic is closed')}</label><p>{t('Patients can generate tokens during breaks, track existing tokens and book future appointments. Staff can continue managing the queue.')}</p></div>}
 </>
}
export const readHours=(v:Record<string,string>,autoPause:boolean):ClinicHours=>({start:v.start,end:v.end,breakStart:v.hasBreak==='yes'?v.breakStart:null,breakEnd:v.hasBreak==='yes'?v.breakEnd:null,weekdays:Array.from({length:7},(_,i)=>i).filter(i=>v['day'+i]==='yes'),autoPause});

export function ClinicSettings({clinic,lang,notify,onSaved}:{clinic:Clinic;lang:Lang;notify:Notify;onSaved:()=>Promise<void>}){
 const t=(s:string)=>ui(s,lang),base='/api/clinic/'+encodeURIComponent(clinic.id)+'/settings';
 const [hours,setHours]=useState<ClinicHours|null>(null),[error,setError]=useState(''),[version,setVersion]=useState(0);
 async function load(){try{setError('');const r=await api<{hours:ClinicHours;configured:boolean}>(base);setHours({...r.hours,autoPause:r.configured?r.hours.autoPause:true})}catch(e){setError(e instanceof Error?e.message:'Unable to load settings')}}
 useEffect(()=>{void load()},[base]);
 if(!hours)return <section className="card">{error?<><p role="alert">{error}</p><Button kind="secondary" onClick={()=>void load()}>{t('Refresh')}</Button></>:<Skeleton lang={lang}/>}</section>;
 return <section className="card clinic-hours-card">
  <Form key={version} submit={t('Save settings')} onSubmit={async v=>{const h=readHours(v,v.autoPause==='yes');await patch(base,{name:v.name,doctor:v.doctor,duration:clinic.duration,hours:h});setHours(h);setVersion(n=>n+1);notify(t('Settings saved'));await onSaved()}}>
   <div className="fields"><label>{t('Clinic name')}<input name="name" required maxLength={80} defaultValue={clinic.name}/></label><label>{t('Doctor name')}<input name="doctor" required maxLength={80} defaultValue={clinic.doctor}/></label></div>
   <div className="hours-heading"><Icon name="history"/><h2>{t('Clinic hours')}</h2><span>IST</span></div>
   <HoursFields hours={hours} lang={lang} showAutoPause/>
   <p className="notice">{t('Advance appointment slots follow these hours and exclude the break. Existing appointments are retained.')}</p>
  </Form>
 </section>
}
