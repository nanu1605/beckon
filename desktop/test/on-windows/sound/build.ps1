# Builds what the sound lines need, into one folder: the driver, Microsoft's tool that creates devices, and our tool
# "room". Nothing of it is signed yet, so GitHub can keep the folder for the next runs. Needs Visual Studio with C++, and Rust.
# Takes less than a minute.
#
# The driver is Microsoft's own example of a sound card (SimpleAudioSample, licence MS-PL) with our change in driver/.
param([Parameter(Mandatory)][string]$Out)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$ProgressPreference = 'SilentlyContinue'
$work = Join-Path ([IO.Path]::GetTempPath()) 'sound-lines'
$kit = "$work\kit"
New-Item -ItemType Directory -Force $work, $kit, "$work\objects", $Out | Out-Null

# The example, always the same version of it.
$sample = "$work\sample"
git init --quiet $sample
git -C $sample remote add origin https://github.com/microsoft/Windows-driver-samples
git -C $sample sparse-checkout set audio/simpleaudiosample
git -C $sample fetch --quiet --depth 1 --filter=blob:none origin bc620750290b6bd463a8168ade5e54255ab9cac7
git -C $sample checkout --quiet FETCH_HEAD
git -C $sample apply "$PSScriptRoot\driver\lines.patch"
$source = "$sample\audio\simpleaudiosample\Source"

# What one needs to build drivers. Microsoft offers it as packages, and builds this version of the example with these. Their
# fingerprints say that they are still the same.
function Get-Kit([string]$name, [string]$sha256, [string]$parts) {
  $version = '10.0.28000.3231'
  $file = "$work\$name.zip"
  Invoke-WebRequest "https://api.nuget.org/v3-flatcontainer/$name/$version/$name.$version.nupkg" -OutFile $file -MaximumRetryCount 5 -RetryIntervalSec 5
  if ((Get-FileHash $file -Algorithm SHA256).Hash -ne $sha256) { throw "$name $version is another file than before" }
  $zip = [IO.Compression.ZipFile]::OpenRead($file)
  foreach ($entry in $zip.Entries | Where-Object { $_.Name -and $_.FullName -match $parts }) {
    $target = "$kit\$($entry.FullName)"
    [IO.Directory]::CreateDirectory((Split-Path $target)) | Out-Null
    [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $target, $true)
  }
  $zip.Dispose()
  Remove-Item $file
}
$needed = 'Include/10[^/]+/(km|shared)/', 'Include/wdf/kmdf/1\.15/', 'Lib/10[^/]+/km/x64/', 'Lib/wdf/kmdf/x64/1\.15/', 'bin/[^/]+/x86/', 'tools//?[^/]+/x64/devcon\.exe'
Get-Kit 'microsoft.windows.wdk.x64' '47bba11323e1b3a5e2d3b2f1b055fd3baffb6d9a8f1055c325b714fb0a744666' "^c/($($needed -join '|'))"
Get-Kit 'microsoft.windows.sdk.cpp' 'bd4d044d4ebde9841fcb89572f803ecf617f13740c433a87a5c1bab6e275fece' '^c/Include/10[^/]+/shared/'
$headers = "$kit\c\Include\10.0.28000.0"

$studio = & "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe" -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
if (-not $studio) { throw 'no Visual Studio with a C++ compiler on this machine' }
$version = (Get-Content "$studio\VC\Auxiliary\Build\Microsoft.VCToolsVersion.default.txt").Trim()
$compilers = "$studio\VC\Tools\MSVC\$version\bin\Hostx64\x64"

$compile = @(
  '/nologo', '/c', '/kernel', '/X', '/MP', '/W3', '/O2', '/Oi', '/Gy', '/GF', '/GS', '/Zp8', '/GR-', '/Zc:wchar_t-', '/Zl', "/Fo$work\objects\"
  '_WIN64', '_AMD64_', 'AMD64', '_WIN32_WINNT=0x0A00', 'WINVER=0x0A00', 'WINNT=1', 'NTDDI_VERSION=0x0A000010', 'NDEBUG', 'UNICODE', '_UNICODE' | ForEach-Object { "/D$_" }
  # The same as in the project files of the example.
  'KMDF_VERSION_MAJOR=1', 'KMDF_VERSION_MINOR=15', 'PC_IMPLEMENTATION', '_USE_WAVERT_', '_USE_IPortClsRuntimePower', '_NEW_DELETE_OPERATORS_', 'DEBUG_LEVEL=DEBUGLVL_TERSE' | ForEach-Object { "/D$_" }
  "$PSScriptRoot\driver", "$source\Inc", "$source\Main", "$source\Filters", "$source\Utilities", "$headers\km", "$headers\km\crt", "$headers\shared", "$kit\c\Include\wdf\kmdf\1.15" | ForEach-Object { "/I$_" }
)
& "$compilers\cl.exe" @compile (Get-ChildItem "$source\Main\*.cpp", "$source\Filters\*.cpp", "$source\Utilities\*.cpp").FullName | Out-Host

$link = @(
  '/nologo', '/driver', '/subsystem:native', '/entry:FxDriverEntry', '/nodefaultlib', '/machine:x64', '/release', '/opt:ref', '/opt:icf', '/merge:_TEXT=.text', '/merge:_PAGE=PAGE'
  "/libpath:$kit\c\Lib\10.0.28000.0\km\x64", "/libpath:$kit\c\Lib\wdf\kmdf\x64\1.15", "/out:$Out\lines.sys"
  'BufferOverflowFastFailK.lib', 'ntoskrnl.lib', 'hal.lib', 'wmilib.lib', 'WdfLdr.lib', 'WdfDriverEntry.lib', 'portcls.lib', 'stdunk.lib', 'libcntpr.lib', 'ksguid.lib'
)
& "$compilers\link.exe" @link (Get-ChildItem "$work\objects\*.obj").FullName | Out-Host

# Windows installs a driver only with a list of its files.
Copy-Item "$PSScriptRoot\driver\lines.inf" $Out
& "$kit\c\bin\10.0.28000.0\x86\Inf2Cat.exe" "/driver:$Out" /os:Server2025_X64 | Out-Host
Copy-Item "$kit\c\tools\10.0.28000.0\x64\devcon.exe" $Out

cargo build --release --locked --manifest-path "$PSScriptRoot\room\Cargo.toml" --target-dir "$work\target" | Out-Host
Copy-Item "$work\target\release\room.exe" $Out
Remove-Item -Recurse -Force $work
Get-ChildItem $Out | Format-Table Length, Name | Out-Host
