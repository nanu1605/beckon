# Runs a program as the user without administrator rights, as if this user had signed in to Windows.
param(
  [Parameter(Mandatory)][string]$Program,
  [string]$Arguments = '',
  # More environment variables, such as NAME=value
  [string]$Set = '',
  [switch]$NoWait
)
$ErrorActionPreference = 'Stop'
$home_of_user = 'C:\Users\asha'
$password = ConvertTo-SecureString (Get-Content C:\beckon-test\password.txt) -AsPlainText -Force
$credential = New-Object pscredential "$env:COMPUTERNAME\asha", $password
# The new process would get the environment of the administrator, so it is set up again.
$script = "C:\Users\Public\beckon-$([guid]::NewGuid()).cmd"
$wait = if ($NoWait) { '' } else { '/wait' }
@"
@echo off
set USERNAME=asha
set USERPROFILE=$home_of_user
set HOMEPATH=\Users\asha
set APPDATA=$home_of_user\AppData\Roaming
set LOCALAPPDATA=$home_of_user\AppData\Local
set TEMP=$home_of_user\AppData\Local\Temp
set TMP=$home_of_user\AppData\Local\Temp
$(if ($Set) { "set $Set" })
start "" $wait "$Program" $Arguments
exit %ERRORLEVEL%
"@ | Set-Content -Encoding ascii $script
$process = Start-Process cmd.exe -ArgumentList "/c `"$script`"" -Credential $credential -LoadUserProfile -WorkingDirectory C:\Users\Public -WindowStyle Hidden -PassThru
$null = $process.Handle
$process.WaitForExit()
exit $process.ExitCode
