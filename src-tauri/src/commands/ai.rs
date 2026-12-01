use std::net::IpAddr;
use std::sync::Arc;
use tauri::State;
use crate::core::{AppError, Result};
use crate::AppState;

const KEYRING_AI_API_KEY: &str = "remora:ai_api_key";
const MAX_AI_RESPONSE_BYTES: usize = 2 * 1024 * 1024; // 2 MB cap on AI proxy responses

#[tauri::command]
pub fn get_ai_api_key(state: State<'_, Arc<AppState>>) -> Result<Option<String>> {
    state.keyring.get_secret(KEYRING_AI_API_KEY)
}

#[tauri::command]
pub fn set_ai_api_key(api_key: String, state: State<'_, Arc<AppState>>) -> Result<()> {
    let trimmed = api_key.trim();
    if trimmed.is_empty() {
        state.keyring.delete_secret(KEYRING_AI_API_KEY)
    } else {
        state.keyring.set_secret(KEYRING_AI_API_KEY, trimmed)
    }
}

#[tauri::command]
pub fn delete_ai_api_key(state: State<'_, Arc<AppState>>) -> Result<()> {
    state.keyring.delete_secret(KEYRING_AI_API_KEY)
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiChatRequest {
    pub endpoint: String,
    pub api_key: Option<String>,
    pub headers: Option<std::collections::HashMap<String, String>>,
    pub body: serde_json::Value,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiChatResponse {
    pub status: u16,
    pub content_type: String,
    pub body: String,
}

fn extract_host_without_port(authority: &str) -> Result<String> {
    if authority.contains('@') {
        return Err(AppError::InvalidArgument(
            "AI endpoint must not embed credentials in URL".into(),
        ));
    }
    if let Some(after_open) = authority.strip_prefix('[') {
        let close_idx = after_open
            .find(']')
            .ok_or_else(|| AppError::InvalidArgument("Invalid IPv6 host in AI endpoint".into()))?;
        return Ok(after_open[..close_idx].to_string());
    }
    let host = authority.split(':').next().unwrap_or("");
    Ok(host.to_string())
}

fn is_disallowed_ssrf_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            v4.is_unspecified() // 0.0.0.0
                || v4.is_link_local() // 169.254.0.0/16 (cloud metadata)
                || v4.is_multicast()
                || v4.is_broadcast()
        }
        IpAddr::V6(v6) => {
            v6.is_unspecified() // ::
                || v6.is_multicast()
                || (v6.segments()[0] & 0xffc0) == 0xfe80 // fe80::/10 link-local
        }
    }
}

fn is_local_or_private_host(host: &str) -> bool {
    if host == "localhost" || host.ends_with(".local") || host.ends_with(".localhost") {
        return true;
    }
    if let Ok(ip) = host.parse::<IpAddr>() {
        return match ip {
            IpAddr::V4(v4) => v4.is_loopback() || v4.is_private(),
            IpAddr::V6(v6) => {
                v6.is_loopback() || (v6.segments()[0] & 0xfe00) == 0xfc00
            }
        };
    }
    false
}

pub fn validate_ai_endpoint(endpoint: &str) -> Result<String> {
    let trimmed = endpoint.trim();
    if trimmed.is_empty() {
        return Err(AppError::InvalidArgument("AI endpoint cannot be empty".into()));
    }
    if trimmed.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err(AppError::InvalidArgument(
            "AI endpoint contains invalid whitespace or control characters".into(),
        ));
    }

    let lower = trimmed.to_ascii_lowercase();
    let (is_http, rest) = if let Some(r) = lower.strip_prefix("https://") {
        (false, r)
    } else if let Some(r) = lower.strip_prefix("http://") {
        (true, r)
    } else {
        return Err(AppError::InvalidArgument(
            "AI endpoint must start with https:// or http://".into(),
        ));
    };

    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    if authority.is_empty() {
        return Err(AppError::InvalidArgument(
            "AI endpoint is missing a valid host".into(),
        ));
    }

    let host = extract_host_without_port(authority)?;
    if host.is_empty() {
        return Err(AppError::InvalidArgument(
            "AI endpoint is missing a valid host".into(),
        ));
    }

    if host == "metadata.google.internal" || host.ends_with(".internal.metadata") {
        return Err(AppError::InvalidArgument(
            "AI endpoint cannot target metadata hosts".into(),
        ));
    }

    if let Ok(ip) = host.parse::<IpAddr>() {
        if is_disallowed_ssrf_ip(ip) {
            return Err(AppError::InvalidArgument(
                "AI endpoint cannot target link-local, multicast, or unspecified IP addresses".into(),
            ));
        }
    }

    if is_http && !is_local_or_private_host(&host) {
        return Err(AppError::InvalidArgument(
            "Public AI endpoints must use https:// (cleartext http:// is restricted to localhost/LAN)".into(),
        ));
    }

    Ok(trimmed.to_string())
}

