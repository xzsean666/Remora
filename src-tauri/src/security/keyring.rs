use aes_gcm::{
    aead::{Aead, KeyInit},
    Aes256Gcm, Nonce,
};
use rand::RngCore;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::RwLock;
use tracing::{debug, warn};
use zeroize::Zeroize;

use crate::core::Result;

const FALLBACK_MAGIC: &[u8] = b"REMORA_KV_V1";
const KEY_FILE_NAME: &str = ".keystore.key";

/// Helper to safely run OS keyring operations on a dedicated OS thread.
/// This prevents blocking or runtime nesting conflicts with Tokio worker threads,
/// and catches any panics from underlying DBus/Keyring providers.
fn run_isolated<F, R>(f: F) -> Option<R>
where
    F: FnOnce() -> R + Send + 'static,
    R: Send + 'static,
{
    match std::thread::spawn(f).join() {
        Ok(res) => Some(res),
        Err(e) => {
            warn!("OS Keyring operation panicked or failed to join: {:?}", e);
            None
        }
    }
}

fn set_owner_only_permissions(path: &Path) {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if let Ok(meta) = std::fs::metadata(path) {
            let mut perms = meta.permissions();
            perms.set_mode(0o600);
            let _ = std::fs::set_permissions(path, perms);
        }
    }
    #[cfg(not(unix))]
    {
        let _ = path;
    }
}

fn get_or_create_master_key(data_dir: &Path) -> Option<[u8; 32]> {
    let key_path = data_dir.join(KEY_FILE_NAME);
    if key_path.exists() {
        if let Ok(bytes) = std::fs::read(&key_path) {
            if bytes.len() == 32 {
                let mut key = [0u8; 32];
                key.copy_from_slice(&bytes);
                set_owner_only_permissions(&key_path);
                return Some(key);
            }
        }
    }

    let mut key = [0u8; 32];
    rand::thread_rng().fill_bytes(&mut key);
    if let Err(e) = std::fs::write(&key_path, &key) {
        warn!("Failed to persist fallback keystore key {:?}: {}", key_path, e);
        key.zeroize();
        return None;
    }
    set_owner_only_permissions(&key_path);
    Some(key)
}

fn read_master_key(data_dir: &Path) -> Option<[u8; 32]> {
    let key_path = data_dir.join(KEY_FILE_NAME);
    if let Ok(bytes) = std::fs::read(&key_path) {
        if bytes.len() == 32 {
            let mut key = [0u8; 32];
            key.copy_from_slice(&bytes);
            return Some(key);
        }
    }
    None
}

fn encrypt_fallback_map(key: &[u8; 32], map: &HashMap<String, String>) -> Option<Vec<u8>> {
    let mut plaintext = serde_json::to_vec(map).ok()?;
    let cipher = Aes256Gcm::new_from_slice(key).ok()?;
    let mut nonce_bytes = [0u8; 12];
    rand::thread_rng().fill_bytes(&mut nonce_bytes);
    let nonce = Nonce::from_slice(&nonce_bytes);
    let ciphertext = cipher.encrypt(nonce, plaintext.as_slice()).ok();
    plaintext.zeroize();

    let ciphertext = ciphertext?;
    let mut out = Vec::with_capacity(FALLBACK_MAGIC.len() + 12 + ciphertext.len());
    out.extend_from_slice(FALLBACK_MAGIC);
    out.extend_from_slice(&nonce_bytes);
    out.extend_from_slice(&ciphertext);
    Some(out)
}

fn decrypt_fallback_bytes(
    data_dir: &Path,
    bytes: &[u8],
) -> (HashMap<String, String>, bool /* migrated_from_legacy_plaintext */) {
    if bytes.starts_with(FALLBACK_MAGIC) && bytes.len() > FALLBACK_MAGIC.len() + 12 {
        let rest = &bytes[FALLBACK_MAGIC.len()..];
        let nonce = Nonce::from_slice(&rest[..12]);
        let ciphertext = &rest[12..];
        if let Some(mut key) = read_master_key(data_dir) {
            let decoded = Aes256Gcm::new_from_slice(&key)
                .ok()
                .and_then(|cipher| cipher.decrypt(nonce, ciphertext).ok())
                .and_then(|mut pt| {
                    let parsed = serde_json::from_slice::<HashMap<String, String>>(&pt).ok();
                    pt.zeroize();
                    parsed
                });
            key.zeroize();
            if let Some(map) = decoded {
                return (map, false);
            }
            warn!("Failed to decrypt fallback credentials file");
            return (HashMap::new(), false);
        }
        return (HashMap::new(), false);
    }

    // Legacy plaintext migration path
    match serde_json::from_slice::<HashMap<String, String>>(bytes) {
        Ok(map) => (map, true),
        Err(_) => (HashMap::new(), false),
    }
}

