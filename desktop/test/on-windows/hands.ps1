# The hands and eyes of the test on Windows: presses keys, moves the mouse, looks at windows and takes pictures. It gets one
# question a line, as JSON, and answers each with one line. try.ts starts it.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing, UIAutomationClient, UIAutomationTypes
Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class Hands
{
    [StructLayout(LayoutKind.Sequential)] struct RECT { public int Left, Top, Right, Bottom; }
    delegate bool Each(IntPtr window, IntPtr more);
    [DllImport("user32.dll")] static extern bool EnumWindows(Each each, IntPtr more);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr window, out RECT rect);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr window, StringBuilder text, int most);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
    [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW")] static extern IntPtr GetWindowLongPtr(IntPtr window, int which);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr window);
    [DllImport("user32.dll")] static extern void keybd_event(byte key, byte scan, uint flags, UIntPtr more);
    [DllImport("user32.dll")] static extern uint MapVirtualKey(uint code, uint how);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern short VkKeyScan(char letter);
    [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] static extern void mouse_event(uint flags, int x, int y, int wheel, UIntPtr more);
    [DllImport("user32.dll")] static extern bool RegisterHotKey(IntPtr window, int id, uint modifiers, uint key);
    [DllImport("user32.dll")] static extern bool UnregisterHotKey(IntPtr window, int id);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr LoadKeyboardLayout(string layout, uint flags);
    [DllImport("user32.dll")] static extern IntPtr GetKeyboardLayout(uint thread);

    public class Window { public long handle; public string title, process; public int left, top, right, bottom; public bool visible; public long style; }

    static Window Describe(IntPtr handle)
    {
        uint id; GetWindowThreadProcessId(handle, out id);
        string process = "";
        try { process = Process.GetProcessById((int)id).ProcessName; } catch (ArgumentException) { }
        StringBuilder title = new StringBuilder(200); GetWindowText(handle, title, 200);
        RECT rect; GetWindowRect(handle, out rect);
        return new Window { handle = handle.ToInt64(), title = title.ToString(), process = process, left = rect.Left, top = rect.Top, right = rect.Right, bottom = rect.Bottom,
            visible = IsWindowVisible(handle), style = GetWindowLongPtr(handle, -20).ToInt64() };
    }

    public static List<Window> Windows(string process)
    {
        List<Window> all = new List<Window>();
        EnumWindows(delegate(IntPtr handle, IntPtr more) { Window window = Describe(handle); if (string.Equals(window.process, process, StringComparison.OrdinalIgnoreCase)) all.Add(window); return true; }, IntPtr.Zero);
        return all;
    }

    /// Every window that one can see, of all programs.
    public static List<Window> All()
    {
        List<Window> all = new List<Window>();
        EnumWindows(delegate(IntPtr handle, IntPtr more) { if (IsWindowVisible(handle)) { Window window = Describe(handle); if (window.title != "") all.Add(window); } return true; }, IntPtr.Zero);
        return all;
    }

    public static Window Foreground() { return Describe(GetForegroundWindow()); }
    public static bool Front(long handle) { return SetForegroundWindow(new IntPtr(handle)); }

    [StructLayout(LayoutKind.Sequential)] struct MSG { public IntPtr Window; public uint What; public IntPtr W, L; public uint Time; public int X, Y; }
    delegate void Told(IntPtr hook, uint what, IntPtr window, int part, int child, uint thread, uint time);
    [DllImport("user32.dll")] static extern IntPtr SetWinEventHook(uint from, uint to, IntPtr module, Told told, uint process, uint thread, uint flags);
    [DllImport("user32.dll")] static extern int GetMessage(out MSG message, IntPtr window, uint from, uint to);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr window, StringBuilder name, int most);

    /// A window that came to the front: when, in milliseconds since 1970, whose it is, what kind, and how old its program was then.
    public class Came { public long at; public string process, title, kind; public long age; }
    static readonly List<Came> fronts = new List<Came>();
    /// Windows calls it as long as this runs, so nobody may clear it away.
    static Told told;

    /// Notes every window that comes to the front from now on, also one that is gone again after a moment.
    public static void WatchTheFront()
    {
        Thread thread = new Thread(delegate()
        {
            told = delegate(IntPtr hook, uint what, IntPtr window, int part, int child, uint by, uint time)
            {
                long at = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
                StringBuilder kind = new StringBuilder(200); GetClassName(window, kind, 200);
                StringBuilder title = new StringBuilder(200); GetWindowText(window, title, 200);
                Came one = new Came { at = at, process = "", title = title.ToString(), kind = kind.ToString(), age = -1 };
                try
                {
                    uint id; GetWindowThreadProcessId(window, out id);
                    using (Process process = Process.GetProcessById((int)id)) { one.process = process.ProcessName; one.age = at - new DateTimeOffset(process.StartTime).ToUnixTimeMilliseconds(); }
                }
                catch (Exception) { /* It is gone already, or belongs to somebody else. */ }
                lock (fronts) fronts.Add(one);
            };
            SetWinEventHook(3, 3, IntPtr.Zero, told, 0, 0, 0); // EVENT_SYSTEM_FOREGROUND, from every program
            MSG message;
            while (GetMessage(out message, IntPtr.Zero, 0, 0) > 0) { }
        });
        thread.IsBackground = true;
        thread.Start();
    }

    public static Came[] Fronts(long since)
    {
        lock (fronts) return fronts.FindAll(delegate(Came one) { return one.at >= since; }).ToArray();
    }

    static void Key(byte key, bool up) { keybd_event(key, (byte)MapVirtualKey(key, 0), up ? 2u : 0u, UIntPtr.Zero); }

    public static void Press(int[] keys, int hold)
    {
        foreach (int key in keys) { Key((byte)key, false); Thread.Sleep(10); }
        Thread.Sleep(hold);
        for (int i = keys.Length - 1; i >= 0; i--) Key((byte)keys[i], true);
    }

    /// Presses the keys in one order and releases them in another.
    public static void PressAndRelease(int[] down, int[] up, int hold)
    {
        foreach (int key in down) { Key((byte)key, false); Thread.Sleep(15); }
        Thread.Sleep(hold);
        foreach (int key in up) { Key((byte)key, true); Thread.Sleep(15); }
    }

    /// Adds a second keyboard language, such as "00000439" for Hindi, so that Alt and Shift switch between the two.
    public static bool AddLanguage(string layout) { return LoadKeyboardLayout(layout, 0x80) != IntPtr.Zero; }

    /// The keyboard language of the program in front.
    public static int Language()
    {
        uint process; uint thread = GetWindowThreadProcessId(GetForegroundWindow(), out process);
        return (int)(GetKeyboardLayout(thread).ToInt64() & 0xffff);
    }

    /// Types, and says which windows were in front while it did, each one with the number of the letter before which it came.
    public static string Type(string text)
    {
        string seen = ""; IntPtr last = new IntPtr(-1); int at = 0;
        foreach (char letter in text)
        {
            IntPtr front = GetForegroundWindow();
            if (front != last) { Window one = Describe(front); seen += at + ": " + (front == IntPtr.Zero ? "nothing" : one.process + " \"" + one.title + "\"") + "  "; last = front; }
            at++;
            short how = VkKeyScan(letter);
            bool shift = (how & 0x100) != 0;
            if (shift) Key(16, false);
            Key((byte)(how & 0xff), false); Key((byte)(how & 0xff), true);
            if (shift) Key(16, true);
            Thread.Sleep(15);
        }
        return seen.Trim();
    }

    public static void Click(int x, int y, int times)
    {
        SetCursorPos(x, y); Thread.Sleep(60);
        for (int i = 0; i < times; i++) { mouse_event(2, 0, 0, 0, UIntPtr.Zero); Thread.Sleep(40); mouse_event(4, 0, 0, 0, UIntPtr.Zero); Thread.Sleep(60); }
    }

    /// Presses the button of the mouse and keeps it down.
    public static void Hold(int x, int y, int time)
    {
        SetCursorPos(x, y); Thread.Sleep(80);
        mouse_event(2, 0, 0, 0, UIntPtr.Zero); Thread.Sleep(time); mouse_event(4, 0, 0, 0, UIntPtr.Zero);
    }

    public static void RightClick(int x, int y)
    {
        SetCursorPos(x, y); Thread.Sleep(60);
        mouse_event(8, 0, 0, 0, UIntPtr.Zero); Thread.Sleep(40); mouse_event(16, 0, 0, 0, UIntPtr.Zero);
    }

    public static void Point(int x, int y) { SetCursorPos(x, y); }

    public static void Drag(int x, int y, int toX, int toY)
    {
        SetCursorPos(x, y); Thread.Sleep(100);
        mouse_event(2, 0, 0, 0, UIntPtr.Zero); Thread.Sleep(100);
        SetCursorPos(x - 3, y); Thread.Sleep(30); SetCursorPos(x - 6, y); Thread.Sleep(120);
        for (int i = 1; i <= 25; i++) { SetCursorPos(x + (toX - x) * i / 25, y + (toY - y) * i / 25); Thread.Sleep(20); }
        Thread.Sleep(150);
        mouse_event(4, 0, 0, 0, UIntPtr.Zero);
    }

    static Color Look(int x, int y)
    {
        using (Bitmap dot = new Bitmap(1, 1)) using (Graphics graphics = Graphics.FromImage(dot)) { graphics.CopyFromScreen(x, y, 0, 0, new Size(1, 1)); return dot.GetPixel(0, 0); }
    }

    public static int[] Pixel(int x, int y) { Color color = Look(x, y); return new int[] { color.R, color.G, color.B }; }

    /// Presses the keys and looks at one place of the screen for half a second. Returns each new colour with the time when it came.
    public static int[][] Watch(int[] keys, int x, int y)
    {
        List<int[]> seen = new List<int[]>();
        Color last = Look(x, y);
        seen.Add(new int[] { 0, last.R, last.G, last.B });
        foreach (int key in keys) Key((byte)key, false);
        Stopwatch watch = Stopwatch.StartNew();
        while (watch.ElapsedMilliseconds < 500)
        {
            Color now = Look(x, y);
            if (now != last) seen.Add(new int[] { (int)watch.ElapsedMilliseconds, now.R, now.G, now.B });
            last = now;
        }
        for (int i = keys.Length - 1; i >= 0; i--) Key((byte)keys[i], true);
        return seen.ToArray();
    }

    [StructLayout(LayoutKind.Sequential, Pack = 1)] struct Right { public int Count; public long Id; public int On; }
    [DllImport("advapi32.dll")] static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
    [DllImport("advapi32.dll", CharSet = CharSet.Unicode)] static extern bool LookupPrivilegeValue(string system, string name, out long id);
    [DllImport("advapi32.dll")] static extern bool AdjustTokenPrivileges(IntPtr token, bool none, ref Right right, int size, IntPtr before, IntPtr needed);
    [DllImport("ntdll.dll")] static extern int NtSetSystemInformation(int what, ref int how, int size);

    /// Empties what Windows keeps in the memory of the files that it has read. So the next start of a program has to read
    /// everything from the disk, as after the PC was switched on.
    public static bool ForgetFiles()
    {
        IntPtr token; Right right = new Right { Count = 1, On = 2 };
        OpenProcessToken(Process.GetCurrentProcess().Handle, 0x28, out token);
        LookupPrivilegeValue(null, "SeProfileSingleProcessPrivilege", out right.Id);
        AdjustTokenPrivileges(token, false, ref right, 0, IntPtr.Zero, IntPtr.Zero);
        int write = 3, forget = 4;
        return NtSetSystemInformation(80, ref write, 4) == 0 && NtSetSystemInformation(80, ref forget, 4) == 0;
    }

    public static void Picture(string file, int left, int top, int width, int height)
    {
        using (Bitmap picture = new Bitmap(width, height)) using (Graphics graphics = Graphics.FromImage(picture))
        {
            graphics.CopyFromScreen(left, top, 0, 0, new Size(width, height));
            picture.Save(file, ImageFormat.Png);
        }
    }

    [DllImport("user32.dll")] static extern IntPtr SendMessageTimeout(IntPtr window, uint message, IntPtr one, IntPtr two, uint how, uint time, out IntPtr answer);

    /// Asks a window as Windows does before it shuts down. Nothing follows, because Windows itself has not asked. False: it wants to stay.
    public static bool MayEnd(long window)
    {
        IntPtr answer;
        if (SendMessageTimeout(new IntPtr(window), 0x0011, IntPtr.Zero, IntPtr.Zero, 0, 5000, out answer) == IntPtr.Zero) throw new Exception("it does not answer");
        return answer != IntPtr.Zero;
    }
    /// And then it stays after all.
    public static bool Stays(long window) { IntPtr answer; return SendMessageTimeout(new IntPtr(window), 0x0016, IntPtr.Zero, IntPtr.Zero, 0, 5000, out answer) != IntPtr.Zero; }

    [DllImport("user32.dll")] static extern bool SystemParametersInfo(uint what, uint one, IntPtr two, uint how);

    /// Turns on the animations of Windows, as nearly every PC has them. A server has them off.
    public static bool Animate() { return SystemParametersInfo(0x1043, 0, (IntPtr)1, 3); }

    public static bool Take(int modifiers, int key) { return RegisterHotKey(IntPtr.Zero, 1, (uint)modifiers, (uint)key); }
    public static bool GiveBack() { return UnregisterHotKey(IntPtr.Zero, 1); }
}
'@

