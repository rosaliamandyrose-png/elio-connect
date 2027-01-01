use serde::Serialize;
use std::{fs::{self, OpenOptions}, io::{Read, Write}, net::{TcpStream, ToSocketAddrs}, path::PathBuf, sync::{Arc, Mutex}, time::Duration};
use tauri::{Emitter, Manager, RunEvent, State};
use tauri_plugin_shell::{process::{CommandChild, CommandEvent}, ShellExt};
use std::process::Command;
use winreg::{RegKey, enums::{HKEY_CURRENT_USER, KEY_READ, KEY_WRITE}};

const LOG_NAME: &str = "sing-box.log";
const LOG_LIMIT: u64 = 1024 * 1024;
const LOG_KEEP: u64 = 512 * 1024;

#[derive(Clone, Serialize)]
struct CoreStatus {
    status: String,
    pid: Option<u32>,
    last_error: Option<String>,
    health: String,
    health_reason: Option<String>,
    next_action: Option<String>,
}
struct CoreInner {
    child: Option<CommandChild>, status: String, pid: Option<u32>, last_error: Option<String>,
    health: String, health_reason: Option<String>, next_action: Option<String>,
}
struct CoreState(Mutex<CoreInner>);
#[derive(Serialize, serde::Deserialize)]
struct ProxySnapshot { enabled: Option<u32>, server: Option<String>, override_list: Option<String> }
fn proxy_key() -> Result<RegKey,String> {
    RegKey::predef(HKEY_CURRENT_USER).open_subkey_with_flags("Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings", KEY_READ | KEY_WRITE).map_err(|e|e.to_string())
}
fn enable_system_proxy() -> Result<(),String> {
    let key=proxy_key()?; let path=app_data_dir()?.join("system-proxy-restore.json");
    if !path.exists() {
        let snapshot=ProxySnapshot { enabled:key.get_value("ProxyEnable").ok(), server:key.get_value("ProxyServer").ok(), override_list:key.get_value("ProxyOverride").ok() };
        fs::write(&path,serde_json::to_vec(&snapshot).map_err(|e|e.to_string())?).map_err(|e|e.to_string())?;
    }
    key.set_value("ProxyServer", &"127.0.0.1:2080").map_err(|e|e.to_string())?;
    key.set_value("ProxyEnable", &1u32).map_err(|e|e.to_string())?;
    Ok(())
}
fn restore_system_proxy() -> Result<(),String> {
    let path=app_data_dir()?.join("system-proxy-restore.json"); if !path.exists(){return Ok(())}
    let snapshot:ProxySnapshot=serde_json::from_slice(&fs::read(&path).map_err(|e|e.to_string())?).map_err(|e|e.to_string())?;
    let key=proxy_key()?;
    match snapshot.enabled {Some(v)=>key.set_value("ProxyEnable",&v).map_err(|e|e.to_string())?,None=>{let _=key.delete_value("ProxyEnable");}}
    match snapshot.server {Some(v)=>key.set_value("ProxyServer",&v).map_err(|e|e.to_string())?,None=>{let _=key.delete_value("ProxyServer");}}
    match snapshot.override_list {Some(v)=>key.set_value("ProxyOverride",&v).map_err(|e|e.to_string())?,None=>{let _=key.delete_value("ProxyOverride");}}
    fs::remove_file(path).map_err(|e|e.to_string())?; Ok(())
}
fn is_elevated() -> bool { Command::new("net").arg("session").output().map(|o|o.status.success()).unwrap_or(false) }
impl Default for CoreState {
    fn default() -> Self { Self(Mutex::new(CoreInner { child:None,status:"disconnected".into(),pid:None,last_error:None,health:"unknown".into(),health_reason:None,next_action:None })) }
}
fn app_data_dir() -> Result<PathBuf,String> {
    let root=std::env::var_os("APPDATA").map(PathBuf::from).ok_or("Windows APPDATA directory is unavailable.")?;
    let dir=root.join("com.eliontode.elio-connect"); fs::create_dir_all(&dir).map_err(|e|e.to_string())?; Ok(dir)
}
fn rotate_log() -> Result<(),String> {
    let path=app_data_dir()?.join(LOG_NAME);
    if path.exists() && fs::metadata(&path).map_err(|e|e.to_string())?.len()>LOG_LIMIT {
        let mut input=fs::File::open(&path).map_err(|e|e.to_string())?;
        let len=input.metadata().map_err(|e|e.to_string())?.len();
        use std::io::Seek;
        input.seek(std::io::SeekFrom::Start(len.saturating_sub(LOG_KEEP))).map_err(|e|e.to_string())?;
        let mut tail=Vec::new(); input.read_to_end(&mut tail).map_err(|e|e.to_string())?;
        fs::write(&path,tail).map_err(|e|e.to_string())?;
    }
    Ok(())
}
fn write_log(app:&tauri::AppHandle, stream:&str, raw:&[u8]) {
    let line=String::from_utf8_lossy(raw).trim_end_matches(['\r','\n']).to_string();
    if line.is_empty(){return}
    let rendered=format!("[{}] {}\n",stream,line);
    let _=rotate_log();
    if let Ok(dir)=app_data_dir(){ if let Ok(mut file)=OpenOptions::new().create(true).append(true).open(dir.join(LOG_NAME)){let _=file.write_all(rendered.as_bytes());}}
    let _=app.emit("singbox-log",rendered);
}
fn map_error(text:&str)->(String,String) {
    let s=text.to_lowercase();
    if s.contains("502") || s.contains("bad gateway") {("Upstream returned 502 Bad Gateway".into(),"Switch profile".into())}
    else if s.contains("reality") || s.contains("server_name") || s.contains("sni") || s.contains("tls") || s.contains("handshake") || s.contains("certificate") {("TLS/Reality handshake failed or SNI did not match".into(),"Check TLS/Reality settings and SNI".into())}
    else if s.contains("eof") || s.contains("unexpected end") {("Upstream closed the connection (EOF)".into(),"Switch profile".into())}
    else if s.contains("timeout") || s.contains("timed out") {("Upstream dial timed out".into(),"Check server availability or switch profile".into())}
    else {("Proxy request failed".into(),"Check server details or switch profile".into())}
}
fn connect_probe_target() -> Result<TcpStream,String> {
    let addr = "127.0.0.1:2080".parse().unwrap();
    let stream = TcpStream::connect_timeout(&addr, Duration::from_secs(2))
        .map_err(|e| format!("listener unavailable: {e}"))?;
    stream.set_read_timeout(Some(Duration::from_secs(5))).map_err(|e|e.to_string())?;
    stream.set_write_timeout(Some(Duration::from_secs(5))).map_err(|e|e.to_string())?;
    Ok(stream)
}
fn probe_http_connect() -> Result<(),String> {
    let mut stream = connect_probe_target()?;
    stream.write_all(b"CONNECT www.gstatic.com:443 HTTP/1.1\r\nHost: www.gstatic.com:443\r\nProxy-Connection: close\r\n\r\n").map_err(|e|e.to_string())?;
    let mut response=Vec::new(); let mut byte=[0u8;1];
    while response.len()<8192 {
        let n=stream.read(&mut byte).map_err(|e|e.to_string())?;
        if n==0 { break; }
        response.push(byte[0]);
        if response.ends_with(b"\r\n\r\n") { break; }
    }
    let header=String::from_utf8_lossy(&response);
    let status=header.lines().next().unwrap_or("");
    if status.starts_with("HTTP/") && status.split_whitespace().nth(1)==Some("200") { Ok(()) }
    else { Err(format!("HTTP CONNECT rejected: {}",status)) }
}
fn probe_socks5() -> Result<(),String> {
    let mut stream=connect_probe_target()?;
    stream.write_all(&[0x05,0x01,0x00]).map_err(|e|e.to_string())?;
    let mut greeting=[0u8;2]; stream.read_exact(&mut greeting).map_err(|e|format!("SOCKS5 greeting failed: {e}"))?;
    if greeting != [0x05,0x00] { return Err(format!("SOCKS5 auth negotiation rejected: {:02x?}",greeting)); }
    let host=b"www.gstatic.com";
    let mut request=vec![0x05,0x01,0x00,0x03,host.len() as u8]; request.extend_from_slice(host); request.extend_from_slice(&443u16.to_be_bytes());
    stream.write_all(&request).map_err(|e|e.to_string())?;
    let mut head=[0u8;4]; stream.read_exact(&mut head).map_err(|e|format!("SOCKS5 CONNECT failed: {e}"))?;
    if head[0]!=0x05 || head[1]!=0x00 { return Err(format!("SOCKS5 CONNECT rejected (reply 0x{:02x})",head[1])); }
    let tail_len=match head[3] {1=>6,3=>{let mut n=[0u8;1];stream.read_exact(&mut n).map_err(|e|e.to_string())?;n[0] as usize+2},4=>18,_=>return Err("SOCKS5 returned an invalid address type".into())};
    let mut tail=vec![0u8;tail_len];stream.read_exact(&mut tail).map_err(|e|e.to_string())?;
    Ok(())
}
fn probe_proxy()->(Result<(),String>,Result<(),String>) {
    (probe_socks5(),probe_http_connect())
}
#[tauri::command]
fn probe_server(server: String, port: u16) -> Result<u128, String> {
    if server.trim().is_empty() || port == 0 { return Err("Invalid server endpoint.".into()); }
    let started = std::time::Instant::now();
    TcpStream::connect_timeout(&(server.as_str(), port).to_socket_addrs().map_err(|e| e.to_string())?.next().ok_or("Could not resolve server address.")?, Duration::from_secs(4))
        .map_err(|e| e.to_string())?;
    Ok(started.elapsed().as_millis())
}
#[tauri::command] fn load_profiles()->Result<String,String>{
    let path=app_data_dir()?.join("profiles.json"); if !path.exists(){fs::write(&path,"[]").map_err(|e|e.to_string())?;}
    fs::read_to_string(path).map_err(|e|e.to_string())
}
#[tauri::command] fn save_profiles(profiles_json:String)->Result<String,String>{
    let parsed:serde_json::Value=serde_json::from_str(&profiles_json).map_err(|e|e.to_string())?;
    if !parsed.is_array(){return Err("Profiles data must be a JSON array.".into())}
    fs::write(app_data_dir()?.join("profiles.json"),serde_json::to_string_pretty(&parsed).map_err(|e|e.to_string())?).map_err(|e|e.to_string())?;
    Ok("Profiles saved.".into())
}
#[tauri::command] fn get_logs()->Result<String,String>{
    let path=app_data_dir()?.join(LOG_NAME); if !path.exists(){return Ok(String::new())}
    let content=fs::read_to_string(path).map_err(|e|e.to_string())?;
    Ok(content.lines().rev().take(200).collect::<Vec<_>>().into_iter().rev().collect::<Vec<_>>().join("\n"))
}
#[tauri::command] fn clear_logs()->Result<(),String>{fs::write(app_data_dir()?.join(LOG_NAME),"").map_err(|e|e.to_string())}
#[tauri::command] fn start_core(app:tauri::AppHandle,state:State<'_,Arc<CoreState>>,config_json:String,mode:String)->Result<String,String>{
    if mode=="tun" && !is_elevated(){return Err("TUN mode requires administrator privileges. Close ELIO Connect, relaunch it with Run as administrator, then enable TUN again.".into())}
    if mode=="system-proxy" { enable_system_proxy()?; }
    {let mut i=state.0.lock().map_err(|e|e.to_string())?; if i.child.is_some(){return Err("sing-box is already running.".into())} i.status="connecting".into();i.health="checking".into();i.health_reason=None;i.next_action=None;i.last_error=None;}
    let dir=app_data_dir()?; let config=dir.join("config.json"); fs::write(&config,config_json).map_err(|e|e.to_string())?;
    let arg=config.to_string_lossy().to_string();
    let command=app.shell().sidecar("sing-box").map_err(|e|e.to_string())?.args(["run","-c",arg.as_str()]);
    let (mut events,child)=command.spawn().map_err(|e|{if mode=="system-proxy"{let _=restore_system_proxy();}e.to_string()})?; let pid=child.pid();
    {let mut i=state.0.lock().map_err(|e|e.to_string())?;i.pid=Some(pid);i.child=Some(child);}
    let shared=Arc::clone(&state);let handle=app.clone();
    tauri::async_runtime::spawn(async move{
        while let Some(event)=events.recv().await{
            match event{
                CommandEvent::Stdout(bytes)=>write_log(&handle,"OUT",&bytes),
                CommandEvent::Stderr(bytes)=>{
                    write_log(&handle,"ERR",&bytes);
                    let line=String::from_utf8_lossy(&bytes).to_string();
                    if line.to_lowercase().contains("error") || line.to_lowercase().contains("failed"){
                        let (reason,action)=map_error(&line);
                        if let Ok(mut i)=shared.0.lock(){if i.pid==Some(pid){i.last_error=Some(reason.clone());i.health="degraded".into();i.health_reason=Some(reason);i.next_action=Some(action);}}
                    }
                },
                CommandEvent::Error(message)=>{write_log(&handle,"ERR",message.as_bytes());if let Ok(mut i)=shared.0.lock(){if i.pid==Some(pid){i.status="error".into();i.last_error=Some(message);}}},
                CommandEvent::Terminated(payload)=>{
                    let _=restore_system_proxy();
                    if let Ok(mut i)=shared.0.lock(){if i.pid==Some(pid){i.child=None;i.pid=None;i.status=if payload.code.unwrap_or(1)==0{"disconnected"}else{"error"}.into();if payload.code.unwrap_or(1)!=0{i.last_error=Some(format!("sing-box exited with code {:?}",payload.code));i.health="unreachable".into();}}}break;
                },
                _=>{}
            }
        }
    });
    let shared=Arc::clone(&state);let handle=app.clone();
    std::thread::spawn(move||{
        std::thread::sleep(Duration::from_millis(700));
        let (socks,http)=probe_proxy();
        if let Ok(mut i)=shared.0.lock(){
            if i.pid==Some(pid){
                let socks_ok=socks.is_ok(); let http_ok=http.is_ok();
                let summary=format!("SOCKS5: {}; HTTP CONNECT: {}",if socks_ok{"PASS"}else{"FAIL"},if http_ok{"PASS"}else{"FAIL"});
                if socks_ok && http_ok { i.status="connected".into();i.health="healthy".into();i.health_reason=Some(summary);i.next_action=None;i.last_error=None; }
                else { let details=format!("{}; {}",socks.as_ref().err().map(|e|format!("SOCKS5 {e}")).unwrap_or_default(),http.as_ref().err().map(|e|format!("HTTP CONNECT {e}")).unwrap_or_default()); let (reason,action)=map_error(&details);i.status="connected".into();i.health=if details.to_lowercase().contains("listener unavailable"){"unreachable"}else{"degraded"}.into();i.health_reason=Some(format!("{summary}. {details}"));i.next_action=Some(if !http_ok && socks_ok {"Enable/repair the mixed HTTP inbound on 127.0.0.1:2080".to_string()}else if !socks_ok && http_ok {"Check the mixed inbound SOCKS5 listener on 127.0.0.1:2080".to_string()}else{action});i.last_error=Some(reason); }
            }
        }
        let _=handle.emit("singbox-health-updated",());
    });
    Ok(format!("sing-box started (PID {pid}); checking upstream proxy health."))
}
#[tauri::command]
fn reprobe_core(app: tauri::AppHandle, state: State<'_, Arc<CoreState>>) -> Result<String, String> {
    let pid = {
        let mut inner = state.0.lock().map_err(|e| e.to_string())?;
        if inner.pid.is_none() {
            return Err("Start sing-box before probing.".into());
        }
        inner.health = "checking".into();
        inner.health_reason = None;
        inner.next_action = None;
        inner.pid.unwrap()
    };
    let shared = Arc::clone(&state);
    let handle = app.clone();
    std::thread::spawn(move || {
        let (socks, http) = probe_proxy();
        if let Ok(mut inner) = shared.0.lock() {
            if inner.pid == Some(pid) {
                let socks_ok = socks.is_ok();
                let http_ok = http.is_ok();
                let summary = format!(
                    "SOCKS5: {}; HTTP CONNECT: {}",
                    if socks_ok { "PASS" } else { "FAIL" },
                    if http_ok { "PASS" } else { "FAIL" }
                );
                if socks_ok && http_ok {
                    inner.health = "healthy".into();
                    inner.health_reason = Some(summary);
                    inner.next_action = None;
                    inner.last_error = None;
                } else {
                    let details = format!(
                        "{}; {}",
                        socks.as_ref().err().map(|e| format!("SOCKS5 {e}")).unwrap_or_default(),
                        http.as_ref().err().map(|e| format!("HTTP CONNECT {e}")).unwrap_or_default()
                    );
                    let (reason, action) = map_error(&details);
                    inner.health = if details.to_lowercase().contains("listener unavailable") {
                        "unreachable"
                    } else {
                        "degraded"
                    }.into();
                    inner.health_reason = Some(format!("{summary}. {details}"));
                    inner.next_action = Some(if !http_ok && socks_ok {
                        "Enable/repair the mixed HTTP inbound on 127.0.0.1:2080".to_string()
                    } else if !socks_ok && http_ok {
                        "Check the mixed inbound SOCKS5 listener on 127.0.0.1:2080".to_string()
                    } else {
                        action
                    });
                    inner.last_error = Some(reason);
                }
            }
        }
        let _ = handle.emit("singbox-health-updated", ());
    });
    Ok("Proxy health check started.".into())
}
#[tauri::command] fn stop_core(state:State<'_,Arc<CoreState>>)->Result<String,String>{
    let restore_result=restore_system_proxy();
    let mut i=state.0.lock().map_err(|e|e.to_string())?;if let Some(child)=i.child.take(){child.kill().map_err(|e|e.to_string())?;}
    i.pid=None;i.status="disconnected".into();i.health="unknown".into();i.health_reason=None;i.next_action=None;i.last_error=None;restore_result?;Ok("sing-box stopped; Windows proxy settings restored.".into())
}
#[tauri::command] fn get_core_status(state:State<'_,Arc<CoreState>>)->Result<CoreStatus,String>{
    let i=state.0.lock().map_err(|e|e.to_string())?;
    Ok(CoreStatus{status:i.status.clone(),pid:i.pid,last_error:i.last_error.clone(),health:i.health.clone(),health_reason:i.health_reason.clone(),next_action:i.next_action.clone()})
}
pub fn run(){
    let app=tauri::Builder::default().plugin(tauri_plugin_shell::init()).plugin(tauri_plugin_updater::Builder::new().build()).plugin(tauri_plugin_process::init())
    .manage(Arc::new(CoreState::default())).invoke_handler(tauri::generate_handler![start_core,stop_core,get_core_status,load_profiles,save_profiles,get_logs,clear_logs,reprobe_core,probe_server])
    .build(tauri::generate_context!()).expect("ELIO Connect failed to build");
    app.run(|handle,event|{if let RunEvent::Exit=event{if let Some(state)=handle.try_state::<Arc<CoreState>>(){if let Ok(mut i)=state.0.lock(){if let Some(child)=i.child.take(){let _=child.kill();}let _=restore_system_proxy();i.pid=None;i.status="disconnected".into();}}}});
}
