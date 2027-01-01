use serde_json::{json, Value};
use tauri::State;
use uuid::Uuid;

use crate::state::{AppState, CmdResult};

/// Request metadata is sent only through the local Agent pipe; the link itself is not sent to the server.
#[tauri::command]
pub async fn downloads_request(state: State<'_, AppState>, url: String, file_name: String) -> CmdResult<Value> {
    state.agent.request("downloads.request", &json!({"url":url,"fileName":file_name})).await
}

#[tauri::command]
pub async fn downloads_status(state: State<'_, AppState>, id: Uuid) -> CmdResult<Value> {
    state.agent.request("downloads.status", &json!({"id":id})).await
}

#[tauri::command]
pub async fn downloads_approve_local(state: State<'_, AppState>, id: Uuid, username: String, password: String) -> CmdResult<Value> {
    let credentials = super::system::validate_admin_credentials(username, password)?;
    state.agent.request("downloads.approveLocal", &json!({"id":id,"username":credentials.username,"password":credentials.password})).await
}

#[tauri::command]
pub async fn downloads_cancel(state: State<'_, AppState>, id: Uuid) -> CmdResult<Value> {
    state.agent.request("downloads.cancel", &json!({"id":id})).await
}
