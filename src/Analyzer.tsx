import { useMemo, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { parseShareLink, type Profile } from './profiles';
import { ScanSearch, Play, Plus, CheckCircle2, XCircle, Zap, ArrowLeft } from 'lucide-react';

type Result = { profile: Profile; latency: number | null; status: 'pending'|'online'|'offline'; error?: string };
export default function Analyzer({onImport}:{onImport:(items:Profile[])=>Promise<void>}) {
 const [input,setInput]=useState('');
 const [results,setResults]=useState<Result[]>([]);
 const [running,setRunning]=useState(false);
 const [selected,setSelected]=useState<string[]>([]);
 const [message,setMessage]=useState('Paste proxy share links below, one per line. VMess Base64 links are supported.');
 const [filter,setFilter]=useState<'all'|'online'|'offline'>('all');
 const scan=async()=>{
  const lines=input.split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
  if(!lines.length){setMessage('Paste at least one proxy share link.');return;}
  const parsed:Result[]=[];const seen=new Set<string>();
  for(const line of lines){try{const p=parseShareLink(line);const key=p.protocol+'|'+p.server.toLowerCase()+'|'+p.port;if(!seen.has(key)){seen.add(key);parsed.push({profile:p,latency:null,status:'pending'});}}catch(e){parsed.push({profile:{id:crypto.randomUUID(),name:'Invalid configuration',protocol:'INVALID',server:'—',port:0,outbound:{}},latency:null,status:'offline',error:String(e)});}}
  setResults(parsed);setSelected([]);setRunning(true);setMessage('Testing '+parsed.filter(x=>x.profile.protocol!=='INVALID').length+' unique server endpoints using TCP connection checks…');
  const updated=[...parsed];
  for(let i=0;i<updated.length;i++){const r=updated[i];if(r.profile.protocol==='INVALID')continue;try{const ms=await invoke<number>('probe_server',{server:r.profile.server,port:r.profile.port});updated[i]={...r,latency:ms,status:'online'};}catch(e){updated[i]={...r,status:'offline',error:String(e)};}setResults([...updated]);}
  setRunning(false);setMessage('Scan complete. TCP reachability is not a guarantee that proxy authentication or the tunnel will work.');
 };
 const visible=useMemo(()=>results.filter(r=>filter==='all'||(filter==='online'?r.status==='online':r.status==='offline')),[results,filter]);
 const usable=results.filter(r=>r.status==='online'&&r.profile.protocol!=='INVALID');
 const add=async(items:Result[])=>{await onImport(items.map(x=>x.profile));};
 return <div className="analyzer-workspace">
  <section className="glass content-panel"><div className="panel-title"><div><span className="eyebrow">ELIO CONNECT · NATIVE WORKSPACE</span><h2>Analyze and use servers</h2><p>Import links, test endpoints, then add selected working servers directly to your Profiles.</p></div><span className="soft-chip">{results.length} RESULTS</span></div>
   <label className="field-label" htmlFor="analyzer-input">PROXY CONFIGURATIONS · ONE LINK PER LINE</label>
   <textarea id="analyzer-input" rows={8} value={input} onChange={e=>setInput(e.target.value)} placeholder={'vless://…\nvmess://…\ntrojan://…\nss://…'} />
   <div className="analyzer-actions"><button className="primary" onClick={()=>void scan()} disabled={running||!input.trim()}><ScanSearch size={16}/>{running?'Scanning…':'Analyze & test servers'}</button><button className="ghost" onClick={()=>{setInput('');setResults([]);setSelected([]);setMessage('Ready for a new scan.')}} disabled={running}>Clear</button></div>
   <p className="status-message">{message}</p>
  </section>
  {results.length>0&&<section className="glass content-panel"><div className="panel-title"><div><span className="eyebrow">SCAN RESULTS</span><h2>{usable.length} reachable · {results.filter(x=>x.status==='offline').length} unavailable/invalid</h2></div><div className="analyzer-actions"><button className="ghost" onClick={()=>setSelected(usable.map(x=>x.profile.id))} disabled={!usable.length}>Select reachable</button><button className="primary" onClick={()=>void add(usable)} disabled={!usable.length}><Plus size={16}/>Add all reachable</button></div></div>
   <div className="analyzer-filter"><button className={filter==='all'?'active':''} onClick={()=>setFilter('all')}>All</button><button className={filter==='online'?'active':''} onClick={()=>setFilter('online')}>Reachable</button><button className={filter==='offline'?'active':''} onClick={()=>setFilter('offline')}>Unavailable</button><span>{selected.length} selected</span><button className="primary" disabled={!selected.length} onClick={()=>void add(results.filter(x=>selected.includes(x.profile.id)&&x.status==='online'))}><Plus size={15}/>Add selected to ELIO Connect</button></div>
   <div className="analyzer-results">{visible.map((r,i)=><label className="analyzer-result" key={r.profile.id}><input type="checkbox" checked={selected.includes(r.profile.id)} disabled={r.status!=='online'} onChange={e=>setSelected(s=>e.target.checked?[...s,r.profile.id]:s.filter(x=>x!==r.profile.id))}/><span className={r.status==='online'?'online-dot':'idle-dot'}/><div className="analyzer-server"><b>{r.profile.name}</b><code>{r.profile.server}:{r.profile.port}</code><small>{r.profile.protocol}{r.error?' · '+r.error:''}</small></div><strong>{r.status==='online'?(r.latency+' ms'):r.status==='pending'?'Testing…':'Unavailable'}</strong>{r.status==='online'?<CheckCircle2 size={17}/>:<XCircle size={17}/>}</label>)}</div>
   <p className="metric-hint">TCP test only checks whether the endpoint accepts a connection. A reachable endpoint may still fail TLS, credentials, protocol negotiation, or sing-box routing.</p>
  </section>}
 </div>;
}
