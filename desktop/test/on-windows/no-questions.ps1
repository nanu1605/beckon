# The Windows 11 of GitHub asks for a Microsoft account, in a window over the whole screen, and now and then whether Linux may be updated, in a
# window of the Terminal. Nobody ever answers there, and both would take the keys and clicks of a trial. This closes them for as long as the
# job runs. It is made for the machines of GitHub, so do not run it on your own.
param([switch]$Stay)
if (-not $Stay) {
  $ask = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\UserProfileEngagement'
  New-Item -Force $ask | Out-Null
  Set-ItemProperty $ask ScoobeSystemSettingEnabled 0 -Type DWord
  Start-Process pwsh -ArgumentList '-NoProfile', '-File', "`"$PSCommandPath`"", '-Stay' -WindowStyle Hidden
  Start-Sleep 5
  # After the first sign-in, the search is open, in front of everything.
  Stop-Process -Name SearchHost -Force -ErrorAction SilentlyContinue
  Start-Sleep 3
  exit 0
}
while ($true) {
  Stop-Process -Name WWAHost -Force -ErrorAction SilentlyContinue
  if (Get-Process wsl -ErrorAction SilentlyContinue) { Stop-Process -Name wsl, WindowsTerminal -Force -ErrorAction SilentlyContinue }
  Start-Sleep 1
}
