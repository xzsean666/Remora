use std::sync::Arc;
use tauri::State;
use crate::commands::ssh::ensure_server_connected;
use crate::core::{shell_quote_path, AppError, Result, ServerOverview};
use crate::search::{SearchParams, SearchResult, SearchService};
use crate::AppState;

#[tauri::command]
pub async fn get_server_overview(
    server_id: String,
    state: State<'_, Arc<AppState>>,
) -> Result<ServerOverview> {
    state.overview.get_overview(&server_id).await
}

#[tauri::command]
pub async fn search_in_files(
    params: SearchParams,
    state: State<'_, Arc<AppState>>,
    app: tauri::AppHandle,
) -> Result<SearchResult> {
    ensure_server_connected(&params.server_id, &state, Some(&app)).await?;
    SearchService::search_in_files(&state.connection, params).await
}

#[tauri::command]
pub async fn list_workspace_files(
    server_id: String,
    root_path: String,
    limit: Option<usize>,
    state: State<'_, Arc<AppState>>,
    app: tauri::AppHandle,
) -> Result<Vec<String>> {
    ensure_server_connected(&server_id, &state, Some(&app)).await?;
    let max_files = limit.unwrap_or(5000).clamp(1, 20000);
    let quoted_root = shell_quote_path(&root_path);
    let cmd = format!(
        r#"cd {root} 2>/dev/null || exit 1
if command -v rg >/dev/null 2>&1; then
    rg --files --hidden --glob '!.git' 2>/dev/null | head -n {limit}
elif git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    git ls-files --cached --others --exclude-standard 2>/dev/null | head -n {limit}
else
    find . -maxdepth 8 -type f -not -path '*/.git/*' -not -path '*/node_modules/*' -not -path '*/target/*' 2>/dev/null | sed 's|^\./||' | head -n {limit}
fi"#,
        root = quoted_root,
        limit = max_files
    );

    let output = state
        .connection
        .exec_command_with_timeout(&server_id, &cmd, std::time::Duration::from_secs(8))
        .await?;

    let files = output
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .map(str::to_string)
        .collect();
    Ok(files)
}

pub fn open_new_window(app: &tauri::AppHandle) -> Result<()> {
    #[cfg(desktop)]
    {
        let window_id = format!("window-{}", uuid::Uuid::new_v4());
        tauri::WebviewWindowBuilder::new(
            app,
            &window_id,
            tauri::WebviewUrl::App("index.html?new_window=1".into()),
        )
        .title("Remora")
        .inner_size(1280.0, 800.0)
        .min_inner_size(800.0, 600.0)
        .resizable(true)
        .decorations(true)
        .build()
        .map_err(|e| AppError::Internal(e.to_string()))?;
    }
    #[cfg(not(desktop))]
    {
        let _ = app;
    }
    Ok(())
}

#[tauri::command]
pub async fn create_new_window(app: tauri::AppHandle) -> Result<()> {
    open_new_window(&app)
}

#[derive(serde::Serialize)]
pub struct AppUpdateMetadata {
    pub available: bool,
    pub current_version: String,
    pub latest_version: Option<String>,
    pub body: Option<String>,
    pub date: Option<String>,
}

#[tauri::command]
pub async fn check_update(app: tauri::AppHandle) -> Result<AppUpdateMetadata> {
    use tauri_plugin_updater::UpdaterExt;
    let current_version = app.package_info().version.to_string();

    match app.updater() {
        Ok(updater) => match updater.check().await {
            Ok(Some(update)) => Ok(AppUpdateMetadata {
                available: true,
                current_version,
                latest_version: Some(update.version.clone()),
                body: update.body.clone(),
                date: update.date.map(|d| d.to_string()),
            }),
            Ok(None) => Ok(AppUpdateMetadata {
                available: false,
                current_version,
                latest_version: None,
                body: None,
                date: None,
            }),
            Err(e) => {
                tracing::warn!("Failed to check for updates: {}", e);
                Ok(AppUpdateMetadata {
                    available: false,
                    current_version,
                    latest_version: None,
                    body: None,
                    date: None,
                })
            }
        },
        Err(e) => {
            tracing::warn!("Updater not configured: {}", e);
            Ok(AppUpdateMetadata {
                available: false,
                current_version,
                latest_version: None,
                body: None,
                date: None,
            })
        }
    }
}

#[tauri::command]
pub async fn install_update(app: tauri::AppHandle) -> Result<()> {
    use tauri_plugin_updater::UpdaterExt;
    let updater = app.updater().map_err(|e| AppError::Internal(e.to_string()))?;
    if let Some(update) = updater.check().await.map_err(|e| AppError::Internal(e.to_string()))? {
        update
            .download_and_install(|_chunk, _total| {}, || {})
            .await
            .map_err(|e| AppError::Internal(e.to_string()))?;
        app.restart();
    }
    Ok(())
}
