//! `sys_*` commands (`TAURI_COMMANDS.md` §2.13) plus `policy_*` (§2.12) and `update_*` (§2.13),
//! all proxied to the Agent. `sys_unlock_admin` caches the admin token in `AppState` for the
//! `kiosk_*` commands; `sys_set_locale` emits `kiosk://localeChanged`; `sys_log_client_error` is
//! fire-and-forget (logged locally at target `webview`, forwarded without waiting).

use std::sync::Arc;

use clubshell_protocol::commands::{
    names, CallAdminCategory, ClientErrorLevel, OkResponse, PolicyReloadRequest,
    PolicyReloadResponse, ResetProfileResult, ScheduledResult, SetVolumeRequest,
    SysAckAdminMessageRequest, SysAdminDesktopRequest, SysCallAdminRequest, SysCallAdminResponse,
    SysHardwareRequest, SysLockScreenRequest, SysLogClientErrorRequest, SysPowerRequest,
    SysResetProfileRequest, SysSetLocaleRequest, SysSetLocaleResponse, SysStaffSignInRequest,
    SysStaffSignInResponse, SysUnlockAdminRequest, SysUnlockAdminResponse, UpdateApplyRequest,
    UpdateApplyResponse, UpdateCheckResponse, UpdateComponent, VolumeState, PrivateReleasePromptResponse, PrivateReleaseDecisionRequest,
};
use clubshell_protocol::pc::{HardwareInfo, PcInfo, PcMetrics, Policy};
use clubshell_protocol::user::Locale;
use tauri::{AppHandle, State};
use uuid::Uuid;

use super::settings::LOCALE_CHANGED_EVENT;
use super::{emit, truncate, validate};
use crate::state::{AppState, CmdResult, ShellError};

const CALL_ADMIN_MESSAGE_MAX: usize = 500;
const REASON_MAX: usize = 200;
/// `delaySec` for reboot/shutdown (1 h).
const POWER_DELAY_MAX: i32 = 3600;
const ADMIN_PIN_MAX: usize = 32;
/// Client error fields are truncated, not rejected: a log line must never fail to be written.
const CLIENT_ERROR_MESSAGE_MAX: usize = 4000;
const CLIENT_ERROR_STACK_MAX: usize = 16_000;
const CLIENT_ERROR_ROUTE_MAX: usize = 200;

// ───────────────────────────── sys ─────────────────────────────

/// `sys_pc_info` → `sys.pcInfo`.
#[tauri::command]
pub async fn sys_pc_info(state: State<'_, AppState>) -> CmdResult<PcInfo> {
    state.agent.request(names::sys::PC_INFO, &()).await
}

/// `sys_hardware` → `sys.hardware`; `refresh` forces a rescan.
#[tauri::command]
pub async fn sys_hardware(
    state: State<'_, AppState>,
    refresh: Option<bool>,
) -> CmdResult<HardwareInfo> {
    state
        .agent
        .request(names::sys::HARDWARE, &SysHardwareRequest { refresh })
        .await
}

/// `sys_metrics` → `sys.metrics` (last sample; continuous samples arrive as `agent://sys.metrics`).
#[tauri::command]
pub async fn sys_metrics(state: State<'_, AppState>) -> CmdResult<PcMetrics> {
    state.agent.request(names::sys::METRICS, &()).await
}

/// `sys_call_admin` → `sys.callAdmin` (Agent rate-limits to 1 per 30 s).
#[tauri::command]
pub async fn sys_call_admin(
    state: State<'_, AppState>,
    category: CallAdminCategory,
    message: Option<String>,
) -> CmdResult<SysCallAdminResponse> {
    let message = validate::optional_text("message", message, CALL_ADMIN_MESSAGE_MAX)?;
    let resp: SysCallAdminResponse = state
        .agent
        .request(
            names::sys::CALL_ADMIN,
            &SysCallAdminRequest { category, message },
        )
        .await?;
    tracing::info!(category = %category, ticket_id = %resp.ticket_id, queue_position = ?resp.queue_position, "admin called");
    Ok(resp)
}

/// `sys_reboot` → `sys.reboot`.
#[tauri::command]
pub async fn sys_reboot(
    state: State<'_, AppState>,
    delay_sec: Option<i32>,
    reason: Option<String>,
) -> CmdResult<ScheduledResult> {
    let req = validate_power(delay_sec, reason)?;
    tracing::warn!(delay_sec = ?req.delay_sec, reason = ?req.reason, "reboot requested");
    state.agent.request(names::sys::REBOOT, &req).await
}