# Where something with this name is in the taskbar or in an open menu, as a screen reader would find it.
function Find-Named([string]$name) {
  $condition = New-Object Windows.Automation.PropertyCondition([Windows.Automation.AutomationElement]::NameProperty, $name)
  foreach ($window in [Windows.Automation.AutomationElement]::RootElement.FindAll([Windows.Automation.TreeScope]::Children, [Windows.Automation.Condition]::TrueCondition)) {
    if ($window.Current.ClassName -notin 'Shell_TrayWnd', 'TopLevelWindowForOverflowXamlIsland', 'NotifyIconOverflowWindow', '#32768') { continue }
    $found = $window.FindFirst([Windows.Automation.TreeScope]::Descendants, $condition)
    if ($found -and -not $found.Current.IsOffscreen) { $r = $found.Current.BoundingRectangle; return @{ x = [int]($r.X + $r.Width / 2); y = [int]($r.Y + $r.Height / 2) } }
  }
}

# What notifications are on the screen: all the words in them.
function Get-Toasts([string]$app) {
  [void][Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime]
  , @([Windows.UI.Notifications.ToastNotificationManager]::History.GetHistory($app) | ForEach-Object { $_.Content.GetXml() })
}

# Presses a button by its name, in the first window whose title fits.
function Invoke-Named([string]$window, [string]$name) {
  $all = [Windows.Automation.Condition]::TrueCondition
  $condition = New-Object Windows.Automation.PropertyCondition([Windows.Automation.AutomationElement]::NameProperty, $name)
  foreach ($one in [Windows.Automation.AutomationElement]::RootElement.FindAll([Windows.Automation.TreeScope]::Children, $all)) {
    if ($one.Current.Name -notmatch $window) { continue }
    $button = $one.FindFirst([Windows.Automation.TreeScope]::Descendants, $condition)
    if ($button) { $button.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke(); return $true }
  }
  $false
}

