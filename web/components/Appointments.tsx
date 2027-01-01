'use client';
import {useEffect,useRef,useState} from 'react';
import {api,post,patch,Button,Badge,Form,Heading,Icon,ui} from './common';
import {refreshQueue} from './live';
import type {Clinic,Lang} from './types';
import type {Notify} from './common';

type Appointment={id:string;date:string;time:string;minutes:number;status:'Confirmed'|'Checked in'|'Cancelled';name?:string;tokenId:string;tokenNumber:number};
type Schedule={enabled:boolean;start:string;end:string;minutes:number;weekdays:number[]};
type Availability={enabled:boolean;days:{date:string;slots:string[]}[]};
type StaffAppointments={schedule:Schedule;dates:string[];appointments:Appointment[]};
const label=(s:string,lang:Lang)=>ui(s,lang);
const dateText=(date:string,lang:Lang)=>new Date(date+'T00:00:00+05:30').toLocaleDateString(lang==='gu'?'gu-IN':lang==='hi'?'hi-IN':'en-IN',{weekday:'short',day:'numeric',month:'short',timeZone:'Asia/Kolkata'});
const timeText=(time:string,lang:Lang)=>new Date('2000-01-01T'+time+':00+05:30').toLocaleTimeString(lang==='gu'?'gu-IN':lang==='hi'?'hi-IN':'en-IN',{hour:'numeric',minute:'2-digit',hour12:true,timeZone:'Asia/Kolkata'});
const message=(e:unknown)=>e instanceof Error?e.message:'Something went wrong. Try again.';

