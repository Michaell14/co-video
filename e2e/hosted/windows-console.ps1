# What try-share.ts needs on Windows and Node cannot do: a console window of its own, and ending what
# runs in it the way a person does.
#
#   open <line> <file>    a new window that runs the line; its output goes to <file> and <file>.err,
#                         its process id to <file>.id
#   interrupt <id>        presses Ctrl+C there
#   close <id>            closes the window
#   list <file>           every process with its command line, into the file
param([string]$Do, [string]$What, [string]$File)
$ErrorActionPreference = 'Stop'

if ($Do -eq 'list') {
  $lines = Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.CommandLine)" }
  [System.IO.File]::WriteAllLines($What, [string[]]$lines)
  return
}

Add-Type -Namespace Tandem -Name Native -MemberDefinition @'
[DllImport("kernel32.dll")] public static extern bool FreeConsole();
[DllImport("kernel32.dll")] public static extern bool AttachConsole(uint processId);
[DllImport("kernel32.dll")] public static extern bool SetConsoleCtrlHandler(IntPtr handler, bool add);
[DllImport("kernel32.dll")] public static extern bool GenerateConsoleCtrlEvent(uint what, uint group);
[DllImport("kernel32.dll")] public static extern IntPtr GetConsoleWindow();
[DllImport("user32.dll")] public static extern bool PostMessage(IntPtr window, uint message, IntPtr w, IntPtr l);
'@

if ($Do -eq 'open') {
  # Whatever started this may have switched Ctrl+C off for itself, and a new window would inherit
  # that. In one that a person opens it is on.
  [void][Tandem.Native]::SetConsoleCtrlHandler([System.IntPtr]::Zero, $false)
  # In this form no quotation mark has to survive another command line. Restricted is what a Windows
  # nobody has changed is set to: it runs no script files.
  $code = [System.Convert]::ToBase64String([System.Text.Encoding]::Unicode.GetBytes($What))
  # Hidden, because Windows may hand a visible window over to its newer terminal, where it is a
  # window of somebody else.
  $window = Start-Process 'powershell.exe' -PassThru -WindowStyle Hidden `
    -ArgumentList "-NoProfile -ExecutionPolicy Restricted -OutputFormat Text -EncodedCommand $code" `
    -RedirectStandardOutput $File -RedirectStandardError "$File.err"
  [System.IO.File]::WriteAllText("$File.id", [string]$window.Id)
  return
}

# A program can only reach the console it belongs to, so this one changes over to that window.
[void][Tandem.Native]::FreeConsole()
if (-not [Tandem.Native]::AttachConsole([uint32]$What)) { throw "there is no console of process $What" }
if ($Do -eq 'close') {
  $window = [Tandem.Native]::GetConsoleWindow()
  if ($window -eq [System.IntPtr]::Zero) { throw "the console of process $What has no window" }
  # Out again first: everybody who belongs to a console that is closed is ended with it.
  [void][Tandem.Native]::FreeConsole()
  # 0x10 is WM_CLOSE, what the cross in the corner sends.
  $done = [Tandem.Native]::PostMessage($window, 0x10, [System.IntPtr]::Zero, [System.IntPtr]::Zero)
} else {
  # Everybody in that console gets it, this one as well, which is not to be ended by it.
  [void][Tandem.Native]::SetConsoleCtrlHandler([System.IntPtr]::Zero, $true)
  $done = [Tandem.Native]::GenerateConsoleCtrlEvent(0, 0)
}
if (-not $done) { throw "$Do did not get through to process $What" }
