import { useCallback, useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { ShieldCheck, Wifi, Power, Activity, Circle } from 'lucide-react';

type CoreStatus = { status: 'disconnected' | 'connecting' | 'connected' | 'error'; pid: number | null; last_error: string | null };
const TEST_CONFIG = JSON.stringify({
  log: { level: 'info' },
  inbounds: [{ type: 'mixed', tag: 'local-mixed', listen: '127.0.0.1', listen_port: 2080 }],
  outbounds: [{ type: 'direct', tag: 'direct' }],
  route: { final: 'direct' }
}, null, 2);

export default function App() {
  const [core, setCore] = useState<CoreStatus>({ status: 'disconnected', pid: null, last_error: null });
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('Ready to start the local sing-box test process.');

  const refresh = useCallback(async () => {
    try { setCore(await invoke<CoreStatus>('get_core_status')); }
    catch (error) { setMessage(String(error)); }
  }, []);

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => { void refresh(); }, 1500);
    return () => window.clearInterval(timer);
  }, [refresh]);

  const toggle = async () => {
    setBusy(true);
    setMessage('');
    try {
      const result = core.status === 'connected'
        ? await invoke<string>('stop_core')
        : await invoke<string>('start_core', { configJson: TEST_CONFIG });
      setMessage(result);
      await refresh();
    } catch (error) {
      setMessage(String(error));
      await refresh();
    } finally { setBusy(false); }
  };

  const connected = core.status === 'connected';
  const label = core.status[0].toUpperCase() + core.status.slice(1);

  return <main>
    <aside><h2>ELIO <small>CONNECT</small></h2><button className="active">Milestone 1</button><p>Eliontode Systems</p></aside>
    <section>
      <header><small>ELIONTODE SYSTEMS</small><h1>Core process</h1><p>Start and stop the bundled sing-box engine.</p></header>
      <article>
        <div><small>ENGINE STATUS</small><h2>{connected ? 'sing-box is running' : core.status === 'connecting' ? 'Starting sing-box…' : core.status === 'error' ? 'Engine error' : 'Engine is stopped'}</h2>
          <p>A local mixed proxy listener is configured on 127.0.0.1:2080 with a direct outbound.</p>
          <button onClick={toggle} disabled={busy || core.status === 'connecting' || core.status === 'error' && core.pid !== null}><Power size={17}/> {busy ? 'Please wait…' : connected ? 'Disconnect' : 'Connect'}</button>
        </div><div className="orb"><Wifi size={48}/></div>
      </article>
      <div className="cards">
        <div><Activity/><span>Process</span><strong>{label}</strong></div>
        <div><Circle/><span>Process ID</span><strong>{core.pid ?? '—'}</strong></div>
        <div><ShieldCheck/><span>Mode</span><strong>Direct test</strong></div>
      </div>
      <p className="note">{message || core.last_error || 'Status is polled automatically.'}</p>
      <p className="note">Test scope: this starts a local sing-box process only. It does not connect to a remote proxy or create a system-wide VPN/TUN tunnel.</p>
    </section>
  </main>;
}