export function PatientAppointments({clinicId,lang,onTrack}:{clinicId:string;lang:Lang;onTrack:(id:string)=>void}){
 const t=(s:string)=>label(s,lang),base='/api/public/clinics/'+encodeURIComponent(clinicId)+'/appointments',key='tokencare-appointment:'+clinicId;
 const [open,setOpen]=useState(false),[availability,setAvailability]=useState<Availability|null>(null),[date,setDate]=useState(''),[time,setTime]=useState(''),[name,setName]=useState(''),[saved,setSaved]=useState<Appointment|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false),[loading,setLoading]=useState(false);
 const pending=useRef<{signature:string;id:string}|null>(null),working=useRef(false);
 const save=(a:Appointment|null)=>{setSaved(a);try{if(a)localStorage.setItem(key,JSON.stringify(a));else localStorage.removeItem(key)}catch{}};
 useEffect(()=>{try{const raw=localStorage.getItem(key);if(raw){const a=JSON.parse(raw) as Appointment;const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());if(a.id&&a.date>=today&&a.tokenNumber){setSaved(a);setOpen(true)}else localStorage.removeItem(key)}}catch{}},[key]);
 async function load(){setLoading(true);setError('');try{const r=await api<Availability>(base);setAvailability(r);setDate(old=>r.days.some(x=>x.date===old)?old:r.days[0]?.date||'');}catch(e){setError(message(e))}finally{setLoading(false)}}
 async function check(a:Appointment){const r=await api<{appointment:Appointment}>(base+'/'+a.date+'/'+a.id);save(r.appointment)}
 useEffect(()=>{if(open)void load()},[open,base]);
 useEffect(()=>{if(!open||!saved||saved.status!=='Confirmed')return;let stopped=false;const refresh=async()=>{if(document.hidden)return;try{const r=await api<{appointment:Appointment}>(base+'/'+saved.date+'/'+saved.id);if(!stopped)save(r.appointment)}catch{/* Keep the last confirmed receipt; manual refresh reports errors. */}};void refresh();const timer=setInterval(refresh,15000);return()=>{stopped=true;clearInterval(timer)}},[open,saved?.id,saved?.date,saved?.status,base]);
 const selected=availability?.days.find(x=>x.date===date);
 async function book(){if(working.current||!name.trim()||!date||!time)return;working.current=true;setBusy(true);setError('');const signature=JSON.stringify([date,time,name.trim()]);if(pending.current?.signature!==signature)pending.current={signature,id:crypto.randomUUID()};
 try{const r=await post<{appointment:Appointment}>(base,{date,time,name:name.trim(),requestId:pending.current.id});save(r.appointment);pending.current=null;setTime('');setName('');}
 catch(e){setError(message(e));try{setAvailability(await api<Availability>(base))}catch{}}
 finally{working.current=false;setBusy(false)}}
 async function cancel(){if(!saved||working.current)return;if(!window.confirm(t('Cancel this appointment?')))return;working.current=true;setBusy(true);setError('');try{const r=await api<{appointment:Appointment}>(base+'/'+saved.date+'/'+saved.id,{method:'DELETE'});save(r.appointment);await load()}catch(e){setError(message(e))}finally{working.current=false;setBusy(false)}}
 return <section className="card appointment-public">
 <div className="appointment-title"><span className="appointment-icon"><Icon name="history"/></span><div><h2>{t(saved?'My advance appointment':'Advance appointment')}</h2><p>{t('Reserve a time slot for the next two days.')}</p></div></div>
 {!open?<Button kind="secondary full-btn" icon="history" onClick={()=>setOpen(true)}>{t('Book advance appointment')}</Button>:<>
 {error&&<p role="alert" className="auth-error">{error}</p>}
 {saved?<div className="appointment-receipt"><Badge value={saved.status} lang={lang}/><span>{t('Your advance token')}</span><strong>#{saved.tokenNumber}</strong><b>{dateText(saved.date,lang)} · {timeText(saved.time,lang)}</b><p>{t(saved.status==='Confirmed'?'Show this token at reception on the appointment date. It joins the live queue after check-in.':saved.status==='Checked in'?'You are checked in. Track your live token.':'This appointment was cancelled.')}</p>
 {saved.status==='Checked in'&&<Button kind="green full-btn" onClick={()=>onTrack(saved.tokenId)}>{t('Track my token')}</Button>}
 {saved.status==='Confirmed'&&<><Button kind="secondary full-btn" disabled={busy} icon="refresh" onClick={()=>void check(saved).catch(e=>setError(message(e)))}>{t('Refresh status')}</Button><Button kind="ghost full-btn" disabled={busy} onClick={()=>void cancel()}>{t('Cancel appointment')}</Button></>}
 {saved.status!=='Confirmed'&&<Button kind="secondary full-btn" onClick={()=>{save(null);void load()}}>{t('Book another appointment')}</Button>}
 </div>:loading&&!availability?<p>{t('Loading slots…')}</p>:availability?.enabled?<form className="form appointment-form" onSubmit={e=>{e.preventDefault();void book()}}>
 <label>{t('Select date')}</label><div className="appointment-dates">{availability.days.map(day=><button type="button" key={day.date} className={date===day.date?'selected':''} aria-pressed={date===day.date} onClick={()=>{setDate(day.date);setTime('')}}>{dateText(day.date,lang)}<small>{day.slots.length} {t('slots')}</small></button>)}</div>
 <label>{t('Select time')}</label>{selected?.slots.length?<div className="appointment-slots">{selected.slots.map(slot=><button type="button" key={slot} className={time===slot?'selected':''} aria-pressed={time===slot} onClick={()=>setTime(slot)}>{timeText(slot,lang)}</button>)}</div>:<p>{t('No available slots for this date.')}</p>}
 <label>{t('Patient name')}<input value={name} onChange={e=>setName(e.target.value)} maxLength={50} required autoComplete="name"/></label>
 <Button type="submit" kind="green full-btn" disabled={busy||!name.trim()||!selected?.slots.includes(time)} icon="check">{t(busy?'Booking…':'Confirm appointment')}</Button>
 </form>:availability?<p>{t('Advance appointments are not enabled for this clinic yet.')}</p>:<Button kind="secondary full-btn" onClick={()=>void load()}>{t('Refresh slots')}</Button>}
 <Button kind="ghost full-btn" onClick={()=>setOpen(false)}>{t('Close appointment section')}</Button>
 </>}
 </section>
}

