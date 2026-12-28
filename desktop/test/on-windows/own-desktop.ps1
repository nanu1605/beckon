# Runs the trial of all actions (act.ts) as the user without administrator rights, who has signed in to Windows and has a desktop, a
# taskbar and notifications of their own. For that, this machine connects to itself, as one does to another PC. It is made for the
# machines of GitHub and changes the PC, so do not run it on your own. prepare.ps1 has to run first.
param([Parameter(Mandatory)][string]$Setup, [Parameter(Mandatory)][string]$Pictures)
$ErrorActionPreference = 'Stop'
$desktop = (Resolve-Path "$PSScriptRoot/../..").Path
$Setup = (Resolve-Path $Setup).Path
New-Item -ItemType Directory -Force $Pictures | Out-Null
$Pictures = (Resolve-Path $Pictures).Path
$node = (Get-Command node).Source

# This machine lets a user of its own come in from itself. Nobody outside can reach it: the firewall stays as it is.
$terminal = 'HKLM:\SYSTEM\CurrentControlSet\Control\Terminal Server'
Set-ItemProperty $terminal fDenyTSConnections 0
Set-ItemProperty "$terminal\WinStations\RDP-Tcp" UserAuthentication 0
Set-ItemProperty "$terminal\WinStations\RDP-Tcp" SecurityLayer 0
Add-LocalGroupMember -SID S-1-5-32-555 -Member asha
Set-Service TermService -StartupType Manual
Restart-Service TermService -Force

# Nothing asks or greets at the first sign-in.
$first = 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\OOBE'
New-Item -Force $first | Out-Null
Set-ItemProperty $first DisablePrivacyExperience 1 -Type DWord
Set-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System' EnableFirstLogonAnimation 0 -Type DWord

# The user may read the test and write the pictures.
foreach ($folder in "$desktop\..", "$desktop\..\..", "$desktop\..\..\..") { icacls (Resolve-Path $folder).Path /grant 'asha:(RX)' /Q | Out-Null }
icacls (Resolve-Path "$desktop\..").Path /grant 'asha:(OI)(CI)RX' /T /C /Q | Out-Null
icacls $Pictures /grant 'asha:(OI)(CI)F' /T /C /Q | Out-Null

# The trial begins as soon as the user has signed in. Its window stays small.
& "$PSScriptRoot/as-user.ps1" -Program C:\Windows\System32\whoami.exe
$startup = 'C:\Users\asha\AppData\Roaming\Microsoft\Windows\Start Menu\Programs\Startup'
New-Item -ItemType Directory -Force $startup | Out-Null
@"
@echo off
set AS=self
set MAY_LOCK=yes
set TEST_DATABASE_URL=$env:TEST_DATABASE_URL
set PATH=$(Split-Path $node);%PATH%
cd /d $desktop
"$node" test\on-windows\act.ts "$Setup" "$Pictures" > "$Pictures\run.txt" 2>&1
(echo %ERRORLEVEL%)> "$Pictures\ended.txt"
"@ | Set-Content -Encoding ascii C:\Users\Public\trial.cmd
'@start "" /min cmd /c C:\Users\Public\trial.cmd' | Set-Content -Encoding ascii "$startup\trial.cmd"

# The connection takes the password from Windows, and asks nothing about a certificate that this machine has made for itself.
cmdkey /generic:TERMSRV/127.0.0.2 /user:asha "/pass:$(Get-Content C:\beckon-test\password.txt)" | Out-Null
$client = 'HKCU:\Software\Microsoft\Terminal Server Client'
New-Item -Force $client | Out-Null
Set-ItemProperty $client AuthenticationLevelOverride 0 -Type DWord
$saved = 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\CredentialsDelegation'
New-Item -Force "$saved\AllowSavedCredentialsWhenNTLMOnly" | Out-Null
Set-ItemProperty $saved AllowSavedCredentialsWhenNTLMOnly 1 -Type DWord
Set-ItemProperty $saved ConcatenateDefaults_AllowSavedNTLMOnly 1 -Type DWord
Set-ItemProperty "$saved\AllowSavedCredentialsWhenNTLMOnly" 1 'TERMSRV/*'
Start-Process mstsc -ArgumentList '/v:127.0.0.2', '/f'

function Save-Picture([string]$name) {
  Add-Type -AssemblyName System.Drawing
  $picture = [Drawing.Bitmap]::new(1920, 1080)
  $graphics = [Drawing.Graphics]::FromImage($picture)
  $graphics.CopyFromScreen(0, 0, 0, 0, $picture.Size)
  $picture.Save("$Pictures\$name.png")
}
$begin = Get-Date
while (-not (Test-Path "$Pictures\ended.txt")) {
  Start-Sleep 3
  $minutes = ((Get-Date) - $begin).TotalMinutes
  if ($minutes -gt 3 -and -not (Test-Path "$Pictures\run.txt")) {
    Save-Picture 'nobody-has-signed-in'
    query user 2>&1 | Out-Host
    throw 'The user has not signed in.'
  }
  if ($minutes -gt 22) { Save-Picture 'too-long'; Get-Content "$Pictures\run.txt"; throw 'The trial takes too long.' }
}
Get-Content "$Pictures\run.txt"
exit [int](Get-Content "$Pictures\ended.txt")
