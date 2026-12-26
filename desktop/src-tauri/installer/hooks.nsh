; What Beckon adds to the uninstaller of Tauri.

!macro NSIS_HOOK_POSTUNINSTALL
  ; The user has ticked "Delete the application data", so the sign-in goes too. It is not a file, but an entry in the
  ; Credential Manager of Windows (src/vault.rs), which Tauri knows nothing about.
  ${If} $DeleteAppDataCheckboxState = 1
  ${AndIf} $UpdateMode <> 1
    System::Call 'advapi32::CredDeleteW(w "${BUNDLEID}/session", i 1, i 0)'
  ${EndIf}
!macroend