/// `sys_reset_profile` → `sys.resetProfile` (SHELL_CHANGES 76): needs the unexpired token from
/// `sys_unlock_admin`. The Agent closes the games, stops this Shell for the reset and starts it again
/// in the same session; the answer comes as soon as the reset started.
#[tauri::command]
pub async fn sys_reset_profile(
    state: State<'_, AppState>,
    admin_token: String,
) -> CmdResult<ResetProfileResult> {
    if !state.admin_token_valid(&admin_token) {
        tracing::warn!("sys_reset_profile rejected: invalid or expired admin token");
        return Err(ShellError::unauthorized("invalid or expired admin token"));
    }
    tracing::warn!("player profile reset requested from the administrator menu");
    state
        .agent
        .request(
            names::sys::RESET_PROFILE,
            &SysResetProfileRequest { admin_token },
        )
        .await
}

/// `sys_shutdown` → `sys.shutdown`.
#[tauri::command]
pub async fn sys_shutdown(
    state: State<'_, AppState>,
    delay_sec: Option<i32>,
    reason: Option<String>,
) -> CmdResult<ScheduledResult> {
    let req = validate_power(delay_sec, reason)?;
    tracing::warn!(delay_sec = ?req.delay_sec, reason = ?req.reason, "shutdown requested");
    state.agent.request(names::sys::SHUTDOWN, &req).await
}

/// `sys_lock_screen` → `sys.lockScreen` (locks the session when one is active, else the idle overlay).
#[tauri::command]
pub async fn sys_lock_screen(
    state: State<'_, AppState>,
    reason: Option<String>,
) -> CmdResult<OkResponse> {
    let reason = validate::optional_text("reason", reason, REASON_MAX)?;
    state
        .agent
        .request(names::sys::LOCK_SCREEN, &SysLockScreenRequest { reason })
        .await
}

/// `sys_set_volume` → `sys.setVolume`; `level` 0–100, `muted` unchanged when absent. The confirmed
/// value is also applied in the player's session (the Agent in session 0 often has no endpoint).
#[tauri::command]
pub async fn sys_set_volume(
    state: State<'_, AppState>,
    level: i32,
    muted: Option<bool>,
) -> CmdResult<VolumeState> {
    validate::range("level", level, 0, 100)?;
    let applied: VolumeState = state
        .agent
        .request(names::sys::SET_VOLUME, &SetVolumeRequest { level, muted })
        .await?;
    super::pc::audio::set_volume(applied.level, applied.muted);
    Ok(applied)
}

/// `sys_set_locale` → `sys.setLocale`, then `kiosk://localeChanged`.
#[tauri::command]
pub async fn sys_set_locale(
    app: AppHandle,
    state: State<'_, AppState>,
    locale: Locale,
) -> CmdResult<SysSetLocaleResponse> {
    let _ = locale;
    let locale = Locale::Ru;
    let resp: SysSetLocaleResponse = state
        .agent
        .request(names::sys::SET_LOCALE, &SysSetLocaleRequest { locale })
        .await?;
    tracing::info!(locale = %resp.locale, "locale changed");
    emit(&app, LOCALE_CHANGED_EVENT, resp);
    Ok(resp)
}

/// `sys_unlock_admin` → `sys.unlockAdmin`; the returned token is cached for `kiosk_exit` /
/// `kiosk_set_guard` / `kiosk_set_fullscreen` until it expires. The PIN is validated by the Agent
/// (also when `shell.json → kiosk.adminPinHash` is set) and never logged.
#[tauri::command]
pub async fn sys_unlock_admin(
    state: State<'_, AppState>,
    pin: String,
) -> CmdResult<SysUnlockAdminResponse> {
    let pin = pin.trim().to_owned();
    if pin.is_empty() {
        return Err(ShellError::validation("pin", "required"));
    }
    if pin.chars().count() > ADMIN_PIN_MAX {
        return Err(ShellError::validation(
            "pin",
            &format!("must be at most {ADMIN_PIN_MAX} characters"),
        ));
    }
    let resp: SysUnlockAdminResponse = state
        .agent
        .request(names::sys::UNLOCK_ADMIN, &SysUnlockAdminRequest { pin })
        .await?;
    state.set_admin_unlock(resp.admin_token.clone(), resp.expires_at);
    tracing::info!(expires_at = %resp.expires_at, "admin unlock granted");
    Ok(resp)
}

#[derive(serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadPolicyView {
    pub allow_guest_downloads: bool,
    pub effective_allowed: bool,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct SetDownloadPolicyRequest {
    allow_guest_downloads: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    username: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    password: Option<String>,
}

