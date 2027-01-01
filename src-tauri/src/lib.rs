use serde::Serialize;
use std::{fs::{self, OpenOptions}, io::{Read, Write}, net::TcpStream, path::PathBuf, sync::{Arc, Mutex}, time::Duration};
use tauri::{Emitter, Manager, RunEvent, State};
use tauri_plugin_shell::{process::{CommandChild, CommandEvent}, ShellExt};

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
fn probe_proxy()->Result<(),String>{
    let mut stream=TcpStream::connect_timeout(&"127.0.0.1:2080".parse().unwrap(),Duration::from_secs(2)).map_err(|e|format!("Unreachable: {e}"))?;
    stream.set_read_timeout(Some(Duration::from_secs(4))).map_err(|e|e.to_string())?;
    stream.set_write_timeout(Some(Duration::from_secs(4))).map_err(|e|e.to_string())?;
    stream.write_all(b"GET http://www.gstatic.com/generate_204 HTTP/1.1\r\nHost: www.gstatic.com\r\nConnection: close\r\n\r\n").map_err(|e|e.to_string())?;
    let mut buf=[0u8;2048]; let n=stream.read(&mut buf).map_err(|e|e.to_string())?;
    if n==0{return Err("EOF: upstream closed the connection".into())}
    let response=String::from_utf8_lossy(&buf[..n]);
    if response.starts_with("HTTP/") {
        let status=response.split_whitespace().nth(1).unwrap_or("0");
        if status=="204" || status=="200" {return Ok(())}
        return Err(format!("HTTP {status}: {}",response.lines().next().unwrap_or("proxy request failed")));
    }
    Err("Proxy returned an invalid HTTP response".into())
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
#[tauri::command] fn start_core(app:tauri::AppHandle,state:State<'_,Arc<CoreState>>,config_json:String)->Result<String,String>{
    {let mut i=state.0.lock().map_err(|e|e.to_string())?; if i.child.is_some(){return Err("sing-box is already running.".into())} i.status="connecting".into();i.health="checking".into();i.health_reason=None;i.next_action=None;i.last_error=None;}
    let dir=app_data_dir()?; let config=dir.join("config.json"); fs::write(&config,config_json).map_err(|e|e.to_string())?;
    let arg=config.to_string_lossy().to_string();
    let command=app.shell().sidecar("sing-box").map_err(|e|e.to_string())?.args(["run","-c",arg.as_str()]);
    let (mut events,child)=command.spawn().map_err(|e|e.to_string())?; let pid=child.pid();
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
                    if let Ok(mut i)=shared.0.lock(){if i.pid==Some(pid){i.child=None;i.pid=None;i.status=if payload.code.unwrap_or(1)==0{"disconnected"}else{"error"}.into();if payload.code.unwrap_or(1)!=0{i.last_error=Some(format!("sing-box exited with code {:?}",payload.code));i.health="unreachable".into();}}}break;
                },
                _=>{}
            }
        }
    });
    let shared=Arc::clone(&state);let handle=app.clone();
    std::thread::spawn(move||{
        std::thread::sleep(Duration::from_millis(700));
        let result=probe_proxy();
        if let Ok(mut i)=shared.0.lock(){
            if i.pid==Some(pid){
                match result{Ok(())=>{i.status="connected".into();i.health="healthy".into();i.health_reason=Some("Proxy HTTP probe succeeded".into());i.next_action=None;},
                Err(e)=>{let (reason,action)=map_error(&e);i.status="connected".into();i.health=if e.starts_with("Unreachable"){"unreachable"}else{"degraded"}.into();i.health_reason=Some(reason.clone());i.next_action=Some(action);i.last_error=Some(reason);}}
            }
        }
        let _=handle.emit("singbox-health-updated",());
    });
    Ok(format!("sing-box started (PID {pid}); checking upstream proxy health."))
}
#[tauri::command] fn reprobe_core(app:tauri::AppHandle,state:State<'_,Arc<CoreState>>)->Result<String,String>{    let pid={let mut i=state.0.lock().map_err(|e|e.to_string())?;if i.pid.is_none(){return Err("Start sing-box before probing.".into())}i.health="checking".into();i.health_reason=None;i.next_action=None;i.pid.unwrap()};    let shared=Arc::clone(&state);let handle=app.clone();    std::thread::spawn(move||{let result=probe_proxy();if let Ok(mut i)=shared.0.lock(){if i.pid==Some(pid){match result{Ok(())=>{i.health="healthy".into();i.health_reason=Some("Proxy HTTP probe succeeded".into());i.next_action=None;i.last_error=None;},Err(e)=>{let (reason,action)=map_error(&e);i.health=if e.starts_with("Unreachable"){"unreachable"}else{"degraded"}.into();i.health_reason=Some(reason.clone());i.next_action=Some(action);i.last_error=Some(reason);}}}}let _=handle.emit("singbox-health-updated",());});    Ok("Proxy health check started.".into())}#[tauri::command] fn stop_core(state:State<'_,Arc<CoreState>>)->Result<String,String>{
    let mut i=state.0.lock().map_err(|e|e.to_string())?;if let Some(child)=i.child.take(){child.kill().map_err(|e|e.to_string())?;}
    i.pid=None;i.status="disconnected".into();i.health="unknown".into();i.health_reason=None;i.next_action=None;i.last_error=None;Ok("sing-box stopped.".into())
}
#[tauri::command] fn get_core_status(state:State<'_,Arc<CoreState>>)->Result<CoreStatus,String>{
    let i=state.0.lock().map_err(|e|e.to_string())?;
    Ok(CoreStatus{status:i.status.clone(),pid:i.pid,last_error:i.last_error.clone(),health:i.health.clone(),health_reason:i.health_reason.clone(),next_action:i.next_action.clone()})
}
pub fn run(){
    let app=tauri::Builder::default().plugin(tauri_plugin_shell::init()).plugin(tauri_plugin_updater::Builder::new().build()).plugin(tauri_plugin_process::init())
    .manage(Arc::new(CoreState::default())).invoke_handler(tauri::generate_handler![start_core,stop_core,get_core_status,load_profiles,save_profiles,get_logs,clear_logs,reprobe_core])
    .build(tauri::generate_context!()).expect("ELIO Connect failed to build");
    app.run(|handle,event|{if let RunEvent::Exit=event{if let Some(state)=handle.try_state::<Arc<CoreState>>(){if let Ok(mut i)=state.0.lock(){if let Some(child)=i.child.take(){let _=child.kill();}i.pid=None;i.status="disconnected".into();}}}});
}