export function ClinicAppointments({clinic,lang,notify}:{clinic:Clinic;lang:Lang;notify:Notify}){
 const t=(s:string)=>label(s,lang),base='/api/clinic/'+encodeURIComponent(clinic.id)+'/appointments',owner=clinic.role==='clinic';
 const [data,setData]=useState<StaffAppointments|null>(null),[date,setDate]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false),[editing,setEditing]=useState(false);
 const seq=useRef(0),working=useRef(false);
 async function load(){const n=++seq.current;try{const r=await api<StaffAppointments>(base);if(n!==seq.current)return;setData(r);setDate(v=>r.dates.includes(v)?v:r.dates[0]);setError('')}catch(e){if(n===seq.current)setError(message(e))}}
 useEffect(()=>{void load();const timer=setInterval(()=>{if(!document.hidden)void load()},12000);return()=>{clearInterval(timer);seq.current++}},[base]);
 async function decision(a:Appointment,action:'check-in'|'cancel'){if(working.current)return;if(action==='cancel'&&!window.confirm(t('Cancel this appointment?')))return;working.current=true;setBusy(true);try{const r=await post<{appointment:Appointment}>(base+'/'+a.date+'/'+a.id+'/'+action,{});notify(action==='check-in'?t('Checked in')+' · #'+r.appointment.tokenNumber:t('Appointment cancelled'));refreshQueue();await load()}catch(e){setError(message(e))}finally{working.current=false;setBusy(false)}}
 const records=data?.appointments.filter(a=>a.date===date)||[];
 return <>
 <Heading title="Advance appointments" description="View scheduled patients and activate their reserved tokens when they arrive." lang={lang} action={<Button kind="secondary" icon="refresh" onClick={()=>void load()}>{t('Refresh')}</Button>}/>
 {error&&<p className="auth-error" role="alert">{error}</p>}
 {data&&<><section className="card appointment-config"><div className="row"><div><h2>{t('Appointment schedule')}</h2><p>{data.schedule.enabled?timeText(data.schedule.start,lang)+' – '+timeText(data.schedule.end,lang)+' · '+data.schedule.minutes+' min':t('Advance booking is disabled')}</p></div>{owner&&<Button kind="secondary" onClick={()=>setEditing(v=>!v)}>{t(editing?'Close':'Edit schedule')}</Button>}</div>
 {owner&&editing&&<Form submit={t('Save schedule')} onSubmit={async v=>{await patch(base+'/schedule',{enabled:v.enabled==='yes',start:v.start,end:v.end,minutes:Number(v.minutes),weekdays:Array.from({length:7},(_,i)=>i).filter(i=>v['day'+i]==='yes')});setEditing(false);notify(t('Appointment schedule saved'));await load()}}>
 <label className="appointment-check"><input type="checkbox" name="enabled" value="yes" defaultChecked={data.schedule.enabled}/>{t('Enable advance appointments')}</label><div className="fields"><label>{t('Opening time')}<input type="time" name="start" required defaultValue={data.schedule.start}/></label><label>{t('Closing time')}<input type="time" name="end" required defaultValue={data.schedule.end}/></label><label>{t('Slot duration')}<select name="minutes" defaultValue={data.schedule.minutes}>{[5,10,15,20,30,45,60].map(n=><option key={n} value={n}>{n} min</option>)}</select></label></div>
 <label>{t('Working days')}</label><div className="appointment-days">{['Sun','Mon','Tue','Wed','Thu','Fri','Sat'].map((d,i)=><label key={d}><input type="checkbox" name={'day'+i} value="yes" defaultChecked={data.schedule.weekdays.includes(i)}/>{t(d)}</label>)}</div><p className="notice">{t('Patients can book tomorrow or the day after tomorrow. Existing appointments are retained when the schedule changes.')}</p></Form>}
 </section>
 <div className="appointment-dates staff-dates">{data.dates.map((d,i)=><button key={d} className={date===d?'selected':''} aria-pressed={date===d} onClick={()=>setDate(d)}><strong>{i===0?t('Today'):dateText(d,lang)}</strong><small>{data.appointments.filter(x=>x.date===d&&x.status==='Confirmed').length} {t('confirmed')}</small></button>)}</div>
 <section className="card"><h2>{t('Appointment list')} · {records.length}</h2>{records.length===0?<p>{t('No appointments for this date.')}</p>:<div className="appointment-list">{records.map(a=><article className="appointment-row" key={a.id}><div className="appointment-slot-time"><b>{timeText(a.time,lang)}</b><small>{a.minutes} min</small></div><div className="appointment-person"><strong>{a.name}</strong><span>#{a.tokenNumber} · <Badge value={a.status} lang={lang}/></span></div>{a.status==='Confirmed'&&<div className="appointment-actions">{date===data.dates[0]&&<Button kind="green small" disabled={busy} onClick={()=>void decision(a,'check-in')}>{t('Check in')}</Button>}<Button kind="secondary small" disabled={busy} onClick={()=>void decision(a,'cancel')}>{t('Cancel')}</Button></div>}</article>)}</div>}</section>
 </>}
 </>
}
