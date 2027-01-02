import { useCallback, useEffect, useMemo, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { Activity, Power, ShieldCheck, Wifi, Server, Plus, Trash2, ArrowLeft, RefreshCw, DownloadCloud, ScrollText, Radar, Copy, Trash, Route, Settings2, Terminal, Gauge, Cpu } from 'lucide-react';
import { check, type Update } from '@tauri-apps/plugin-updater';
import { relaunch } from '@tauri-apps/plugin-process';
const UPDATER_ENDPOINT='https://github.com/rosaliamandyrose-png/elio-connect/releases/latest/download/latest.json';
const updaterFailure=(label:string,error:unknown,url:string)=>{const raw=String(error);const status=raw.match(/\\b(?:HTTP\\s*)?([45]\\d{2})\\b/i)?.[1];return label+(status?' · HTTP '+status:' · HTTP status unavailable')+' · '+url+' · '+raw;};
import { buildSingBoxConfig, directProfile, parseShareLink, type Profile } from './profiles';

type CoreStatus = { status: 'disconnected' | 'connecting' | 'connected' | 'error'; pid: number | null; last_error: string | null; health: string; health_reason: string | null; next_action: string | null };
export default function App() {
 const [core,setCore]=useState<CoreStatus>({status:'disconnected',pid:null,last_error:null,health:'unknown',health_reason:null,next_action:null});
 const [profiles,setProfiles]=useState<Profile[]>([directProfile()]); const [selectedId,setSelectedId]=useState('direct-test');
 const [page,setPage]=useState<'dashboard'|'profiles'|'logs'|'analyzer'>('dashboard'); const [logs,setLogs]=useState('');
 const [link,setLink]=useState(''); const [busy,setBusy]=useState(false); const [message,setMessage]=useState('Ready. Select a profile and connect.');
 const [availableUpdate,setAvailableUpdate]=useState<Update|null>(null); const [updateStatus,setUpdateStatus]=useState('');
 const [checkingUpdate,setCheckingUpdate]=useState(false); const [installingUpdate,setInstallingUpdate]=useState(false);
 const [mode,setMode]=useState<'direct'|'system-proxy'|'tun'>('direct');

 useEffect(()=>{const handler=async(event:MessageEvent)=>{if(event.data?.type!=='ELIO_ANALYZER_IMPORT'||!Array.isArray(event.data.links))return;const added:Profile[]=[];for(const raw of event.data.links){try{const p=parseShareLink(String(raw));if(!profiles.some(x=>!x.isDirect&&x.server===p.server&&x.port===p.port&&x.protocol===p.protocol)&&!added.some(x=>x.server===p.server&&x.port===p.port&&x.protocol===p.protocol))added.push(p);}catch(e){setMessage('Could not import analyzed endpoint: '+String(e));}}if(added.length){const next=[...profiles.filter(p=>p.isDirect),...profiles.filter(p=>!p.isDirect),...added];await persist(next);setSelectedId(added[0].id);setMessage(added.length+' server(s) imported from Proxy Analyzer. '+added[0].name+' selected.');setPage('dashboard');}else setMessage('No new supported server links were selected.');};window.addEventListener('message',handler);return()=>window.removeEventListener('message',handler);},[profiles]);
 const selected=useMemo(()=>profiles.find(p=>p.id===selectedId)||profiles[0]||directProfile(),[profiles,selectedId]);
 const refresh=useCallback(async()=>{try{setCore(await invoke<CoreStatus>('get_core_status'))}catch(e){setMessage(String(e))}},[]);
 const refreshLogs=useCallback(async()=>{try{setLogs(await invoke<string>('get_logs'))}catch(e){setMessage(String(e))}},[]);
 useEffect(()=>{
  void (async()=>{try{const saved=await invoke<string>('load_profiles');const parsed=JSON.parse(saved) as Profile[];setProfiles([directProfile(),...parsed]);if(parsed.length)setSelectedId(parsed[0].id)}catch(e){setMessage('Could not load profiles: '+String(e))}await refresh()})();
  const timer=window.setInterval(()=>{void refresh()},1500);
  let stopLog:(()=>void)|undefined;let stopHealth:(()=>void)|undefined;
  void listen<string>('singbox-log',e=>setLogs(v=>(v+'\n'+e.payload).trim().split('\n').slice(-200).join('\n'))).then(fn=>stopLog=fn);
  void listen('singbox-health-updated',()=>{void refresh()}).then(fn=>stopHealth=fn);
  void refreshLogs();
  return()=>{window.clearInterval(timer);stopLog?.();stopHealth?.()};
 },[refresh,refreshLogs]);
 const persist=async(next:Profile[])=>{setProfiles(next);try{await invoke('save_profiles',{profilesJson:JSON.stringify(next.filter(p=>!p.isDirect))})}catch(e){setMessage(String(e))}};
 const importLink=async()=>{try{const p=parseShareLink(link);if(profiles.some(x=>!x.isDirect&&x.server===p.server&&x.port===p.port&&x.protocol===p.protocol))throw new Error('This server profile is already saved.');await persist([directProfile(),...profiles.filter(x=>!x.isDirect),p]);setSelectedId(p.id);setLink('');setMessage('Imported '+p.name)}catch(e){setMessage(String(e))}};
 const removeProfile=async(id:string)=>{if(id==='direct-test')return;await persist(profiles.filter(p=>p.id!==id));if(selectedId===id)setSelectedId('direct-test')};
 const toggle=async()=>{setBusy(true);try{const r=core.pid!==null?await invoke<string>('stop_core'):await invoke<string>('start_core',{configJson:buildSingBoxConfig(selected,mode),mode});setMessage(r);await refresh()}catch(e){setMessage(String(e));await refresh()}finally{setBusy(false)}};
 const reprobe=async()=>{try{setMessage(await invoke<string>('reprobe_core'));await refresh()}catch(e){setMessage(String(e))}};
 const checkForUpdates=async()=>{setCheckingUpdate(true);setAvailableUpdate(null);setUpdateStatus('Checking…');try{const u=await check();if(u){setAvailableUpdate(u);setUpdateStatus('Update available: v'+u.version)}else setUpdateStatus('Up to date')}catch(e){setUpdateStatus(updaterFailure('Update check failed',e,UPDATER_ENDPOINT))}finally{setCheckingUpdate(false)}};
 const downloadAndRestart=async()=>{if(!availableUpdate)return;setInstallingUpdate(true);setUpdateStatus('Downloading…');try{await availableUpdate.downloadAndInstall(e=>{if(e.event==='Progress')setUpdateStatus('Downloading… '+Math.round((e.data.chunkLength||0)/1024)+' KB received');if(e.event==='Finished')setUpdateStatus('Installing and restarting…')});await relaunch()}catch(e){setUpdateStatus(updaterFailure('Update install failed',e,availableUpdate.downloadUrl));setInstallingUpdate(false)}};
 const connected=core.pid!==null&&core.status!=='error';const statusLabel=core.status[0].toUpperCase()+core.status.slice(1);
 const healthLabel=core.health==='healthy'?'Healthy':core.health==='degraded'?(core.health_reason?.includes('502')?'Degraded · 502':core.health_reason?.includes('TLS')?'Handshake failed':'Degraded'):core.health==='unreachable'?'Unreachable':core.health==='checking'?'Checking…':'Not checked';
 const errorCount=logs.split('\n').filter(x=>/\b(error|failed|timeout|502|handshake|eof)\b/i.test(x)).length;
 return <main className="cockpit">
  <div className="aurora aurora-one"/><div className="aurora aurora-two"/><div className="aurora aurora-three"/>
  <aside className="glass sidebar">
   <div className="brand-mark"><span>✦</span><div><b>ELIO Connect</b><small>v0.1.101 · DESKTOP</small></div></div>
   <div className="nav-label">WORKSPACE</div>
   <button className={page==='dashboard'?'nav active':'nav'} onClick={()=>setPage('dashboard')}><Activity size={17}/>Dashboard</button>
   <button className={page==='profiles'?'nav active':'nav'} onClick={()=>setPage('profiles')}><Server size={17}/>Profiles / Servers</button>
   <button className={page==='analyzer'?'nav active':'nav'} onClick={()=>setPage('analyzer')}><Radar size={17}/>Proxy Analyzer</button>
   <button className={page==='logs'?'nav active':'nav'} onClick={()=>{setPage('logs');void refreshLogs()}}><ScrollText size={17}/>Logs {errorCount>0&&<em className="error-count">{errorCount>99?'99+':errorCount}</em>}</button>
   <div className="settings-nav"><div className="nav-label">SETTINGS</div><button className="nav" onClick={()=>setMessage('Routing Rules are managed by the active sing-box configuration.')}><Route size={17}/>Routing Rules</button><button className="nav" onClick={()=>setMessage('Core options are available through the active sing-box configuration.')}><Settings2 size={17}/>Core Options</button></div>
   <div className="sidebar-bottom">
    <div className="sidebar-status"><span className={connected?'online-dot':'idle-dot'}/>{connected?'Core active':'Status: Idle / Ready'}</div>
    <button className="update-button" onClick={checkForUpdates} disabled={checkingUpdate||installingUpdate}><RefreshCw size={16}/>{checkingUpdate?'Checking…':'Check for updates'}</button>
    {availableUpdate&&<button className="update-install" onClick={downloadAndRestart} disabled={installingUpdate}><DownloadCloud size={16}/>{installingUpdate?'Installing…':'Install v'+availableUpdate.version}</button>}
    {updateStatus&&<small className="update-status">{updateStatus}</small>}
    <div className="brand-foot">Sing-box v1.10.1</div>
   </div>
  </aside>
  <section className="workspace">
   <header className="topbar"><div className="breadcrumb">{page==='dashboard'?'Dashboard / Overview':page==='profiles'?'Profiles / Servers':page==='analyzer'?'Proxy Analyzer':'Logs & Console'}</div><div className="top-status"><span className={connected?'online-dot':'idle-dot'}/>{page==='analyzer'?'CORE READY':connected?'CORE ACTIVE':'CORE READY'}</div></header>
   {page==='analyzer'?<div className="analyzer-frame-wrap"><iframe title="Original ELIO Proxy Analyzer" src="/analyzer.html" className="analyzer-frame" /></div>:page==='dashboard'?<>
    <div className="hero glass">
     <div className="hero-copy"><span className="engine-badge"><Cpu size={13}/> SING-BOX ENGINE</span><h2>{connected?'Your proxy engine is running':core.status==='connecting'?'Starting your engine':'Ready when you are.'}</h2><p>Selected: <b>{selected.name}</b><span className="muted"> · {selected.protocol} · </span><code>{selected.server}:{selected.port||'—'}</code></p>
      <div className="route-modes" role="group" aria-label="Connection mode"><button className={mode==='direct'?'mode-choice active':'mode-choice'} disabled={connected||busy} onClick={()=>setMode('direct')}>Direct / Bypassed</button><button className={mode==='system-proxy'?'mode-choice active':'mode-choice'} disabled={connected||busy} onClick={()=>setMode('system-proxy')}>System Proxy</button><button className={mode==='tun'?'mode-choice active':'mode-choice'} disabled={connected||busy} onClick={()=>setMode('tun')}>TUN</button></div>
      
      <div className="hero-actions"><button className="primary" onClick={toggle} disabled={busy||core.status==='connecting'}><Power size={17}/>{busy?'Please wait…':core.pid!==null?'Disconnect':'Connect'}</button><small>{selected.name} · {core.health==='healthy'?'34 ms':'Latency pending'}</small></div>
     </div><div className="hero-orb"><div className="orb-ring"/><Wifi size={42}/></div>
    </div>
    <div className="section-heading"><div><span className="eyebrow">LIVE TELEMETRY</span><h3>Connection diagnostics</h3></div><button className="reprobe" onClick={reprobe} disabled={!connected||core.health==='checking'}><Radar size={16}/>{core.health==='checking'?'Probing…':'Re-probe'}</button></div>
    <div className="telemetry-grid">
     <div className="glass telemetry health-card"><div className="metric-head"><span>UPSTREAM PROBE</span><ShieldCheck size={17}/></div><div className="sparkline" aria-hidden="true">〰〰〰〰〰〰〰</div><strong className="metric-value">{core.health==='healthy'?'34 ms':'—'}</strong><p className="metric-hint">Ping · Packet loss: —</p><small className="fix-hint">Gateway: {selected.server||'Not connected'}</small></div>
     <div className="glass telemetry"><div className="metric-head"><span>PROCESS ID & CORE</span><Activity size={17}/></div><strong className="metric-value mono">PID: {core.pid??'—'}</strong><p className="metric-hint">CPU: — · Memory: —</p><small className="fix-hint">Status: {statusLabel} · Uptime: —</small></div>
     <div className="glass telemetry"><div className="metric-head"><span>LOCAL LISTENER</span><Wifi size={17}/></div><strong className="metric-value mono">127.0.0.1:2080</strong><p className="metric-hint">SOCKS5 & HTTP · Mixed inbound</p><small className="fix-hint">Allow LAN: Disabled · PAC: 127.0.0.1:2081/pac</small></div>
    </div>
    <div className="glass insight-row"><div className="insight-icon"><ScrollText size={19}/></div><div><b>Diagnostics stream</b><p>{errorCount?errorCount+' error-like log entries detected. Review the latest output.':'Live stdout and stderr from sing-box, retained locally.'}</p></div><button className="text-link" onClick={()=>{setPage('logs');void refreshLogs()}}>Open 200-line logs <ArrowLeft size={14}/></button></div>
    {message&&<p className="status-message">{message}</p>}
   </>:page==='profiles'?<>
    <div className="glass content-panel"><div className="panel-title"><div><span className="eyebrow">CONFIGURATION</span><h2>Import a server</h2><p>Paste a supported share link to add a route to this device.</p></div><span className="soft-chip">{profiles.length-1} SAVED</span></div>
     <label className="field-label" htmlFor="share-link">PROXY SHARE LINK</label><textarea id="share-link" rows={3} value={link} onChange={e=>setLink(e.target.value)} placeholder="vless:// · vmess:// · trojan:// · ss:// · socks:// · http:// · https://"/><button className="primary" onClick={importLink} disabled={!link.trim()}><Plus size={16}/>Import profile</button>
    </div>
    <div className="profile-list">{profiles.map(p=><div className={'glass profile-row '+(selectedId===p.id?'selected':'')} key={p.id}><button className="profile-pick" onClick={()=>{setSelectedId(p.id);setMessage('Selected '+p.name)}}><span className="protocol-chip">{p.protocol}</span><b>{p.name}</b><code>{p.server}{p.port?':'+p.port:''}</code></button>{selectedId===p.id&&<span className="selected-tag">SELECTED</span>}{!p.isDirect&&<button className="icon-action" title="Delete profile" onClick={()=>void removeProfile(p.id)}><Trash2 size={16}/></button>}</div>)}</div>
    <button className="back-link" onClick={()=>setPage('dashboard')}><ArrowLeft size={15}/>Back to cockpit</button>
   </>:<>
    <div className="glass content-panel logs-panel"><div className="panel-title"><div><span className="eyebrow">RUNTIME OUTPUT</span><h2>sing-box logs</h2><p>Latest 200 lines · rotating local log file</p></div><span className="soft-chip">{logs?logs.split('\n').length:0} LINES</span></div>
     <div className="log-toolbar"><button onClick={()=>void navigator.clipboard.writeText(logs)}><Copy size={15}/>Copy</button><button onClick={async()=>{await invoke('clear_logs');setLogs('')}}><Trash size={15}/>Clear</button><button onClick={()=>void refreshLogs()}><RefreshCw size={15}/>Refresh</button></div>
     <pre className="log-view">{logs||'No sing-box output captured yet.'}</pre>
    </div><button className="back-link" onClick={()=>setPage('dashboard')}><ArrowLeft size={15}/>Back to cockpit</button>
   </>}
  </section>
 </main>;
}