#[tauri::command]
pub async fn ai_chat_completion(
    request: AiChatRequest,
    state: State<'_, Arc<AppState>>,
) -> Result<AiChatResponse> {
    let endpoint = validate_ai_endpoint(&request.endpoint)?;

    let resolved_key = match request.api_key.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(k) => k.to_string(),
        None => state
            .keyring
            .get_secret(KEYRING_AI_API_KEY)?
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .ok_or_else(|| {
                AppError::InvalidArgument("AI API key is not configured".into())
            })?,
    };

    let payload = serde_json::to_string(&request.body)
        .map_err(|e| AppError::InvalidArgument(format!("Invalid AI request body: {}", e)))?;

    let mut req_builder = state
        .ai_http_client
        .post(&endpoint)
        .header(
            reqwest::header::AUTHORIZATION,
            format!("Bearer {}", resolved_key),
        )
        .header(reqwest::header::CONTENT_TYPE, "application/json");

    if let Some(extra_headers) = request.headers {
        for (name, value) in extra_headers {
            let lower_name = name.to_ascii_lowercase();
            if lower_name == "authorization" || lower_name == "content-type" {
                continue;
            }
            if let (Ok(header_name), Ok(header_val)) = (
                reqwest::header::HeaderName::from_bytes(name.as_bytes()),
                reqwest::header::HeaderValue::from_str(&value),
            ) {
                req_builder = req_builder.header(header_name, header_val);
            }
        }
    }

    let mut resp = req_builder
        .body(payload)
        .send()
        .await
        .map_err(|e| AppError::Connection(format!("AI request failed: {}", e)))?;

    let status = resp.status().as_u16();
    let content_type = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();

    if let Some(len) = resp.content_length() {
        if len as usize > MAX_AI_RESPONSE_BYTES {
            return Err(AppError::Connection(format!(
                "AI response too large ({} bytes, limit {} bytes)",
                len, MAX_AI_RESPONSE_BYTES
            )));
        }
    }

    let mut raw_body = Vec::new();
    while let Some(chunk) = resp
        .chunk()
        .await
        .map_err(|e| AppError::Connection(format!("Failed to read AI response body: {}", e)))?
    {
        if raw_body.len().saturating_add(chunk.len()) > MAX_AI_RESPONSE_BYTES {
            return Err(AppError::Connection(format!(
                "AI response exceeded {} byte limit",
                MAX_AI_RESPONSE_BYTES
            )));
        }
        raw_body.extend_from_slice(&chunk);
    }

    let body = String::from_utf8_lossy(&raw_body).into_owned();
    Ok(AiChatResponse {
        status,
        content_type,
        body,
    })
}

#[cfg(test)]
mod tests {
    use super::validate_ai_endpoint;

    #[test]
    fn test_validate_ai_endpoint_rules() {
        assert_eq!(
            validate_ai_endpoint("  https://integrate.api.nvidia.com/v1/chat/completions  ").unwrap(),
            "https://integrate.api.nvidia.com/v1/chat/completions"
        );
        assert_eq!(
            validate_ai_endpoint("http://127.0.0.1:8080/v1/chat/completions").unwrap(),
            "http://127.0.0.1:8080/v1/chat/completions"
        );
        assert_eq!(
            validate_ai_endpoint("http://192.168.1.50:11434/v1/chat/completions").unwrap(),
            "http://192.168.1.50:11434/v1/chat/completions"
        );
        assert!(validate_ai_endpoint("").is_err());
        assert!(validate_ai_endpoint("file:///etc/passwd").is_err());
        assert!(validate_ai_endpoint("https://").is_err());
        assert!(validate_ai_endpoint("https://example.com/v1\nHeader: bad").is_err());
        // Public cleartext http must fail
        assert!(validate_ai_endpoint("http://api.openai.com/v1/chat/completions").is_err());
        // Metadata/link-local SSRF targets must fail
        assert!(validate_ai_endpoint("http://169.254.169.254/latest/meta-data").is_err());
        assert!(validate_ai_endpoint("https://user:pass@integrate.api.nvidia.com/v1").is_err());
    }
}
