use std::sync::Arc;
use tauri::State;
use crate::core::{LayoutPreferences, QuickSnippet, RecentProject, Result, ServerConfig, SshKey};
use crate::security::KeyringService;
use crate::storage::StorageService;
use crate::AppState;

pub const MASKED_SSH_KEY_MARKER: &str = "[SECURED IN KEYRING]";

pub fn ssh_key_private_keyring_id(id: &str) -> String {
    format!("sshkey:{}:private", id)
}

pub fn ssh_key_passphrase_keyring_id(id: &str) -> String {
    format!("sshkey:{}:passphrase", id)
}

fn mask_ssh_key_preview(raw: &str) -> String {
    if raw.contains(MASKED_SSH_KEY_MARKER) {
        return raw.to_string();
    }
    let header = raw
        .lines()
        .next()
        .map(|l| l.trim())
        .filter(|l| !l.is_empty())
        .unwrap_or("-----BEGIN PRIVATE KEY-----");
    format!("{}\n{}", header, MASKED_SSH_KEY_MARKER)
}

pub fn migrate_plaintext_ssh_keys_to_keyring(storage: &StorageService, keyring: &KeyringService) {
    let Ok(keys) = storage.get_ssh_keys() else {
        return;
    };
    for key in keys {
        let mut needs_redact = false;
        if !key.private_key.is_empty()
            && !key.private_key.contains(MASKED_SSH_KEY_MARKER)
            && keyring
                .set_secret(&ssh_key_private_keyring_id(&key.id), &key.private_key)
                .is_ok()
        {
            needs_redact = true;
        }
        let has_pass = if let Some(ref pass) = key.passphrase {
            if !pass.is_empty() {
                let _ = keyring.set_secret(&ssh_key_passphrase_keyring_id(&key.id), pass);
                needs_redact = true;
                true
            } else {
                key.has_passphrase.unwrap_or(false)
            }
        } else {
            key.has_passphrase.unwrap_or(false)
        };

        if needs_redact {
            let redacted = SshKey {
                id: key.id.clone(),
                name: key.name.clone(),
                private_key: mask_ssh_key_preview(&key.private_key),
                passphrase: None,
                public_key: key.public_key.clone(),
                has_passphrase: Some(has_pass),
                created_at: key.created_at,
                updated_at: key.updated_at,
            };
            let _ = storage.save_ssh_key(&redacted);
        }
    }
}

#[tauri::command]
pub fn get_servers(state: State<'_, Arc<AppState>>) -> Result<Vec<ServerConfig>> {
    state.storage.get_servers()
}

#[tauri::command]
pub fn save_server(
    server: ServerConfig,
    secret: Option<String>,
    state: State<'_, Arc<AppState>>,
) -> Result<()> {
    state.storage.save_server(&server)?;
    if let Some(sec) = secret {
        state.keyring.set_secret(&server.id, &sec)?;
    }
    Ok(())
}

#[tauri::command]
pub fn delete_server(id: String, state: State<'_, Arc<AppState>>) -> Result<()> {
    state.storage.delete_server(&id)?;
    let _ = state.keyring.delete_secret(&id);
    Ok(())
}

#[tauri::command]
pub fn get_recent_projects(limit: usize, state: State<'_, Arc<AppState>>) -> Result<Vec<RecentProject>> {
    state.storage.get_recent_projects(limit)
}

#[tauri::command]
pub fn add_recent_project(project: RecentProject, state: State<'_, Arc<AppState>>) -> Result<()> {
    state.storage.add_recent_project(&project)
}

#[tauri::command]
pub fn remove_recent_project(id: String, state: State<'_, Arc<AppState>>) -> Result<()> {
    state.storage.remove_recent_project(&id)
}

#[tauri::command]
pub fn get_preference(key: String, state: State<'_, Arc<AppState>>) -> Result<Option<String>> {
    state.storage.get_preference(&key)
}

#[tauri::command]
pub fn set_preference(key: String, value: String, state: State<'_, Arc<AppState>>) -> Result<()> {
    state.storage.set_preference(&key, &value)
}

#[tauri::command]
pub fn get_layout_preferences(state: State<'_, Arc<AppState>>) -> Result<LayoutPreferences> {
    state.storage.get_layout_preferences()
}

#[tauri::command]
pub fn set_layout_preferences(
    prefs: LayoutPreferences,
    state: State<'_, Arc<AppState>>,
) -> Result<()> {
    state.storage.set_layout_preferences(&prefs)
}

