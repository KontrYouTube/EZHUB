//! `apps_*` commands (`TAURI_COMMANDS.md` §2.4) → `apps.*` IPC messages. `apps_launch` shares
//! `AppState::launch_lock` with `games_launch` (one launch at a time).
//!
//! SHELL_CHANGES 87: a program the Agent starts opens under the Shell, and the foreground guard takes the screen back
//! within 250 ms. So `apps_launch` gives Windows' leave while the Shell still owns the foreground, hands the
//! foreground off to the program like the dock does, and brings its window up in the background
//! (`kiosk::front::bring_app`); the command answers at once.
//!
//! An app that runs already is not started a second time: the Agent answers `alreadyRunning` and its window comes to
//! the front (`kiosk::front::front_running_app`). Only when it has no window (it lives in the tray) is it started
//! again (`force`), which makes such an app show one. `apps_kill` asks the app's windows to close, then has the Agent
//! end what is left of it.

use std::sync::Arc;
use std::time::{Duration, Instant};

use clubshell_protocol::commands::{
    names, AppsKillRequest, AppsLaunchRequest, AppsLaunchResponse, AppsListResponse,
    AppsRunningResponse, GamesKillResponse, RunningApp,
};
use clubshell_protocol::error::ErrorCode;
use clubshell_protocol::games::App;
use tauri::State;
use uuid::Uuid;

use super::validate;
use crate::kiosk::{front, open_windows, Kiosk};
use crate::state::{AppState, CmdResult, ShellError};

const ARGS_MAX: usize = 512;
/// How long an app's windows get to close on their own (`WM_CLOSE`) before the Agent ends its processes.
const CLOSE_GRACE: Duration = Duration::from_secs(3);
const CLOSE_POLL: Duration = Duration::from_millis(200);

/// `apps_list` → `apps.list` (unwrapped `items`).
#[tauri::command]
pub async fn apps_list(state: State<'_, AppState>) -> CmdResult<Vec<App>> {
    let mut resp: AppsListResponse = state.agent.request(names::apps::LIST, &()).await?;
    // Read the installed vendor's original icon using the same local extractor as the running-program switcher.
    // No network image lookup or arbitrary path supplied by the webview is involved.
    for app in &mut resp.items {
        if app.icon_url.is_empty() {
            if let Some(icon) = open_windows::icon_for(&app.exe_path) {
                app.icon_url = icon;
            }
        }
    }
    Ok(resp.items)
}

/// `apps_running` → `apps.running` (unwrapped `items`).
#[tauri::command]
pub async fn apps_running(state: State<'_, AppState>) -> CmdResult<Vec<RunningApp>> {
    let resp: AppsRunningResponse = state.agent.request(names::apps::RUNNING, &()).await?;
    Ok(resp.items)
}

/// `apps_launch` → `apps.launch`; a running app is brought to the front instead (`alreadyRunning: true`).
#[tauri::command]
pub async fn apps_launch(
    state: State<'_, AppState>,
    kiosk: State<'_, Arc<Kiosk>>,
    app_id: Uuid,
    args: Option<String>,
) -> CmdResult<AppsLaunchResponse> {
    if app_id.is_nil() {
        return Err(ShellError::validation("appId", "required"));
    }
    let args = validate::optional_text("args", args, ARGS_MAX)?;
    let _launching = state.launch_lock.lock().await;
    // The player just clicked the tile: the Shell owns the foreground and may give it away.
    if !clubshell_winutil::window::allow_set_foreground(None) {
        tracing::debug!("AllowSetForegroundWindow(ASFW_ANY) refused: the Shell is not in front");
    }
    let before = front::current_windows().await;
    let request = |force: Option<bool>| AppsLaunchRequest {
        app_id,
        args: args.clone(),
        force,
        local_faceit_launch: Some(cfg!(windows)),
    };
    let mut resp: AppsLaunchResponse = state
        .agent
        .request(names::apps::LAUNCH, &request(None))
        .await?;
    if resp.already_running {
        let family = family_of(&resp);
        if kiosk.is_game_mode() || front::front_running_app(Arc::clone(&kiosk), family).await {
            tracing::info!(app_id = %app_id, pid = resp.pid, "app already running; brought to the front");
            return Ok(resp);
        }
        if resp.prevent_duplicate {
            return Ok(resp);
        }
        // Running without a window: in the tray. Started again, it shows its window.
        tracing::info!(app_id = %app_id, pid = resp.pid, "app running without a window; started again");
        let again: AppsLaunchResponse = state
            .agent
            .request(names::apps::LAUNCH, &request(Some(true)))
            .await?;
        let mut pids = resp.pids.clone().unwrap_or_default();
        for p in again.pids.iter().flatten() {
            if !pids.contains(p) {
                pids.push(*p);
            }
        }
        resp = AppsLaunchResponse {
            pids: Some(pids),
            already_running: true,
            ..again
        };
    }
    if let Some(path) = resp.local_faceit_path.take() {
        let hash = resp.local_faceit_sha256.take()
            .ok_or_else(|| ShellError::policy_denied("apps.approvalChanged"))?;
        let pid = tauri::async_runtime::spawn_blocking(move || launch_approved_faceit(&path, &hash))
            .await.map_err(|_| ShellError::internal("FACEIT launch worker failed"))??;
        resp.pid = pid;
        resp.pids = Some(vec![pid]);
    }
    tracing::info!(app_id = %app_id, pid = resp.pid, "app launched");
    if let Ok(pid) = u32::try_from(resp.pid) {
        if pid != 0 && !kiosk.is_game_mode() {
            front::bring_app(Arc::clone(&kiosk), pid, family_of(&resp), before);
        }
    }
    Ok(resp)
}

