# Gets a fresh Windows machine at GitHub ready for try.ts: a larger screen, the database, a user without administrator rights,
# the name and the certificate of the server, and a way for the test to read the pages of the app. Needs administrator rights,
# and changes the machine for good.
$ErrorActionPreference = 'Stop'
New-Item -ItemType Directory -Force C:\beckon-test | Out-Null

# On Windows 11 the screen has this size already, and there is no command for it.
if ((Get-CimInstance Win32_OperatingSystem).ProductType -eq 1) { & "$PSScriptRoot/windows-11.ps1" } else { Set-DisplayResolution -Width 1920 -Height 1080 -Force }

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

# The app talks only to its real server, by name and with a certificate that Windows trusts. Here this machine plays it.
$name = (Get-Content "$PSScriptRoot/../../../shared/app-identity.json" -Raw | ConvertFrom-Json).hosts.staging_api
$key = [Security.Cryptography.RSA]::Create(2048)
$request = [Security.Cryptography.X509Certificates.CertificateRequest]::new("CN=$name", $key, 'SHA256', [Security.Cryptography.RSASignaturePadding]::Pkcs1)
$names = [Security.Cryptography.X509Certificates.SubjectAlternativeNameBuilder]::new()
$names.AddDnsName($name)
$request.CertificateExtensions.Add($names.Build())
$certificate = $request.CreateSelfSigned([DateTimeOffset]::Now.AddDays(-1), [DateTimeOffset]::Now.AddDays(1))
Set-Content C:\beckon-test\server.pem $certificate.ExportCertificatePem()
Set-Content C:\beckon-test\server-key.pem $key.ExportPkcs8PrivateKeyPem()
$trusted = [Security.Cryptography.X509Certificates.X509Store]::new('Root', 'LocalMachine')
$trusted.Open('ReadWrite')
$trusted.Add($certificate)
$trusted.Close()
Add-Content C:\Windows\System32\drivers\etc\hosts "`r`n127.0.0.1 $name"
# The app opens Google's page in the browser. Nothing goes to Google from here.
Add-Content C:\Windows\System32\drivers\etc\hosts "127.0.0.1 accounts.google.com"

# A browser that is opened for the first time would only talk about itself.
$edge = 'HKLM:\SOFTWARE\Policies\Microsoft\Edge'
New-Item -Force $edge | Out-Null
Set-ItemProperty $edge 'HideFirstRunExperience' 1 -Type DWord

# Many people keep their videos on a second disk, or on a stick. This machine has one too.
if (Test-Path D:\) {
  New-Item -ItemType Directory -Force D:\Films | Out-Null
  icacls D:\Films /grant '*S-1-5-32-545:(OI)(CI)M' /Q | Out-Null
}

# The pages of an app can be read only if an administrator allows it for this one program.
$policy = 'HKLM:\SOFTWARE\Policies\Microsoft\Edge\WebView2\AdditionalBrowserArguments'
New-Item -Force $policy | Out-Null
Set-ItemProperty $policy 'beckon.exe' '--remote-debugging-port=9222'
