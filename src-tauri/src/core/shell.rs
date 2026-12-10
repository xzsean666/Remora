use crate::core::{AppError, Result};

pub const DEFAULT_NO_PROXY: &str =
    "localhost,127.0.0.1,::1,10.0.0.0/8,172.16.0.0/12,172.17.0.0/16,172.18.0.0/16,172.19.0.0/16,172.20.0.0/16,192.168.0.0/16,*.local,.internal,host.docker.internal";

/// Builds a POSIX-safe `export http_proxy=... https_proxy=... no_proxy=...` snippet
/// along with the quoted proxy URL for optional display.
pub fn build_proxy_export_cmd(
    remote_proxy: Option<&str>,
    remote_no_proxy: Option<&str>,
) -> Option<(String, String)> {
    let proxy = remote_proxy?;
    let trimmed = proxy.replace(['\r', '\n', '\0'], "");
    let trimmed = trimmed.trim();
    if trimmed.is_empty() {
        return None;
    }

    let proxy_url = if !trimmed.contains("://") {
        format!("http://{}", trimmed)
    } else {
        trimmed.to_string()
    };
    let quoted_url = shell_quote(&proxy_url);

    let no_proxy_raw = remote_no_proxy
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .unwrap_or(DEFAULT_NO_PROXY);
    let clean_no_proxy = no_proxy_raw.replace(['\r', '\n', '\0'], "");
    let quoted_no_proxy = shell_quote(clean_no_proxy.trim());

    let export_cmd = format!(
        "export http_proxy={url} https_proxy={url} all_proxy={url} HTTP_PROXY={url} HTTPS_PROXY={url} ALL_PROXY={url} no_proxy={no_proxy} NO_PROXY={no_proxy}",
        url = quoted_url,
        no_proxy = quoted_no_proxy
    );
    Some((export_cmd, quoted_url))
}

/// Escapes an arbitrary string safely for POSIX shells (`/bin/sh`, `bash`, `zsh`)
/// using single-quote wrapping (`'...'`, replacing `'` with `'\''`).
/// Null bytes are stripped so arguments cannot truncate C strings.
pub fn shell_quote(arg: &str) -> String {
    let cleaned = arg.replace('\0', "");
    let escaped = cleaned.replace('\'', "'\\''");
    format!("'{}'", escaped)
}

/// Quotes a remote path while safely preserving leading `~` or `~/` home expansion.
/// Control characters (`\0`, `\r`, `\n`) are stripped.
pub fn shell_quote_path(path: &str) -> String {
    let cleaned = path.replace(['\0', '\r', '\n'], "");
    let trimmed = cleaned.trim();
    if trimmed == "~" {
        return "\"$HOME\"".to_string();
    }
    if let Some(sub) = trimmed.strip_prefix("~/") {
        return format!("\"$HOME\"/{}", shell_quote(sub));
    }
    shell_quote(trimmed)
}

/// Validates a Git branch, tag, or commit hash against option injection (`-...`),
/// NUL/control characters, and whitespace.
pub fn validate_git_ref(ref_name: &str) -> Result<String> {
    let cleaned = ref_name.replace(['\0', '\r', '\n'], "");
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        return Err(AppError::InvalidArgument(
            "Git reference cannot be empty".to_string(),
        ));
    }
    if trimmed.starts_with('-') {
        return Err(AppError::InvalidArgument(format!(
            "Invalid Git reference (cannot start with '-'): {}",
            trimmed
        )));
    }
    if trimmed.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err(AppError::InvalidArgument(
            "Git reference cannot contain whitespace or control characters".to_string(),
        ));
    }
    Ok(trimmed.to_string())
}

/// Validates a single path segment received from a remote SFTP server
/// to block path traversal (`..`, `/`, `\`, NUL) when staging into local directories.
pub fn sanitize_remote_entry_name(name: &str) -> Result<&str> {
    if name.is_empty()
        || name == "."
        || name == ".."
        || name.contains('/')
        || name.contains('\\')
        || name.contains('\0')
    {
        return Err(AppError::Security(format!(
            "Unsafe remote filename rejected: {:?}",
            name
        )));
    }
    Ok(name)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_shell_quote_blocks_command_substitution_and_backticks() {
        assert_eq!(shell_quote("/home/user/app"), "'/home/user/app'");
        assert_eq!(shell_quote("$(id)"), "'$(id)'");
        assert_eq!(shell_quote("`whoami`"), "'`whoami`'");
        assert_eq!(shell_quote("foo\" ; id #"), "'foo\" ; id #'");
        assert_eq!(shell_quote("it's/a\\path"), "'it'\\''s/a\\path'");
        assert_eq!(shell_quote("a\0b"), "'ab'");
    }

    #[test]
    fn test_shell_quote_path_handles_tilde_safely() {
        assert_eq!(shell_quote_path("~"), "\"$HOME\"");
        assert_eq!(shell_quote_path("~/$(id)"), "\"$HOME\"/'$(id)'");
        assert_eq!(shell_quote_path("/var/www/app"), "'/var/www/app'");
    }

    #[test]
    fn test_validate_git_ref_blocks_flag_injection() {
        assert!(validate_git_ref("--upload-pack=evil").is_err());
        assert!(validate_git_ref("-c").is_err());
        assert!(validate_git_ref("main with space").is_err());
        assert!(validate_git_ref("").is_err());
        assert_eq!(validate_git_ref("feat/my-branch").unwrap(), "feat/my-branch");
        assert_eq!(validate_git_ref("48d6d03").unwrap(), "48d6d03");
    }

    #[test]
    fn test_sanitize_remote_entry_name() {
        assert!(sanitize_remote_entry_name("normal.txt").is_ok());
        assert!(sanitize_remote_entry_name("").is_err());
        assert!(sanitize_remote_entry_name(".").is_err());
        assert!(sanitize_remote_entry_name("..").is_err());
        assert!(sanitize_remote_entry_name("../evil").is_err());
        assert!(sanitize_remote_entry_name("a/b").is_err());
        assert!(sanitize_remote_entry_name("a\\b").is_err());
        assert!(sanitize_remote_entry_name("a\0b").is_err());
    }
}