/// `apps_kill` → `apps.kill`: "Close" on a running app. Its windows are asked to close first (up to
/// [`CLOSE_GRACE`]); the Agent then ends every process of the app that is left (never the Shell's, the
/// Agent's or a game's). When the app was the program in front, the Shell takes the screen back.
#[tauri::command]
pub async fn apps_kill(
    state: State<'_, AppState>,
    kiosk: State<'_, Arc<Kiosk>>,
    app_id: Uuid,
) -> CmdResult<GamesKillResponse> {
    if app_id.is_nil() {
        return Err(ShellError::validation("appId", "required"));
    }
    let running: AppsRunningResponse = state.agent.request(names::apps::RUNNING, &()).await?;
    let own = std::process::id();
    let pids: Vec<u32> = running
        .items
        .iter()
        .find(|a| a.app_id == app_id)
        .map(|a| {
            a.pids
                .iter()
                .filter_map(|&p| u32::try_from(p).ok())
                .filter(|&p| p != 0 && p != own)
                .collect()
        })
        .unwrap_or_default();
    let mut asked = 0;
    if !pids.is_empty() {
        let targets = pids.clone();
        asked = tauri::async_runtime::spawn_blocking(move || {
            open_windows::close_program_windows(&targets)
        })
        .await
        .unwrap_or(0);
        let started = Instant::now();
        while asked > 0 && started.elapsed() < CLOSE_GRACE {
            tokio::time::sleep(CLOSE_POLL).await;
            let targets = pids.clone();
            let open = tauri::async_runtime::spawn_blocking(move || {
                open_windows::has_program_window(&targets)
            })
            .await
            .unwrap_or(false);
            if !open {
                break;
            }
        }
    }
    let resp = match state
        .agent
        .request::<_, GamesKillResponse>(names::apps::KILL, &AppsKillRequest { app_id })
        .await
    {
        Ok(resp) => resp,
        // Everything closed on its own already.
        Err(e) if e.code == ErrorCode::NotFound && asked > 0 => GamesKillResponse {
            killed: 0,
            pids: Vec::new(),
        },
        Err(e) => return Err(e),
    };
    tracing::info!(app_id = %app_id, windows = asked, killed = resp.killed, "app closed");
    if kiosk
        .window()
        .hand_off_pid()
        .is_some_and(|p| pids.contains(&p))
    {
        kiosk.end_hand_off();
        let _ = kiosk.window().focus();
    }
    Ok(resp)
}

/// Launch only the exact Agent-approved FACEIT file from the current standard user process.
#[cfg(windows)]
fn launch_approved_faceit(path: &str, digest: &str) -> CmdResult<i32> {
    use sha2::{Digest, Sha256};
    use std::io::Read;
    use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
    use std::path::Path;
    let denied = || ShellError::policy_denied("apps.approvalChanged");
    let expected = std::path::PathBuf::from(std::env::var_os("LOCALAPPDATA").ok_or_else(denied)?)
        .join("FACEIT").join("FACEIT-launcher.exe");
    let expected = expected.to_str().ok_or_else(denied)?;
    if !path.eq_ignore_ascii_case(expected) || digest.len() != 64 || !digest.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(denied());
    }
    let target = Path::new(path);
    for part in target.ancestors() {
        let metadata = std::fs::symlink_metadata(part).map_err(|_| denied())?;
        if metadata.file_attributes() & 0x400 != 0 { return Err(denied()); }
    }
    let mut file = std::fs::OpenOptions::new().read(true).share_mode(1).open(target).map_err(|_| denied())?;
    let size = file.metadata().map_err(|_| denied())?.len();
    if size == 0 || size > 512 * 1024 * 1024 { return Err(denied()); }
    let mut sha = Sha256::new();
    let mut buf = [0u8; 65536];
    loop {
        let n = file.read(&mut buf).map_err(|_| denied())?;
        if n == 0 { break; }
        sha.update(&buf[..n]);
    }
    if !format!("{:x}", sha.finalize()).eq_ignore_ascii_case(digest) { return Err(denied()); }
    // The current desktop user's environment is inherited; no SYSTEM token, alternate credentials, arguments or UAC.
    let child = std::process::Command::new(target)
        .current_dir(target.parent().ok_or_else(denied)?)
        .spawn().map_err(|_| ShellError::internal("Could not start approved FACEIT launcher"))?;
    let pid = i32::try_from(child.id()).map_err(|_| ShellError::internal("Invalid FACEIT process ID"))?;
    drop(file);
    Ok(pid)
}

#[cfg(not(windows))]
fn launch_approved_faceit(_path: &str, _digest: &str) -> CmdResult<i32> {
    Err(ShellError::unsupported())
}

/// Every process of the app in `resp` as `u32`, the main one included.
fn family_of(resp: &AppsLaunchResponse) -> Vec<u32> {
    let mut family: Vec<u32> = resp
        .pids
        .iter()
        .flatten()
        .chain(std::iter::once(&resp.pid))
        .filter_map(|&p| u32::try_from(p).ok())
        .filter(|&p| p != 0)
        .collect();
    family.sort_unstable();
    family.dedup();
    family
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::Utc;

    #[test]
    fn family_has_every_pid_once() {
        let resp = AppsLaunchResponse {
            ok: true,
            pid: 7,
            started_at: Utc::now(),
            already_running: true,
            pids: Some(vec![9, 7, 0, -1]),
            local_faceit_path: None,
            local_faceit_sha256: None,
            prevent_duplicate: false,
        };
        assert_eq!(family_of(&resp), vec![7, 9]);
    }
}