# Windows hides new icons behind a little arrow. This puts the one of a program beside the clock, as a user can in the
# settings of the taskbar, and returns what it is called.
function Show-Icon([string]$program) {
  $icons = @(Get-ChildItem 'HKCU:\Control Panel\NotifyIconSettings' | Get-ItemProperty | Where-Object ExecutablePath -like "*\$program")
  $icons | ForEach-Object { Set-ItemProperty $_.PSPath IsPromoted 1 -Type DWord }
  , @($icons | ForEach-Object { "$($_.InitialTooltip)" })
}

# What a screen reader finds in the taskbar.
function Get-TaskbarNames {
  $all = [Windows.Automation.Condition]::TrueCondition
  $names = foreach ($window in [Windows.Automation.AutomationElement]::RootElement.FindAll([Windows.Automation.TreeScope]::Children, $all)) {
    if ($window.Current.ClassName -ne 'Shell_TrayWnd') { continue }
    foreach ($part in $window.FindAll([Windows.Automation.TreeScope]::Descendants, $all)) { if ($part.Current.Name) { $part.Current.Name } }
  }
  , @($names)
}

# The address with this beginning that a browser has been started with.
function Get-OpenedAddress([string]$start) {
  $line = Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($start) } | Select-Object -First 1 -ExpandProperty CommandLine
  if ($line) { [regex]::Match($line, [regex]::Escape($start) + '[^"\s]*').Value }
}

