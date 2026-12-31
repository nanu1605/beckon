# What the Windows 11 of GitHub lacks for the trials, and what stands in their way there. prepare.ps1 calls it.
$ErrorActionPreference = 'Stop'

# The trials look at places on a screen of 1920 x 1080. Only the Server has a command for that.
Add-Type @'
using System; using System.Runtime.InteropServices;
public static class Display {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct Mode {
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string Device; public short Spec, Driver, Size, Extra; public int Fields;
    public int X, Y, Orientation, Fixed; public short Color, Duplex, YResolution, TTOption, Collate;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string Form; public short LogPixels; public int Bits, Width, Height, Flags, Frequency;
    public int IcmMethod, IcmIntent, Media, Dither, Reserved1, Reserved2, PanningWidth, PanningHeight; }
  [DllImport("user32", CharSet = CharSet.Unicode)] static extern bool EnumDisplaySettings(string device, int number, ref Mode mode);
  [DllImport("user32", CharSet = CharSet.Unicode)] static extern int ChangeDisplaySettings(ref Mode mode, int flags);
  public static string Change(int width, int height) {
    Mode mode = new Mode(); mode.Size = (short)Marshal.SizeOf(mode);
    if (!EnumDisplaySettings(null, -1, ref mode)) return "Windows does not tell its size";
    string before = mode.Width + " x " + mode.Height;
    mode.Width = width; mode.Height = height; mode.Fields = 0x180000;
    int result = ChangeDisplaySettings(ref mode, 1);
    return before + " before, " + width + " x " + height + " wanted, result " + result;
  }
}
'@
"The screen: $([Display]::Change(1920, 1080))"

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
