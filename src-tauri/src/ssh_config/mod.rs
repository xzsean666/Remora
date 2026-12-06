use std::path::Path;
use crate::core::SshConfigHost;

#[derive(Default, Clone)]
struct PartialHostEntry {
    patterns: Vec<String>,
    host_name: Option<String>,
    user: Option<String>,
    port: Option<u16>,
    identity_file: Option<String>,
    proxy_jump: Option<String>,
}

fn strip_quotes(val: &str) -> String {
    let trimmed = val.trim();
    if (trimmed.starts_with('"') && trimmed.ends_with('"'))
        || (trimmed.starts_with('\'') && trimmed.ends_with('\''))
    {
        if trimmed.len() >= 2 {
            return trimmed[1..trimmed.len() - 1].to_string();
        }
    }
    trimmed.to_string()
}

fn is_wildcard_pattern(pat: &str) -> bool {
    pat.contains('*') || pat.contains('?') || pat.starts_with('!')
}

fn split_directive(line: &str) -> Option<(String, String)> {
    // Strip inline comments only outside quotes (simple conservative handling: leading # already removed)
    let trimmed = line.trim();
    if trimmed.is_empty() || trimmed.starts_with('#') {
        return None;
    }

    // OpenSSH supports both `Key Value` and `Key=Value`
    let mut split_idx = None;
    let mut in_quotes = false;
    for (idx, ch) in trimmed.char_indices() {
        if ch == '"' {
            in_quotes = !in_quotes;
        } else if !in_quotes && (ch.is_whitespace() || ch == '=') {
            split_idx = Some(idx);
            break;
        }
    }

    let idx = split_idx?;
    let key = trimmed[..idx].trim().to_ascii_lowercase();
    let rest = trimmed[idx + 1..].trim_start_matches([' ', '\t', '=']).trim();
    if key.is_empty() || rest.is_empty() {
        return None;
    }
    Some((key, strip_quotes(rest)))
}

/// Parses an OpenSSH client config (`~/.ssh/config`) string into concrete host definitions.
/// Supports `Host`, `HostName`, `User`, `Port`, `IdentityFile`, and `ProxyJump`, while
/// inheriting `Host *` global defaults when present.
pub fn parse_ssh_config_str(content: &str) -> Vec<SshConfigHost> {
    let mut blocks: Vec<PartialHostEntry> = Vec::new();
    let mut current: Option<PartialHostEntry> = None;

    for raw_line in content.lines() {
        let Some((key, val)) = split_directive(raw_line) else {
            continue;
        };

        if key == "host" {
            if let Some(prev) = current.take() {
                blocks.push(prev);
            }
            let patterns: Vec<String> = val
                .split_whitespace()
                .map(strip_quotes)
                .filter(|s| !s.is_empty())
                .collect();
            current = Some(PartialHostEntry {
                patterns,
                ..Default::default()
            });
            continue;
        }

        if let Some(ref mut entry) = current {
            match key.as_str() {
                "hostname" => {
                    if entry.host_name.is_none() {
                        entry.host_name = Some(val);
                    }
                }
                "user" => {
                    if entry.user.is_none() {
                        entry.user = Some(val);
                    }
                }
                "port" => {
                    if entry.port.is_none() {
                        if let Ok(p) = val.parse::<u16>() {
                            if p > 0 {
                                entry.port = Some(p);
                            }
                        }
                    }
                }
                "identityfile" => {
                    if entry.identity_file.is_none() {
                        entry.identity_file = Some(val);
                    }
                }
                "proxyjump" => {
                    if entry.proxy_jump.is_none() && !val.eq_ignore_ascii_case("none") {
                        entry.proxy_jump = Some(val);
                    }
                }
                _ => {}
            }
        }
    }
    if let Some(last) = current.take() {
        blocks.push(last);
    }

    // Collect global defaults from `Host *` blocks
    let mut default_user: Option<String> = None;
    let mut default_port: Option<u16> = None;
    let mut default_identity: Option<String> = None;
    let mut default_jump: Option<String> = None;

    for block in &blocks {
        if block.patterns.iter().any(|p| p == "*") {
            if default_user.is_none() {
                default_user = block.user.clone();
            }
            if default_port.is_none() {
                default_port = block.port;
            }
            if default_identity.is_none() {
                default_identity = block.identity_file.clone();
            }
            if default_jump.is_none() {
                default_jump = block.proxy_jump.clone();
            }
        }
    }

    let mut hosts = Vec::new();
    for block in blocks {
        for pat in &block.patterns {
            if is_wildcard_pattern(pat) {
                continue;
            }
            let host_name = block
                .host_name
                .clone()
                .unwrap_or_else(|| pat.clone());
            hosts.push(SshConfigHost {
                alias: pat.clone(),
                host_name,
                user: block
                    .user
                    .clone()
                    .or_else(|| default_user.clone())
                    .unwrap_or_else(|| "root".to_string()),
                port: block.port.or(default_port).unwrap_or(22),
                identity_file: block
                    .identity_file
                    .clone()
                    .or_else(|| default_identity.clone()),
                proxy_jump: block
                    .proxy_jump
                    .clone()
                    .or_else(|| default_jump.clone()),
            });
        }
    }

    hosts
}

pub fn load_ssh_config_from_path(path: &Path) -> std::io::Result<Vec<SshConfigHost>> {
    let raw = std::fs::read_to_string(path)?;
    Ok(parse_ssh_config_str(&raw))
}

pub fn load_local_ssh_config_hosts() -> Vec<SshConfigHost> {
    let Some(home) = dirs::home_dir() else {
        return Vec::new();
    };
    let config_path = home.join(".ssh").join("config");
    if !config_path.exists() {
        return Vec::new();
    }
    load_ssh_config_from_path(&config_path).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::parse_ssh_config_str;

    #[test]
    fn test_parse_ssh_config_complete_with_defaults_and_proxyjump() {
        let sample = r#"
# Global defaults
Host *
    User ubuntu
    Port 2222
    IdentityFile ~/.ssh/id_ed25519

Host bastion
    HostName 198.51.100.10
    User ops
    Port 22

Host gpu-node-1 gpu-1
    HostName=10.20.30.40
    ProxyJump bastion
    IdentityFile "~/.ssh/gpu key"

Host *.internal
    User ignored_wildcard
"#;
        let hosts = parse_ssh_config_str(sample);
        assert_eq!(hosts.len(), 3);

        assert_eq!(hosts[0].alias, "bastion");
        assert_eq!(hosts[0].host_name, "198.51.100.10");
        assert_eq!(hosts[0].user, "ops");
        assert_eq!(hosts[0].port, 22);
        assert_eq!(hosts[0].identity_file.as_deref(), Some("~/.ssh/id_ed25519"));
        assert_eq!(hosts[0].proxy_jump, None);

        assert_eq!(hosts[1].alias, "gpu-node-1");
        assert_eq!(hosts[1].host_name, "10.20.30.40");
        assert_eq!(hosts[1].user, "ubuntu");
        assert_eq!(hosts[1].port, 2222);
        assert_eq!(hosts[1].identity_file.as_deref(), Some("~/.ssh/gpu key"));
        assert_eq!(hosts[1].proxy_jump.as_deref(), Some("bastion"));

        assert_eq!(hosts[2].alias, "gpu-1");
        assert_eq!(hosts[2].host_name, "10.20.30.40");
    }
}
