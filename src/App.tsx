import { useCallback, useEffect, useMemo, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { Activity, Circle, Power, ShieldCheck, Wifi, Server, Plus, Trash2, ArrowLeft, RefreshCw, DownloadCloud } from 'lucide-react';
import { check, type Update } from '@tauri-apps/plugin-updater';
import { relaunch } from '@tauri-apps/plugin-process';
import { buildSingBoxConfig, directProfile, parseShareLink, type Profile } from './profiles';

type CoreStatus = { status: 'disconnected' | 'connecting' | 'connected' | 'error'; pid: number | null; last_error: string | null; health: string; health_reason: string | null; next_action: string | null };

export default function App() {
  const [core, setCore] = useState<CoreStatus>({ status: 'disconnected', pid: null, last_error: null, health: 'unknown', health_reason: null, next_action: null });
  const [profiles, setProfiles] = useState<Profile[]>([directProfile()]);
  const [selectedId, setSelectedId] = useState('direct-test');
  const [page, setPage] = useState<'dashboard' | 'profiles' | 'logs'>('dashboard');
  const [logs, setLogs] = useState('');
  const [link, setLink] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('Ready. Select a profile and connect.');
  const [availableUpdate, setAvailableUpdate] = useState<Update | null>(null);
  const [updateStatus, setUpdateStatus] = useState('');
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [installingUpdate, setInstallingUpdate] = useState(false);
  const selected = useMemo(() => profiles.find(p => p.id === selectedId) || profiles[0] || directProfile(), [profiles, selectedId]);

  const persist = useCallback(async (next: Profile[]) => {
    setProfiles(next);
    try { await invoke('save_profiles', { profilesJson: JSON.stringify(next.filter(p => !p.isDirect)) }); }
    catch (e) { setMessage('Could not save profiles: ' + String(e)); }
  }, []);

  const refreshLogs = useCallback(async () => { try { setLogs(await invoke<string>('get_logs')); } catch (e) { setMessage('Could not read logs: ' + String(e)); } }, []);

  const refresh = useCallback(async () => {
    try { setCore(await invoke<CoreStatus>('get_core_status')); }
    catch (error) { setMessage(String(error)); }
  }, []);

  useEffect(() => {
    void (async () => {
      try {
        const saved = await invoke<string>('load_profiles');
        const parsed = JSON.parse(saved) as Profile[];
        setProfiles([directProfile(), ...parsed]);
        if (parsed.length) setSelectedId(parsed[0].id);
      } catch (e) { setMessage('Could not load saved profiles: ' + String(e)); }
      await refresh();
    })();
    const timer = window.setInterval(() => { void refresh(); }, 1500);
    const unlistenPromise = listen<string>('singbox-log', event => { setLogs(current => (current + '\n' + event.payload).trim().split('\n').slice(-200).join('\n')); });
    void listen('singbox-health-updated', () => { void refresh(); });
    void refreshLogs();
    return () => { window.clearInterval(timer); void unlistenPromise.then(fn => fn()); };
  }, [refresh, refreshLogs]);

  const importLink = async () => {
    try {
      const profile = parseShareLink(link);
      if (profiles.some(p => !p.isDirect && p.server === profile.server && p.port === profile.port && p.protocol === profile.protocol)) {
        throw new Error('This server profile is already saved.');
      }
      const next = [...profiles.filter(p => !p.isDirect), profile];
      await persist([directProfile(), ...next]);
      setSelectedId(profile.id);
      setLink('');
      setMessage('Imported ' + profile.name + '.');
    } catch (e) { setMessage(String(e)); }
  };

  const removeProfile = async (id: string) => {
    if (id === 'direct-test') return;
    const next = profiles.filter(p => p.id !== id);
    await persist(next);
    if (selectedId === id) setSelectedId('direct-test');
    setMessage('Profile deleted.');
  };

  const toggle = async () => {
    setBusy(true); setMessage('');
    try {
      const result = core.pid !== null
        ? await invoke<string>('stop_core')
        : await invoke<string>('start_core', { configJson: buildSingBoxConfig(selected) });
      setMessage(result);
      await refresh();
    } catch (e) { setMessage(String(e)); await refresh(); }
    finally { setBusy(false); }
  };

  const checkForUpdates = async () => {
    setCheckingUpdate(true);
    setUpdateStatus('Checking...');
    setAvailableUpdate(null);
    try {
      const update = await check();
      if (update) {
        setAvailableUpdate(update);
        setUpdateStatus('Update available: v' + update.version);
      } else {
        setUpdateStatus('Up to date');
      }
    } catch (error) {
      setUpdateStatus('Update check failed: ' + String(error));
    } finally {
      setCheckingUpdate(false);
    }
  };

  const downloadAndRestart = async () => {
    if (!availableUpdate) return;
    setInstallingUpdate(true);
    setUpdateStatus('Downloading...');
    try {
      await availableUpdate.downloadAndInstall((event) => {
        if (event.event === 'Started') setUpdateStatus('Downloading...');
        if (event.event === 'Progress') setUpdateStatus('Downloading... ' + Math.round((event.data.chunkLength || 0) / 1024) + ' KB received');
        if (event.event === 'Finished') setUpdateStatus('Installing update and restarting...');
      });
      await relaunch();
    } catch (error) {
      setUpdateStatus('Update installation failed: ' + String(error));
      setInstallingUpdate(false);
    }
  };

  const connected = core.pid !== null && core.status !== 'error';
  const statusLabel = core.status[0].toUpperCase() + core.status.slice(1);

  return <main>
    <aside>
      <h2>ELIO <small>CONNECT</small></h2>
      <button className={page === 'dashboard' ? 'active' : ''} onClick={() => setPage('dashboard')}><Activity size={16}/> Dashboard</button>
      <button className={page === 'profiles' ? 'active' : ''} onClick={() => setPage('profiles')}><Server size={16}/> Profiles / Servers</button>
      <div className="update-nav">
        <button onClick={checkForUpdates} disabled={checkingUpdate || installingUpdate}><RefreshCw size={16}/> {checkingUpdate ? 'Checking...' : 'Check for updates'}</button>
        {availableUpdate && <button className="install-update" onClick={downloadAndRestart} disabled={installingUpdate}><DownloadCloud size={16}/> {installingUpdate ? 'Downloading...' : 'Download & Restart · v' + availableUpdate.version}</button>}
        {updateStatus && <small>{updateStatus}</small>}
      </div>
      <button className={page === 'logs' ? 'active' : ''} onClick={() => { setPage('logs'); void refreshLogs(); }}><Activity size={16}/> Logs</button>
      <p>Eliontode Systems</p>
    </aside>
    <section>
      {page === 'dashboard' ? <>
        <header><small>ELIONTODE SYSTEMS</small><h1>Core process</h1><p>Manage your selected proxy connection with sing-box.</p></header>
        <article>
          <div><small>ENGINE STATUS</small><h2>{connected ? 'sing-box is running' : core.status === 'connecting' ? 'Starting sing-box…' : core.status === 'error' ? 'Engine error' : 'Engine is stopped'}</h2>
            <p>Selected profile: <strong>{selected.name}</strong> · {selected.protocol} · {selected.server}:{selected.port || '—'}</p>
            <button onClick={toggle} disabled={busy || core.status === 'connecting'}><Power size={17}/> {busy ? 'Please wait…' : core.pid !== null ? 'Disconnect' : 'Connect'}</button>
            <button className="secondary" onClick={() => setPage('profiles')}>Manage profiles</button>
          </div><div className="orb"><Wifi size={48}/></div>
        </article>
        <div className="cards">
          <div><Activity/><span>Process</span><strong>{statusLabel}</strong></div>
          <div><Circle/><span>Process ID</span><strong>{core.pid ?? '—'}</strong></div>
          <div><ShieldCheck/><span>Upstream health</span><strong className={'health-' + core.health}>{core.health === 'healthy' ? 'Healthy' : core.health === 'degraded' ? 'Degraded' : core.health === 'unreachable' ? 'Unreachable' : core.health === 'checking' ? 'Checking…' : 'Unknown'}</strong></div>
        </div>
        <p className="note">{message || core.last_error || 'Status is polled automatically.'}</p>
        {core.health_reason && <p className="note">{core.health_reason}{core.next_action ? ' · Next action: ' + core.next_action : ''} · PID: {core.pid ?? '—'}</p>}
        <p className="note">Local mixed proxy listener: 127.0.0.1:2080. Configure your applications to use this local proxy. TUN mode is not included in this milestone.</p>
      </> : <>
        <header><small>ELIONTODE SYSTEMS</small><h1>Profiles / Servers</h1><p>Import and manage proxy share links on this device.</p></header>
        <div className="import-panel">
          <label htmlFor="share-link">Import link</label>
          <textarea id="share-link" rows={3} value={link} onChange={e => setLink(e.target.value)} placeholder="Paste vless://, vmess://, trojan://, ss://, socks://, http:// or https:// link"/>
          <button onClick={importLink} disabled={!link.trim()}><Plus size={16}/> Import profile</button>
        </div>
        <div className="profile-list">
          {profiles.map(profile => <div className={'profile-row ' + (selectedId === profile.id ? 'selected' : '')} key={profile.id}>
            <button className="profile-select" onClick={() => { setSelectedId(profile.id); setMessage('Selected ' + profile.name + '.'); }}>
              <span className="protocol">{profile.protocol}</span>
              <strong>{profile.name}</strong>
              <small>{profile.server}{profile.port ? ':' + profile.port : ''}</small>
            </button>
            <span className="profile-active">{selectedId === profile.id ? 'Selected' : ''}</span>
            {!profile.isDirect && <button className="icon-button" title="Delete profile" onClick={() => void removeProfile(profile.id)}><Trash2 size={16}/></button>}
          </div>)}
        </div>
        <p className="note">{message}</p>
        <button className="secondary" onClick={() => setPage('dashboard')}><ArrowLeft size={16}/> Back to dashboard</button>
      </> : page === 'profiles' ? <>
        <header><small>ELIONTODE SYSTEMS</small><h1>Profiles / Servers</h1><p>Import and manage proxy share links on this device.</p></header>
        <div className="import-panel"><label htmlFor="share-link">Import link</label><textarea id="share-link" rows={3} value={link} onChange={e => setLink(e.target.value)} placeholder="Paste vless://, vmess://, trojan://, ss://, socks://, http:// or https:// link"/><button onClick={importLink} disabled={!link.trim()}><Plus size={16}/> Import profile</button></div>
        <div className="profile-list">{profiles.map(profile => <div className={'profile-row ' + (selectedId === profile.id ? 'selected' : '')} key={profile.id}><button className="profile-select" onClick={() => { setSelectedId(profile.id); setMessage('Selected ' + profile.name + '.'); }}><span className="protocol">{profile.protocol}</span><strong>{profile.name}</strong><small>{profile.server}{profile.port ? ':' + profile.port : ''}</small></button><span className="profile-active">{selectedId === profile.id ? 'Selected' : ''}</span>{!profile.isDirect && <button className="icon-button" title="Delete profile" onClick={() => void removeProfile(profile.id)}><Trash2 size={16}/></button>}</div>)}</div>
        <p className="note">{message}</p><button className="secondary" onClick={() => setPage('dashboard')}><ArrowLeft size={16}/> Back to dashboard</button>
      </> : <>
        <header><small>ELIONTODE SYSTEMS</small><h1>sing-box Logs</h1><p>Latest 200 stdout and stderr lines. Logs are stored locally and rotated automatically.</p></header>
        <div className="log-actions"><button onClick={() => void navigator.clipboard.writeText(logs)}>Copy logs</button><button className="secondary" onClick={async () => { await invoke('clear_logs'); setLogs(''); }}>Clear logs</button><button className="secondary" onClick={() => void refreshLogs()}>Refresh</button></div>
        <pre className="log-view">{logs || 'No sing-box output captured yet.'}</pre>
        <button className="secondary" onClick={() => setPage('dashboard')}><ArrowLeft size={16}/> Back to dashboard</button>
      </>}
    </section>
  </main>;
}
