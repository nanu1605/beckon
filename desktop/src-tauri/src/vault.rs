//! The safe place for the sign-in: the Credential Manager of Windows (spec 13.9, 17.5). Only this user can read it.

use beckon_core::session::Vault;
use beckon_protocol::identity::{APP_ID, SHORT_NAME};
use windows::{
    Win32::Security::Credentials::{
        CRED_PERSIST_LOCAL_MACHINE, CRED_TYPE_GENERIC, CREDENTIALW, CredDeleteW, CredFree, CredReadW, CredWriteW,
    },
    core::{HSTRING, PCWSTR, PWSTR},
};

pub struct CredentialManager;

/// The uninstaller deletes the entry with this name (`installer/hooks.nsh`).
fn name() -> HSTRING {
    HSTRING::from(format!("{}/session", APP_ID))
}

impl Vault for CredentialManager {
    fn load(&self) -> Option<String> {
        let mut found = std::ptr::null_mut::<CREDENTIALW>();
        // SAFETY: `found` is a valid place for the answer, and the name lives until the call returns.
        unsafe { CredReadW(&name(), CRED_TYPE_GENERIC, None, &raw mut found) }.ok()?;
        // SAFETY: the call has succeeded, so `found` points to a credential whose blob has the size that it says. It is
        // copied before it is freed, and freed exactly once.
        unsafe {
            let CREDENTIALW { CredentialBlob: blob, CredentialBlobSize: size, .. } = *found;
            let bytes =
                if blob.is_null() { Vec::new() } else { std::slice::from_raw_parts(blob, size as usize).to_vec() };
            CredFree(found.cast());
            String::from_utf8(bytes).ok()
        }
    }

    fn save(&self, secret: &str) -> Result<(), String> {
        let (name, user) = (name(), HSTRING::from(SHORT_NAME));
        let mut bytes = secret.as_bytes().to_vec();
        let credential = CREDENTIALW {
            Type: CRED_TYPE_GENERIC,
            TargetName: PWSTR(name.as_ptr().cast_mut()),
            UserName: PWSTR(user.as_ptr().cast_mut()),
            CredentialBlobSize: u32::try_from(bytes.len()).map_err(|_| "too long".to_owned())?,
            CredentialBlob: bytes.as_mut_ptr(),
            Persist: CRED_PERSIST_LOCAL_MACHINE,
            ..Default::default()
        };
        // SAFETY: all pointers in the credential belong to values that live until the call returns, and Windows only reads.
        unsafe { CredWriteW(&raw const credential, 0) }.map_err(|error| error.code().to_string())
    }

    fn clear(&self) {
        // SAFETY: the name lives until the call returns. If there is nothing to delete, nothing happens.
        let _ = unsafe { CredDeleteW(PCWSTR(name().as_ptr()), CRED_TYPE_GENERIC, None) };
    }
}