# How much memory and time the app and the browser part behind its windows use. "private" is what the Task Manager shows. What the app has
# opened for the user, such as a browser, is another program.
function Measure-App([string]$name) {
  $all = Get-CimInstance Win32_Process | Where-Object Name -in "$name.exe", 'msedgewebview2.exe'
  $ids = @($all | Where-Object Name -eq "$name.exe" | ForEach-Object ProcessId)
  if ($ids.Count -eq 0) { throw "$name is not running" }
  do { $count = $ids.Count; $ids = @($all | Where-Object { $ids -contains $_.ProcessId -or $ids -contains $_.ParentProcessId } | ForEach-Object ProcessId) } while ($ids.Count -gt $count)
  $processes = @(Get-Process -Id $ids -ErrorAction SilentlyContinue)
  $each = @(Get-CimInstance Win32_PerfRawData_PerfProc_Process | Where-Object { $ids -contains $_.IDProcess })
  $private = ($each | Measure-Object WorkingSetPrivate -Sum).Sum
  # What a browser process is for stands in its command line.
  $parts = @($each | ForEach-Object {
    $id = $_.IDProcess; $of = $all | Where-Object ProcessId -eq $id
    $kind = if ("$($of.CommandLine)" -match '--type=([\w-]+)(?:.*--utility-sub-type=(\S+))?') { "$($Matches[1]) $($Matches[2])".Trim() } else { "$($of.Name)" }
    "$kind $([math]::Round($_.WorkingSetPrivate / 1MB, 1))"
  })
  @{ processes = $processes.Count; parts = $parts; private_mb = [math]::Round($private / 1MB, 1); cpu_seconds = ($processes | ForEach-Object { $_.TotalProcessorTime.TotalSeconds } | Measure-Object -Sum).Sum; cores = [Environment]::ProcessorCount }
}

