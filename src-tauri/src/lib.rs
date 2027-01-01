use serde::Serialize;
use std::{fs, path::PathBuf, sync::{Arc, Mutex}};
use tauri::{Manager, RunEvent, State};
use tauri_plugin_shell::{process::{CommandChild, CommandEvent}, ShellExt};

#[derive(Clone, Serialize)]
#[serde(rename_all = "lowercase")]
struct CoreStatus {
    status: String,
    pid: Option<u32>,
    last_error: Option<String>,
}

struct CoreInner {
    child: Option<CommandChild>,
    status: String,
    pid: Option<u32>,
    last_error: Option<String>,
}

struct CoreState(Mutex<CoreInner>);

impl Default for CoreState {
    fn default() -> Self {
        Self(Mutex::new(CoreInner {
            child: None,
            status: "disconnected".into(),
            pid: None,
            last_error: None,
        }))
    }
}


fn app_data_dir() -> Result<PathBuf, String> {
    let root = std::env::var_os("APPDATA").map(PathBuf::from)
        .ok_or_else(|| "Windows APPDATA directory is unavailable.".to_string())?;
    let dir = root.join("com.eliontode.elio-connect");
    fs::create_dir_all(&dir).map_err(|e| format!("Could not create app data directory: {e}"))?;
    Ok(dir)
}

#[tauri::command]
fn load_profiles() -> Result<String, String> {
    let path = app_data_dir()?.join("profiles.json");
    if !path.exists() {
        fs::write(&path, "[]").map_err(|e| format!("Could not initialize profiles: {e}"))?;
    }
    fs::read_to_string(path).map_err(|e| format!("Could not read saved profiles: {e}"))
}

#[tauri::command]
fn save_profiles(profiles_json: String) -> Result<String, String> {
    let parsed: serde_json::Value = serde_json::from_str(&profiles_json)
        .map_err(|e| format!("Invalid profiles JSON: {e}"))?;
    if !parsed.is_array() {
        return Err("Profiles data must be a JSON array.".into());
    }
    let path = app_data_dir()?.join("profiles.json");
    fs::write(path, serde_json::to_string_pretty(&parsed).map_err(|e| e.to_string())?)
        .map_err(|e| format!("Could not save profiles: {e}"))?;
    Ok("Profiles saved.".into())
}

#[tauri::command]
fn start_core(app: tauri::AppHandle, state: State<'_, Arc<CoreState>>, config_json: String) -> Result<String, String> {
    {
        let mut inner = state.0.lock().map_err(|e| e.to_string())?;
        if inner.child.is_some() {
            return Err("sing-box is already running.".into());
        }
        inner.status = "connecting".into();
        inner.last_error = None;
    }

    let app_data = std::env::var_os("APPDATA").map(PathBuf::from)
        .ok_or_else(|| "Windows APPDATA directory is unavailable.".to_string())?;
    let config_dir = app_data.join("com.eliontode.elio-connect");
    fs::create_dir_all(&config_dir).map_err(|e| {
        let message = format!("Could not create config directory: {e}");
        if let Ok(mut inner) = state.0.lock() { inner.status = "error".into(); inner.last_error = Some(message.clone()); }
        message
    })?;
    let config_path = config_dir.join("config.json");
    fs::write(&config_path, config_json).map_err(|e| {
        let message = format!("Could not write sing-box config: {e}");
        if let Ok(mut inner) = state.0.lock() { inner.status = "error".into(); inner.last_error = Some(message.clone()); }
        message
    })?;

    let config_arg = config_path.to_string_lossy().to_string();
    let command = app.shell().sidecar("sing-box")
        .map_err(|e| format!("Could not locate bundled sing-box sidecar: {e}"))?
        .args(["run", "-c", config_arg.as_str()]);
    let (events, child) = command.spawn().map_err(|e| {
        let message = format!("Failed to start sing-box: {e}");
        if let Ok(mut inner) = state.0.lock() { inner.status = "error".into(); inner.last_error = Some(message.clone()); }
        message
    })?;
    let pid = child.pid();
    {
        let mut inner = state.0.lock().map_err(|e| e.to_string())?;
        inner.pid = Some(pid);
        inner.child = Some(child);
        inner.status = "connected".into();
    }

    let shared = Arc::clone(&state);
    tauri::async_runtime::spawn(async move {
        let mut receiver = events;
        while let Some(event) = receiver.recv().await {
            match event {
                CommandEvent::Terminated(payload) => {
                    if let Ok(mut inner) = shared.0.lock() {
                        if inner.pid == Some(pid) {
                            inner.child = None;
                            inner.pid = None;
                            if payload.code.unwrap_or(1) == 0 {
                                inner.status = "disconnected".into();
                            } else {
                                inner.status = "error".into();
                                inner.last_error = Some(format!("sing-box exited with code {:?}.", payload.code));
                            }
                        }
                    }
                    break;
                }
                CommandEvent::Error(message) => {
                    if let Ok(mut inner) = shared.0.lock() {
                        if inner.pid == Some(pid) {
                            inner.status = "error".into();
                            inner.last_error = Some(message);
                        }
                    }
                }
                _ => {}
            }
        }
    });

    Ok(format!("sing-box process started (PID {pid}). The direct test outbound is ready; this does not create an encrypted proxy tunnel."))
}

#[tauri::command]
fn stop_core(state: State<'_, Arc<CoreState>>) -> Result<String, String> {
    let mut inner = state.0.lock().map_err(|e| e.to_string())?;
    if let Some(child) = inner.child.take() {
        child.kill().map_err(|e| {
            let message = format!("Could not stop sing-box: {e}");
            inner.status = "error".into();
            inner.last_error = Some(message.clone());
            message
        })?;
    }
    inner.pid = None;
    inner.status = "disconnected".into();
    inner.last_error = None;
    Ok("sing-box stopped.".into())
}

#[tauri::command]
fn get_core_status(state: State<'_, Arc<CoreState>>) -> Result<CoreStatus, String> {
    let inner = state.0.lock().map_err(|e| e.to_string())?;
    Ok(CoreStatus {
        status: inner.status.clone(),
        pid: inner.pid,
        last_error: inner.last_error.clone(),
    })
}

pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .manage(Arc::new(CoreState::default()))
        .invoke_handler(tauri::generate_handler![start_core, stop_core, get_core_status, load_profiles, save_profiles])
        .build(tauri::generate_context!())
        .expect("ELIO Connect failed to build");
    app.run(|handle, event| {
        if let RunEvent::Exit = event {
            if let Some(state) = handle.try_state::<Arc<CoreState>>() {
                if let Ok(mut inner) = state.0.lock() {
                    if let Some(child) = inner.child.take() {
                        let _ = child.kill();
                    }
                    inner.pid = None;
                    inner.status = "disconnected".into();
                }
            }
        }
    });
}
