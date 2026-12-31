# What the Windows 11 of GitHub lacks for the trials, and what stands in their way there. prepare.ps1 calls it.
$ErrorActionPreference = 'Stop'

# There is no database. This one comes as a package, and Windows starts it like any other.
$folder = 'C:\beckon-database'
New-Item -ItemType Directory -Force $folder | Out-Null
Push-Location $folder
npm pack '@embedded-postgres/windows-x64@18.7.0-beta.19' --silent
tar -xf (Get-Item *.tgz).Name
Pop-Location
$bin = "$folder\package\native\bin"
& "$bin\initdb.exe" -D "$folder\data" -U postgres --auth=trust --encoding=UTF8 --locale=C --no-instructions | Out-Null
if ($LASTEXITCODE) { throw 'The database was not made.' }
icacls $folder /grant '*S-1-5-20:(OI)(CI)F' /T /C /Q | Out-Null
& "$bin\pg_ctl.exe" register -N postgresql-trial -D "$folder\data" -S demand -U 'NT AUTHORITY\NetworkService'
if ($LASTEXITCODE) { throw 'Windows does not know the database.' }

& "$PSScriptRoot/no-questions.ps1"

# A PC that came from Windows 10 can have two entries called Notepad: the app of today, and the program of before. That of the owner has.
$menu = "$env:APPDATA\Microsoft\Windows\Start Menu\Programs\Accessories"
New-Item -ItemType Directory -Force $menu | Out-Null
$old = (New-Object -ComObject WScript.Shell).CreateShortcut("$menu\Notepad.lnk")
$old.TargetPath = 'C:\Windows\notepad.exe'
$old.Save()