# Whatever window this runs in, Hindi letters stay as they are.
[Console]::OutputEncoding = [Console]::InputEncoding = New-Object Text.UTF8Encoding $false

[Hands]::WatchTheFront()
while ($null -ne ($line = [Console]::In.ReadLine())) {
  try {
    $ask = $line | ConvertFrom-Json
    $answer = switch ($ask.do) {
      'windows' { , @([Hands]::Windows($ask.process)) }
      'all_windows' { , @([Hands]::All()) }
      'foreground' { [Hands]::Foreground() }
      'front' { [Hands]::Front($ask.handle) }
      'fronts' { , @([Hands]::Fronts([long]$ask.since)) }
      'press' { [Hands]::Press([int[]]$ask.keys, $ask.hold); $true }
      'press_and_release' { [Hands]::PressAndRelease([int[]]$ask.down, [int[]]$ask.up, $ask.hold); $true }
      'add_language' { [Hands]::AddLanguage($ask.layout) }
      'language' { [Hands]::Language() }
      'type' { [Hands]::Type($ask.text) }
      'click' { [Hands]::Click($ask.x, $ask.y, $ask.times); $true }
      'right_click' { [Hands]::RightClick($ask.x, $ask.y); $true }
      'hold' { [Hands]::Hold($ask.x, $ask.y, $ask.time); $true }
      'clipboard' { "$(Get-Clipboard -Raw)" }
      'set_clipboard' { Set-Clipboard -Value $ask.text; $true }
      'toasts' { Get-Toasts $ask.app }
      'press_named' { Invoke-Named $ask.window $ask.name }
      'point' { [Hands]::Point($ask.x, $ask.y); $true }
      'drag' { [Hands]::Drag($ask.x, $ask.y, $ask.to_x, $ask.to_y); $true }
      'pixel' { , @([Hands]::Pixel($ask.x, $ask.y)) }
      'watch' { , @([Hands]::Watch([int[]]$ask.keys, $ask.x, $ask.y)) }
      'forget_files' { [Hands]::ForgetFiles() }
      'opened' { Get-OpenedAddress $ask.start }
      'started' { [DateTimeOffset]::new((Get-Process $ask.process | Sort-Object StartTime | Select-Object -First 1).StartTime).ToUnixTimeMilliseconds() }
      'picture' { [Hands]::Picture($ask.file, $ask.left, $ask.top, $ask.width, $ask.height); $true }
      'animate' { [Hands]::Animate() }
      'take' { [Hands]::Take($ask.modifiers, $ask.key) }
      'give_back' { [Hands]::GiveBack() }
      'may_end' { [Hands]::MayEnd($ask.handle) }
      'stays' { [Hands]::Stays($ask.handle) }
      'find' { Find-Named $ask.name }
      'show_icon' { Show-Icon $ask.program }
      'taskbar' { Get-TaskbarNames }
      'measure' { Measure-App $ask.process }
      default { throw 'unknown question' }
    }
    # "Nothing" from a function would otherwise become an empty object.
    if ($null -eq $answer) { $answer = $null }
    [Console]::Out.WriteLine((@{ answer = $answer } | ConvertTo-Json -Compress -Depth 5))
  } catch {
    [Console]::Out.WriteLine((@{ error = "$_" } | ConvertTo-Json -Compress))
  }
  [Console]::Out.Flush()
}
