# The Windows 11 of GitHub asks for a Microsoft account, in a window over the whole screen, whether Linux may be updated, in a window of the
# Terminal, and says something about its memory. Nobody ever answers there, and all of them would take the keys and clicks of a trial. This
# closes them for as long as the job runs. It is made for the machines of GitHub, so do not run it on your own.
param([switch]$Stay)
if (-not $Stay) {
  $ask = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\UserProfileEngagement'
  New-Item -Force $ask | Out-Null
  Set-ItemProperty $ask ScoobeSystemSettingEnabled 0 -Type DWord
  Start-Process pwsh -ArgumentList '-NoProfile', '-File', "`"$PSCommandPath`"", '-Stay' -WindowStyle Hidden
  Start-Sleep 5
  # After the first sign-in, Windows 11 opens the Start menu by itself, in front of everything. When it starts anew, it is closed.
  Stop-Process -Name SearchHost, StartMenuExperienceHost -Force -ErrorAction SilentlyContinue
  Start-Sleep 5
  exit 0
}
while ($true) {
  Stop-Process -Name WWAHost, SystemPropertiesPerformance -Force -ErrorAction SilentlyContinue
  Get-Process WindowsTerminal -ErrorAction SilentlyContinue | Where-Object MainWindowTitle -like '*wsl*' | Stop-Process -Force -ErrorAction SilentlyContinue
  Stop-Process -Name wsl -Force -ErrorAction SilentlyContinue
  Start-Sleep 1
}
