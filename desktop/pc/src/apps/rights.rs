//! Whether Windows would ask for an administrator when an app starts. This is found out before, so that no such question appears.

use std::{ffi::c_void, path::Path};

use beckon_core::act::pc::App;
use windows::{
    Win32::{
        Foundation::HANDLE,
        Security::{
            GetTokenInformation, TOKEN_ELEVATION, TOKEN_ELEVATION_TYPE, TOKEN_INFORMATION_CLASS, TOKEN_QUERY,
            TokenElevation, TokenElevationType, TokenElevationTypeLimited,
        },
        System::{
            ApplicationInstallationAndServicing::{
                ACTCTX_REQUESTED_RUN_LEVEL, ACTCTX_RUN_LEVEL_HIGHEST_AVAILABLE, ACTCTX_RUN_LEVEL_REQUIRE_ADMIN,
                ACTCTXW, ACTIVATION_CONTEXT_RUN_LEVEL_INFORMATION, CreateActCtxW, QueryActCtxSettingsW, QueryActCtxW,
                ReleaseActCtx,
            },
            Registry::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE},
            SystemServices::RunlevelInformationInActivationContext,
            Threading::{GetCurrentProcess, OpenProcessToken},
            WindowsProgramming::ACTCTX_FLAG_RESOURCE_NAME_VALID,
        },
    },
    core::{HSTRING, Owned, PCWSTR, PWSTR, w},
};

use crate::{registry, shell::size};

const LAYERS: &str = r"SOFTWARE\Microsoft\Windows NT\CurrentVersion\AppCompatFlags\Layers";
const POLICIES: &str = r"SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System";

/// What the manifest inside a program says: the rights that it asks for, and whether Windows may give them without a question. The
/// program is not started.
fn manifest(program: &Path) -> (ACTCTX_REQUESTED_RUN_LEVEL, bool) {
    let path = HSTRING::from(program.as_os_str());
    let about = ACTCTXW {
        cbSize: size::<ACTCTXW>(),
        dwFlags: ACTCTX_FLAG_RESOURCE_NAME_VALID,
        lpSource: PCWSTR(path.as_ptr()),
        // The manifest of a program is its resource number 1.
        lpResourceName: PCWSTR(std::ptr::without_provenance(1)),
        ..Default::default()
    };
    let (mut level, mut rises) = (ACTIVATION_CONTEXT_RUN_LEVEL_INFORMATION::default(), [0_u16; 8]);
    // SAFETY: the path outlives the calls, and Windows writes no more into `level` and `rises` than there is room for.
    unsafe {
        if let Ok(context) = CreateActCtxW(&raw const about) {
            let what = RunlevelInformationInActivationContext.0.cast_unsigned();
            let _ = QueryActCtxW(0, context, None, what, Some((&raw mut level).cast()), size_of_val(&level), None);
            let into = Some(PWSTR(rises.as_mut_ptr()));
            let _ = QueryActCtxSettingsW(None, Some(context), None, w!("autoElevate"), into, rises.len(), None);
            ReleaseActCtx(context);
        }
    }
    (level.RunLevel, String::from_utf16_lossy(&rises).to_lowercase().starts_with("true"))
}

/// What Windows says about the rights of this app itself.
fn about_us<T: Default>(what: TOKEN_INFORMATION_CLASS) -> Option<T> {
    let (mut token, mut answer, mut length) = (HANDLE::default(), T::default(), 0);
    // SAFETY: Windows writes only into the places given to it, and no more than the size that it is told. The handle is closed by its
    // owner.
    unsafe {
        OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &raw mut token).ok()?;
        let token = Owned::new(token);
        let into: *mut c_void = (&raw mut answer).cast();
        GetTokenInformation(*token, what, Some(into), size::<T>(), &raw mut length).ok()?;
    }
    Some(answer)
}

/// Whether this user is an administrator whose programs normally run without these rights.
fn can_rise() -> bool {
    about_us::<TOKEN_ELEVATION_TYPE>(TokenElevationType) == Some(TokenElevationTypeLimited)
}

/// Whether every program gets these rights without a question anyway, because this app has them too. So it is where somebody has
/// switched the account control off.
fn has_them() -> bool {
    about_us::<TOKEN_ELEVATION>(TokenElevation).is_some_and(|ours| ours.TokenIsElevated != 0)
}

/// Whether "Run this program as an administrator" is ticked in the properties of the program, by this user or for everybody.
fn is_marked(program: &str) -> bool {
    let marks = [HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE].map(|root| registry::text(root, LAYERS, program));
    marks.into_iter().flatten().any(|marks| marks.contains("RUNASADMIN"))
}

/// Whether an administrator gets a program without being asked. With the usual settings, that is so for the programs of Windows that
/// are marked for it, such as the Task Manager. "Administrator protection" (2) always asks.
fn rises_silently(is_marked_for_it: bool) -> bool {
    let policy = |name| registry::number(HKEY_LOCAL_MACHINE, POLICIES, name);
    match (policy("TypeOfAdminApprovalMode"), policy("ConsentPromptBehaviorAdmin")) {
        (Some(2), _) => false,
        (_, Some(0)) => true,
        (_, None | Some(5)) => is_marked_for_it,
        _ => false,
    }
}

/// Whether Windows would ask for an administrator's password or consent. It does not catch old installers without a manifest, which
/// Windows recognises by their name.
pub fn wants_admin(app: &App) -> bool {
    if has_them() {
        return false;
    }
    if app.as_admin || is_marked(&app.target) {
        return true;
    }
    let program = Path::new(&app.target);
    if !program.is_absolute() || !program.is_file() {
        return false;
    }
    match manifest(program) {
        (ACTCTX_RUN_LEVEL_REQUIRE_ADMIN, rises) => !(can_rise() && rises_silently(rises)),
        // On an account without administrator rights, such a program runs with what there is.
        (ACTCTX_RUN_LEVEL_HIGHEST_AVAILABLE, rises) => can_rise() && !rises_silently(rises),
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_program_says_which_rights_it_wants() {
        let of_windows = |file: &str| Path::new(r"C:\Windows\System32").join(file);
        assert_eq!(manifest(&of_windows("Taskmgr.exe")), (ACTCTX_RUN_LEVEL_HIGHEST_AVAILABLE, true));
        let (level, rises) = manifest(&of_windows("cmd.exe"));
        assert!(![ACTCTX_RUN_LEVEL_REQUIRE_ADMIN, ACTCTX_RUN_LEVEL_HIGHEST_AVAILABLE].contains(&level) && !rises);
        assert!(!wants_admin(&App { target: r"C:\Windows\System32\cmd.exe".into(), ..App::default() }));
    }
}