/// The native Agent authorizes this request, not the webview.
#[tauri::command]
pub async fn sys_download_policy(state: State<'_, AppState>) -> CmdResult<DownloadPolicyView> {
    state.agent.request(names::sys::DOWNLOAD_POLICY, &()).await
}

/// Change only the signed, currently connected PC's guest permission.
#[tauri::command]
pub async fn sys_set_download_policy(
    state: State<'_, AppState>,
    allow_guest_downloads: bool,
    username: Option<String>,
    password: Option<String>,
) -> CmdResult<DownloadPolicyView> {
    if username.is_some() != password.is_some()
        || username.as_ref().is_some_and(|s| s.trim().is_empty() || s.chars().count() > 32)
        || password.as_ref().is_some_and(|s| s.is_empty() || s.chars().count() > 128)
    {
        return Err(ShellError::unauthorized("administrator credentials required"));
    }
    state.agent.request(names::sys::SET_DOWNLOAD_POLICY, &SetDownloadPolicyRequest {
        allow_guest_downloads, username, password
    }).await
}
/// Validate credential shape only; the Agent and server decide the actual administrator role.
pub(crate) fn validate_admin_credentials(username: String, password: String) -> CmdResult<SysAdminDesktopRequest> {
    let username = username.trim();
    if username.is_empty() || username.chars().count() > 32
        || password.is_empty() || password.chars().count() > 128
    {
        return Err(ShellError::unauthorized("administrator credentials required"));
    }
    Ok(SysAdminDesktopRequest { username: username.to_owned(), password, desktop_pin: None, current_admin_session: false })
}

/// Fresh club administrator login. The trusted local Agent opens maintenance after verifying
/// the password with the club server; the webview never receives an admin capability/token.
/// A failed or unavailable server leaves the kiosk intact. Local PIN recovery is independent.
#[tauri::command]
pub async fn sys_admin_desktop(
    state: State<'_, AppState>,
    kiosk: State<'_, Arc<crate::kiosk::Kiosk>>,
    username: String,
    password: String,
    desktop_pin: Option<String>,
    current_admin_session: Option<bool>,
) -> CmdResult<()> {
    let request = if current_admin_session.unwrap_or(false) {
        if desktop_pin.is_some() || !username.is_empty() || !password.is_empty() {
            return Err(ShellError::unauthorized("mixed authorization modes"));
        }
        SysAdminDesktopRequest { username, password, desktop_pin: None, current_admin_session: true }
    } else if let Some(pin) = desktop_pin {
        if pin.len() != 5 || !pin.bytes().all(|c| c.is_ascii_digit()) || !username.is_empty() || !password.is_empty() {
            return Err(ShellError::unauthorized("desktop PIN required"));
        }
        SysAdminDesktopRequest { username, password, desktop_pin: Some(pin), current_admin_session: false }
    } else {
        validate_admin_credentials(username, password)?
    };
    let resp: OkResponse = state
        .agent
        .request(names::sys::ADMIN_DESKTOP, &request)
        .await?;
    if !resp.ok {
        return Err(ShellError::unauthorized(
            "administrator verification was refused",
        ));
    }
    tracing::info!("verified administrator desktop (no timed expiry)");
    kiosk.exit_to_private_desktop();
    Ok(())
}

/// `sys_staff_sign_in` → `sys.staffSignIn`: a staff member's PIN from the admin console (4–8
/// digits, checked by the server through the Agent, never logged). On success the Agent signs the
/// kiosk out of Windows a moment later, so the staff member can sign in to their own account; the
/// Shell only shows the answer until then. `minutes` = length of the maintenance window (`null` =
/// the Agent's default).
#[tauri::command]
pub async fn sys_staff_sign_in(
    state: State<'_, AppState>,
    pin: String,
    minutes: Option<i32>,
) -> CmdResult<SysStaffSignInResponse> {
    let pin = validate_staff_pin(&pin)?;
    if let Some(m) = minutes {
        if !(1..=480).contains(&m) {
            return Err(ShellError::validation("minutes", "range"));
        }
    }
    let resp: SysStaffSignInResponse = state
        .agent
        .request(
            names::sys::STAFF_SIGN_IN,
            &SysStaffSignInRequest { pin, minutes },
        )
        .await?;
    tracing::warn!(until = %resp.until, "staff Windows sign-in: the kiosk is about to be signed out");
    Ok(resp)
}

/// A staff PIN is 4–8 ASCII digits (the admin console's rule), trimmed.
fn validate_staff_pin(pin: &str) -> CmdResult<String> {
    let pin = pin.trim();
    if !(4..=8).contains(&pin.len()) || !pin.bytes().all(|b| b.is_ascii_digit()) {
        return Err(ShellError::validation("pin", "digits4to8"));
    }
    Ok(pin.to_owned())
}

