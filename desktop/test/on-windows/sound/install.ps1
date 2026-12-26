# Gives a fresh Windows machine at GitHub the sound lines that build.ps1 has made. What is played into the loudspeaker of a line
# comes out of its microphone:
#   line A is the microphone of the app: the test speaks into its loudspeaker,
#   line B is the loudspeaker of the app: the test listens to its microphone,
#   line C is a spare one, for a test that changes the device while the app runs.
# prepare.ps1 has to run first. Needs administrator rights, and changes the machine for good.
#
# The driver is signed with a certificate that is made here and that only this machine trusts. Windows accepts that because
# GitHub's images allow such drivers ("bcdedit /set TESTSIGNING ON"). It would not load on a usual PC.
param([Parameter(Mandatory)][string]$Lines) # the folder from build.ps1
$ErrorActionPreference = 'Stop'
# The folder stays as it is, because GitHub keeps it for the next runs.
$work = 'C:\beckon-test\lines'
Copy-Item $Lines $work -Recurse -Force
# Here the user of the app can start them too.
Copy-Item "$work\room.exe", "$PSScriptRoot\microphone.cmd" C:\Users\Public

$own = New-SelfSignedCertificate -Type CodeSigningCert -Subject 'CN=Only for this test machine' -CertStoreLocation Cert:\CurrentUser\My
Export-Certificate -Cert $own -FilePath "$work\own.cer" | Out-Null
foreach ($store in 'Root', 'TrustedPublisher') { Import-Certificate -FilePath "$work\own.cer" -CertStoreLocation "Cert:\LocalMachine\$store" | Out-Null }
$signtool = Get-ChildItem "${env:ProgramFiles(x86)}\Windows Kits\10\bin\*\x64\signtool.exe" | Sort-Object { [version]$_.Directory.Parent.Name } | Select-Object -Last 1
& $signtool.FullName sign /q /fd SHA256 /sha1 $own.Thumbprint "$work\lines.sys" "$work\lines.cat" | Out-Host
if ($LASTEXITCODE -ne 0) { throw 'the driver could not be signed' }

# On older images, the sound does not start by itself.
Set-Service audiosrv -StartupType Automatic
Start-Service audiosrv

$names = 'ROOT\TestLineA', 'ROOT\TestLineB', 'ROOT\TestLineC'
foreach ($line in $names) {
  # It never asks anything, but if it did, nobody could answer.
  $run = Start-Process "$work\devcon.exe" -ArgumentList 'install', "$work\lines.inf", $line -NoNewWindow -PassThru
  $null = $run.Handle
  if (-not $run.WaitForExit(120000)) { $run.Kill(); throw "${line}: Windows waits for an answer that nobody can give" }
  $device = Get-PnpDevice -Class MEDIA -ErrorAction SilentlyContinue | Where-Object { $_.HardwareID -contains $line }
  if (-not $device) { throw "${line}: not installed, devcon ended with $($run.ExitCode)" }
  if ($device.Status -ne 'OK') {
    $problem = (Get-PnpDeviceProperty -InstanceId $device.InstanceId -KeyName DEVPKEY_Device_ProblemCode).Data
    throw "${line}: installed, but it does not run: code $problem (52 means that Windows does not accept its signature)"
  }
}

# The loudspeakers and microphones appear a moment after their driver.
$room = 'C:\Users\Public\room.exe'
for ($i = 0; (& $room devices | ConvertFrom-Json).Count -lt 2 * $names.Count; $i += 1) {
  if ($i -ge 100) { & $room devices; throw 'the loudspeakers and microphones of the lines do not appear' }
  Start-Sleep -Milliseconds 200
}
foreach ($choice in @('records', 'line A'), @('plays', 'line B')) {
  & $room standard @choice | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "the standard device that $($choice[0]) could not be chosen" }
}

# Windows Server allows the microphone to nobody. This user needs it to hear the app, and the user of the app to be heard.
& cmd.exe /c C:\Users\Public\microphone.cmd Allow
if ($LASTEXITCODE -eq 0) { & "$PSScriptRoot\..\as-user.ps1" cmd.exe '/c C:\Users\Public\microphone.cmd Allow' }
if ($LASTEXITCODE -ne 0) { throw 'the microphone could not be allowed' }
& $room devices