#[tauri::command]
pub fn get_quick_snippets(state: State<'_, Arc<AppState>>) -> Result<Vec<QuickSnippet>> {
    state.storage.get_quick_snippets()
}

#[tauri::command]
pub fn save_quick_snippet(
    snippet: QuickSnippet,
    state: State<'_, Arc<AppState>>,
) -> Result<()> {
    state.storage.save_quick_snippet(&snippet)
}

#[tauri::command]
pub fn delete_quick_snippet(id: String, state: State<'_, Arc<AppState>>) -> Result<()> {
    state.storage.delete_quick_snippet(&id)
}

#[tauri::command]
pub fn delete_quick_snippet_group(group_name: String, state: State<'_, Arc<AppState>>) -> Result<()> {
    state.storage.delete_quick_snippet_group(&group_name)
}

#[tauri::command]
pub fn rename_quick_snippet_group(
    old_name: String,
    new_name: String,
    state: State<'_, Arc<AppState>>,
) -> Result<()> {
    state.storage.rename_quick_snippet_group(&old_name, &new_name)
}

#[tauri::command]
pub fn import_quick_snippets(
    snippets: Vec<QuickSnippet>,
    overwrite: bool,
    state: State<'_, Arc<AppState>>,
) -> Result<usize> {
    state.storage.import_quick_snippets(&snippets, overwrite)
}

#[tauri::command]
pub fn get_startup_warning(state: State<'_, Arc<AppState>>) -> Option<String> {
    state.storage_warning.clone()
}

#[tauri::command]
pub fn get_ssh_keys(state: State<'_, Arc<AppState>>) -> Result<Vec<SshKey>> {
    let mut keys = state.storage.get_ssh_keys()?;
    for k in &mut keys {
        let has_pass = k.has_passphrase.unwrap_or(false)
            || k.passphrase.as_ref().is_some_and(|p| !p.is_empty());
        k.private_key = mask_ssh_key_preview(&k.private_key);
        k.passphrase = None;
        k.has_passphrase = Some(has_pass);
    }
    Ok(keys)
}

#[tauri::command]
pub fn get_ssh_key(id: String, state: State<'_, Arc<AppState>>) -> Result<Option<SshKey>> {
    let Some(mut k) = state.storage.get_ssh_key(&id)? else {
        return Ok(None);
    };
    let has_pass = k.has_passphrase.unwrap_or(false)
        || state
            .keyring
            .get_secret(&ssh_key_passphrase_keyring_id(&id))?
            .is_some_and(|p| !p.is_empty());
    k.private_key = mask_ssh_key_preview(&k.private_key);
    k.passphrase = None;
    k.has_passphrase = Some(has_pass);
    Ok(Some(k))
}

#[tauri::command]
pub fn save_ssh_key(key: SshKey, state: State<'_, Arc<AppState>>) -> Result<()> {
    let mut stored_private_preview = key.private_key.clone();
    if !key.private_key.is_empty() && !key.private_key.contains(MASKED_SSH_KEY_MARKER) {
        state
            .keyring
            .set_secret(&ssh_key_private_keyring_id(&key.id), &key.private_key)?;
        stored_private_preview = mask_ssh_key_preview(&key.private_key);
    }

    let has_pass = match key.passphrase {
        Some(ref pass) if !pass.is_empty() => {
            state
                .keyring
                .set_secret(&ssh_key_passphrase_keyring_id(&key.id), pass)?;
            true
        }
        _ => {
            let _ = state.keyring.delete_secret(&ssh_key_passphrase_keyring_id(&key.id));
            false
        }
    };

    let redacted = SshKey {
        id: key.id,
        name: key.name,
        private_key: stored_private_preview,
        passphrase: None,
        public_key: key.public_key,
        has_passphrase: Some(has_pass),
        created_at: key.created_at,
        updated_at: key.updated_at,
    };
    state.storage.save_ssh_key(&redacted)
}

#[tauri::command]
pub fn delete_ssh_key(id: String, state: State<'_, Arc<AppState>>) -> Result<()> {
    let _ = state.keyring.delete_secret(&ssh_key_private_keyring_id(&id));
    let _ = state.keyring.delete_secret(&ssh_key_passphrase_keyring_id(&id));
    state.storage.delete_ssh_key(&id)
}