/// `sys_ack_admin_message` → `sys.ackAdminMessage`.
#[tauri::command]
pub async fn sys_ack_admin_message(state: State<'_, AppState>, id: Uuid) -> CmdResult<OkResponse> {
    if id.is_nil() {
        return Err(ShellError::validation("id", "required"));
    }
    state
        .agent
        .request(
            names::sys::ACK_ADMIN_MESSAGE,
            &SysAckAdminMessageRequest { id },
        )
        .await
}

/// `sys_log_client_error` → `sys.logClientError`, fire-and-forget: written to the shell log
/// (target `webview`) and forwarded on a background task; resolves with `null` immediately.
#[tauri::command]
pub async fn sys_log_client_error(
    state: State<'_, AppState>,
    e: SysLogClientErrorRequest,
) -> CmdResult<()> {
    let req = SysLogClientErrorRequest {
        level: e.level,
        message: truncate(e.message.trim(), CLIENT_ERROR_MESSAGE_MAX),
        stack: e
            .stack
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| truncate(s, CLIENT_ERROR_STACK_MAX)),
        route: e
            .route
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| truncate(s, CLIENT_ERROR_ROUTE_MAX)),
    };
    match req.level {
        ClientErrorLevel::Error => {
            tracing::error!(target: "webview", route = ?req.route, stack = ?req.stack, "{}", req.message)
        }
        ClientErrorLevel::Warn => {
            tracing::warn!(target: "webview", route = ?req.route, stack = ?req.stack, "{}", req.message)
        }
    }
    let agent = Arc::clone(&state.agent);
    tauri::async_runtime::spawn(async move {
        let payload = serde_json::to_value(&req).ok();
        if let Err(err) = agent
            .request_raw(names::sys::LOG_CLIENT_ERROR, payload)
            .await
        {
            tracing::debug!(error = %err, "client error not forwarded to the agent");
        }
    });
    Ok(())
}

fn validate_power(delay_sec: Option<i32>, reason: Option<String>) -> CmdResult<SysPowerRequest> {
    validate::optional_range("delaySec", delay_sec, 0, POWER_DELAY_MAX)?;
    let reason = validate::optional_text("reason", reason, REASON_MAX)?;
    Ok(SysPowerRequest { delay_sec, reason })
}

// ───────────────────────────── policy (§2.12) ─────────────────────────────

/// `policy_get` → `policy.get`.
#[tauri::command]
pub async fn policy_get(state: State<'_, AppState>) -> CmdResult<Policy> {
    state.agent.request(names::policy::GET, &()).await
}

/// `policy_reload` → `policy.reload`; `force` bypasses the ETag cache.
#[tauri::command]
pub async fn policy_reload(
    state: State<'_, AppState>,
    force: Option<bool>,
) -> CmdResult<PolicyReloadResponse> {
    let resp: PolicyReloadResponse = state
        .agent
        .request(names::policy::RELOAD, &PolicyReloadRequest { force })
        .await?;
    tracing::info!(version = resp.policy.version, source = %resp.source, applied = resp.applied, changed = ?resp.changed, "policy reloaded");
    Ok(resp)
}

// ───────────────────────────── update (§2.13) ─────────────────────────────

/// `update_check` → `update.check`.
#[tauri::command]
pub async fn update_check(state: State<'_, AppState>) -> CmdResult<UpdateCheckResponse> {
    state.agent.request(names::update::CHECK, &()).await
}

/// `update_apply` → `update.apply`.
#[tauri::command]
pub async fn update_apply(
    state: State<'_, AppState>,
    component: UpdateComponent,
) -> CmdResult<UpdateApplyResponse> {
    let resp: UpdateApplyResponse = state
        .agent
        .request(names::update::APPLY, &UpdateApplyRequest { component })
        .await?;
    tracing::info!(component = %component, scheduled = resp.scheduled, at = ?resp.at, "update apply requested");
    Ok(resp)
}

/// Read the current verified release prompt.
#[tauri::command]
pub async fn private_update_prompt(state: State<'_, AppState>) -> CmdResult<PrivateReleasePromptResponse> {
    state.agent.request(names::update::PRIVATE_PROMPT, &()).await
}

