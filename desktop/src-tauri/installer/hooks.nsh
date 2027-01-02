; What Beckon adds to the uninstaller of Tauri.

!macro NSIS_HOOK_POSTUNINSTALL
  ; Who sends the notifications, and which program Windows starts for a click on one (pc/src/toast.rs). Without the app, Windows would
  ; start nothing. An update writes both again at its first start.
  ${If} $UpdateMode <> 1
    DeleteRegKey HKCU "Software\Classes\AppUserModelId\${BUNDLEID}"
    DeleteRegKey HKCU "Software\Classes\CLSID\{7D0C3A56-91BE-4F0E-A2C4-5B8E6F13D702}"
    ; Tauri itself takes the app out of what starts with Windows. This is the switch of the user for it in the Task Manager.
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "${PRODUCTNAME}"
  ${EndIf}
  ; The user has ticked "Delete the application data", so the sign-in goes too. It is not a file, but an entry in the
  ; Credential Manager of Windows (src/vault.rs), which Tauri knows nothing about.
  ${If} $DeleteAppDataCheckboxState = 1
  ${AndIf} $UpdateMode <> 1
    System::Call 'advapi32::CredDeleteW(w "${BUNDLEID}/session", i 1, i 0)'
    ; If the app was running, the part of Edge that shows its pages ends a moment after it, and holds its files until then.
    ; Tauri has tried to delete them once. So this tries again, for ten seconds at most.
    Push $0
    ${For} $0 1 20
      ${IfNot} ${FileExists} "$LOCALAPPDATA\${BUNDLEID}\*.*"
        ${ExitFor}
      ${EndIf}
      Sleep 500
      RmDir /r "$LOCALAPPDATA\${BUNDLEID}"
    ${Next}
    Pop $0
  ${EndIf}
!macroend
