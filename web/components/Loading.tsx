import type {Lang} from './types';

const labels = {
 en: 'Loading content',
 hi: 'जानकारी लोड हो रही है',
 gu: 'માહિતી લોડ થઈ રહી છે',
};
export function Spinner(){return <span className="tc-spinner" aria-hidden="true"/>}
export function AppLoader(){return <main className="tc-app-loader" role="status" aria-label="Loading TokenCare">
 <div className="tc-loader-brand" aria-hidden="true"><div className="tc-loader-orbit"/><span className="tc-loader-logo">✚</span></div>
 <strong>TokenCare</strong><div className="tc-loader-track" aria-hidden="true"><span/></div>
 </main>}
type Variant='workspace'|'patient'|'form'|'slots'|'qr'|'appointments';
export function Skeleton({variant='form',lang='en',label}:{variant?:Variant;lang?:Lang;label?:string}){
 const line=(width:string,extra='')=><div className={'tc-skeleton-line '+extra} style={{width}}/>;
 const card=(key:number)=><div className="tc-skeleton-card" key={key}>{line('48%')}{line('35%','tc-skeleton-value')}{line('64%')}</div>;
 return <div className={'tc-skeleton tc-skeleton-'+variant} role="status" aria-label={label||labels[lang]} aria-busy="true">
 <div className="tc-skeleton-content" aria-hidden="true">
 {variant==='workspace'?<><div className="tc-skeleton-title">{line('44%','tc-skeleton-heading')}{line('65%')}</div><div className="tc-skeleton-metrics">{[0,1,2].map(card)}</div><div className="tc-skeleton-panels"><div className="tc-skeleton-card tc-skeleton-queue"><div className="tc-skeleton-circle"/>{line('45%')}{line('100%','tc-skeleton-field')}{line('100%','tc-skeleton-field')}</div><div className="tc-skeleton-card">{line('45%','tc-skeleton-heading')}{[0,1,2].map(i=><div className="tc-skeleton-row" key={i}>{line('22%')}{line('52%')}</div>)}</div></div></>
 :variant==='patient'?<><div className="tc-skeleton-title">{line('54%','tc-skeleton-heading')}{line('69%')}</div><div className="tc-skeleton-card tc-skeleton-queue">{line('40%')}<div className="tc-skeleton-circle"/>{line('56%')}</div><div className="tc-skeleton-card">{line('61%','tc-skeleton-heading')}{line('80%')}{line('100%','tc-skeleton-field')}</div></>
 :variant==='qr'?<div className="tc-skeleton-qr-box"><div className="tc-skeleton-qr-inner"><Spinner/></div></div>
 :variant==='slots'?<>{line('35%')}<div className="tc-skeleton-slots">{[0,1,2,3,4,5].map(i=><div key={i} className="tc-skeleton-line tc-skeleton-field"/>)}</div>{line('38%')}{line('100%','tc-skeleton-field')}</>
 :variant==='appointments'?<><div className="tc-skeleton-card">{line('46%','tc-skeleton-heading')}{line('70%')}{line('100%','tc-skeleton-field')}</div><div className="tc-skeleton-card">{[0,1,2].map(i=><div className="tc-skeleton-row" key={i}>{line('25%')}{line('65%')}</div>)}</div></>
 :<>{line('30%')}{line('100%','tc-skeleton-field')}{line('38%')}{line('100%','tc-skeleton-field')}{line('100%','tc-skeleton-field')}</>}
 </div></div>
}