/// Open only the installed local administrator helper, never a remote executable or arbitrary path.
#[cfg(windows)]
fn open_verified_upgrade_helper(release_id: &str) -> CmdResult<()> {
    use std::os::windows::ffi::OsStringExt;
    use windows::Win32::System::SystemInformation::GetSystemDirectoryW;
    if release_id.len() != 64 || !release_id.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)) {
        return Err(ShellError::unauthorized("invalid release ID"));
    }
    let own = std::env::current_exe().map_err(|_| ShellError::internal("installed path unavailable"))?;
    let shell = own.parent().ok_or_else(|| ShellError::internal("installed path unavailable"))?;
    let root = shell.parent().ok_or_else(|| ShellError::internal("installed path unavailable"))?;
    if shell.file_name().and_then(|v|v.to_str()) != Some("Shell") || root.file_name().and_then(|v|v.to_str()) != Some("ClubShell") {
        return Err(ShellError::internal("only the installed application may open the upgrade helper"));
    }
    let script = root.join("Agent").join("Install").join("apply-private-upgrade-visible.ps1");
    if !script.is_file() { return Err(ShellError::internal("local upgrade helper unavailable")); }
    let mut buf = [0u16; 32768];
    let n = unsafe { GetSystemDirectoryW(Some(&mut buf)) } as usize;
    if n == 0 || n >= buf.len() { return Err(ShellError::internal("Windows system path unavailable")); }
    let ps = std::path::PathBuf::from(std::ffi::OsString::from_wide(&buf[..n])).join("WindowsPowerShell").join("v1.0").join("powershell.exe");
    use std::os::windows::process::CommandExt;
    let status = std::process::Command::new(ps).creation_flags(0x08000000).arg("-NoProfile").arg("-WindowStyle").arg("Hidden").arg("-ExecutionPolicy").arg("RemoteSigned").arg("-File").arg(script).arg("-ReleaseId").arg(release_id).arg("-InstallConfirmed")
        .status().map_err(|_| ShellError::internal("could not start the local administrator helper"))?;
    if !status.success() {
        return Err(ShellError::internal(match status.code() {
            Some(1618) => "an update is already in progress",
            Some(1223) => "Windows administrator authorization was cancelled",
            _ => "local update did not complete; check Windows administrator authorization or verification",
        }));
    }
    Ok(())
}

/// Record local consent first; only then open the local Windows administrator prompt. No automatic MSI authority.
#[tauri::command]
pub async fn private_update_decide(state: State<'_, AppState>, release_id: String, action: String) -> CmdResult<OkResponse> {
    let resp: OkResponse = state.agent.request(names::update::PRIVATE_DECISION, &PrivateReleaseDecisionRequest { release_id: release_id.clone(), action: action.clone() }).await?;
    #[cfg(windows)]
    if resp.ok && action == "install" {
        // Keep the request pending through UAC and the elevated helper's lifetime.
        // The protected installer lock remains the independent cross-process guard.
        use std::sync::atomic::{AtomicBool, Ordering};
        static ACTIVE: AtomicBool = AtomicBool::new(false);
        if ACTIVE.swap(true, Ordering::AcqRel) {
            return Err(ShellError::internal("an update helper is already open"));
        }
        let (tx, rx) = tokio::sync::oneshot::channel();
        // A detached OS thread avoids blocking the shell's async-runtime shutdown
        // when Windows Installer replaces the shell executable during the upgrade.
        if std::thread::Builder::new().name("local-update-helper".into()).spawn(move || {
            struct ActiveGuard;
            impl Drop for ActiveGuard {
                fn drop(&mut self) { ACTIVE.store(false, Ordering::Release); }
            }
            let _guard = ActiveGuard;
            let result = open_verified_upgrade_helper(&release_id);
            let _ = tx.send(result);
        }).is_err() {
            ACTIVE.store(false, Ordering::Release);
            return Err(ShellError::internal("local update helper unavailable"));
        }
        rx.await.map_err(|_| ShellError::internal("local update helper unavailable"))??;
    }
    Ok(resp)
}
#[cfg(test)]
mod tests {

    #[test]
    fn a_staff_pin_is_four_to_eight_digits() {
        assert_eq!(super::validate_staff_pin(" 2468 ").unwrap(), "2468");
        assert_eq!(super::validate_staff_pin("12345678").unwrap(), "12345678");
        for bad in ["123", "123456789", "12a4", "１２３４", ""] {
            assert!(super::validate_staff_pin(bad).is_err(), "{bad}");
        }
    }
    use super::*;

    #[test]
    fn power_request_is_checked() {
        assert!(validate_power(Some(-1), None).is_err());
        assert!(validate_power(Some(POWER_DELAY_MAX + 1), None).is_err());
        let ok = validate_power(Some(30), Some("  admin  ".into())).unwrap();
        assert_eq!(
            (ok.delay_sec, ok.reason.as_deref()),
            (Some(30), Some("admin"))
        );
        assert_eq!(
            validate_power(None, None).unwrap(),
            SysPowerRequest::default()
        );
    }
}
