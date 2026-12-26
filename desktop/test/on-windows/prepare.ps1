# Gets a fresh Windows machine at GitHub ready for try.ts: a larger screen, the database, a user without administrator rights,
# and a way for the test to read the pages of the app. Needs administrator rights, and changes the machine for good.
$ErrorActionPreference = 'Stop'
New-Item -ItemType Directory -Force C:\beckon-test | Out-Null

Set-DisplayResolution -Width 1920 -Height 1080 -Force

$database = Get-Service 'postgresql*' | Select-Object -First 1
Set-Service $database.Name -StartupType Manual
Start-Service $database.Name

# A user like most people at work: no administrator.
$password = [Convert]::ToBase64String((1..18 | ForEach-Object { Get-Random -Maximum 256 })) + 'aA1!'
Set-Content C:\beckon-test\password.txt $password -NoNewline
New-LocalUser asha -Password (ConvertTo-SecureString $password -AsPlainText -Force) -AccountNeverExpires | Out-Null
Add-LocalGroupMember -SID S-1-5-32-545 -Member asha
Set-Service seclogon -StartupType Manual
Start-Service seclogon

# The pages of an app can be read only if an administrator allows it for this one program.
$policy = 'HKLM:\SOFTWARE\Policies\Microsoft\Edge\WebView2\AdditionalBrowserArguments'
New-Item -Force $policy | Out-Null
Set-ItemProperty $policy 'beckon.exe' '--remote-debugging-port=9222'