pub struct KeyringService {
    service_name: String,
    fallback_file: Option<PathBuf>,
    memory_fallback: RwLock<HashMap<String, String>>,
}

impl KeyringService {
    pub fn new() -> Self {
        Self {
            service_name: "com.remora.app".to_string(),
            fallback_file: None,
            memory_fallback: RwLock::new(HashMap::new()),
        }
    }

    pub fn with_data_dir(data_dir: PathBuf) -> Self {
        let fallback_file = data_dir.join(".credentials.dat");
        let (initial_map, needs_reencrypt) = if fallback_file.exists() {
            match std::fs::read(&fallback_file) {
                Ok(bytes) => decrypt_fallback_bytes(&data_dir, &bytes),
                Err(e) => {
                    warn!(
                        "Failed to read fallback credentials file {:?}: {}",
                        fallback_file, e
                    );
                    (HashMap::new(), false)
                }
            }
        } else {
            (HashMap::new(), false)
        };

        let svc = Self {
            service_name: "com.remora.app".to_string(),
            fallback_file: Some(fallback_file),
            memory_fallback: RwLock::new(initial_map),
        };

        if needs_reencrypt {
            let mem = svc
                .memory_fallback
                .read()
                .unwrap_or_else(|e| e.into_inner());
            svc.persist_fallback(&mem);
        }

        svc
    }

    fn persist_fallback(&self, map: &HashMap<String, String>) {
        if let Some(ref path) = self.fallback_file {
            if map.is_empty() {
                if path.exists() {
                    let _ = std::fs::remove_file(path);
                }
                return;
            }
            let Some(parent) = path.parent() else {
                return;
            };
            if let Some(mut key) = get_or_create_master_key(parent) {
                if let Some(bytes) = encrypt_fallback_map(&key, map) {
                    if let Err(e) = std::fs::write(path, bytes) {
                        warn!("Failed to persist encrypted credentials to {:?}: {}", path, e);
                    } else {
                        set_owner_only_permissions(path);
                    }
                }
                key.zeroize();
            }
        }
    }

    pub fn set_secret(&self, key: &str, secret: &str) -> Result<()> {
        let service = self.service_name.clone();
        let key_owned = key.to_string();
        let secret_owned = secret.to_string();

        let os_saved = run_isolated(move || {
            match keyring::Entry::new(&service, &key_owned) {
                Ok(entry) => match entry.set_password(&secret_owned) {
                    Ok(()) => {
                        debug!("Saved secret to OS keyring for key: {}", key_owned);
                        true
                    }
                    Err(e) => {
                        warn!("OS Keyring set_password failed ({}), using encrypted fallback", e);
                        false
                    }
                },
                Err(e) => {
                    warn!("OS Keyring entry init failed ({}), using encrypted fallback", e);
                    false
                }
            }
        })
        .unwrap_or(false);

        let mut mem = self
            .memory_fallback
            .write()
            .unwrap_or_else(|e| e.into_inner());
        if os_saved {
            // Desktop OS Keyring succeeded: ensure no duplicate stays on disk in fallback file
            if mem.remove(key).is_some() {
                self.persist_fallback(&mem);
            }
        } else {
            mem.insert(key.to_string(), secret.to_string());
            self.persist_fallback(&mem);
        }

        Ok(())
    }

    pub fn get_secret(&self, key: &str) -> Result<Option<String>> {
        let service = self.service_name.clone();
        let key_owned = key.to_string();

        let os_secret = run_isolated(move || {
            if let Ok(entry) = keyring::Entry::new(&service, &key_owned) {
                match entry.get_password() {
                    Ok(pwd) => Some(pwd),
                    Err(e) => {
                        debug!("OS Keyring get_password returned: {}", e);
                        None
                    }
                }
            } else {
                None
            }
        })
        .flatten();

        if let Some(pwd) = os_secret {
            return Ok(Some(pwd));
        }

        let mem = self
            .memory_fallback
            .read()
            .unwrap_or_else(|e| e.into_inner());
        Ok(mem.get(key).cloned())
    }

    pub fn delete_secret(&self, key: &str) -> Result<()> {
        {
            let mut mem = self
                .memory_fallback
                .write()
                .unwrap_or_else(|e| e.into_inner());
            if mem.remove(key).is_some() {
                self.persist_fallback(&mem);
            }
        }

        let service = self.service_name.clone();
        let key_owned = key.to_string();

        let _ = run_isolated(move || {
            if let Ok(entry) = keyring::Entry::new(&service, &key_owned) {
                let _ = entry.delete_credential();
            }
        });

        Ok(())
    }
}

impl Default for KeyringService {
    fn default() -> Self {
        Self::new()
    }
}
