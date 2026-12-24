import { execFile } from 'node:child_process'

// One script serves both modes. apply journals each change and prints the journal; undo replays a journal.
// Only the fixed extension list and key shapes below are written.
export const WINDOWS_ASSOCIATION_SCRIPT = String.raw`
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$ErrorActionPreference = 'Stop'
$mode = $env:MOONBEAM_ASSOC_MODE
$exe = $env:MOONBEAM_ASSOC_EXE
$enabled = $env:MOONBEAM_ASSOC_ENABLED -eq '1'
$notify = $true
if (-not $exe) { throw 'missing executable path' }
$root = [Microsoft.Win32.Registry]::CurrentUser
$classes = 'Software\Classes'
$userChoices = 'Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts'
$command = '"' + $exe + '" "%1"'
$commandShape = '^"[^"]+" "%1"$'
$oldCommandShape = '^"([^"]+\\MoonBeam\.exe)" "%1"$'
$exts = @('pdf', 'md', 'docx', 'epub', 'txt')
$journal = New-Object System.Collections.ArrayList

function Read-Value([string]$path, [string]$name) {
  $key = $root.OpenSubKey($path, $false)
  if ($null -eq $key) { return $null }
  try { return $key.GetValue($name) } finally { $key.Close() }
}
function Test-Key([string]$path) {
  $key = $root.OpenSubKey($path, $false)
  if ($null -eq $key) { return $false }
  $key.Close()
  return $true
}
function Write-Value([string]$path, [string]$name, $value) {
  $key = $root.CreateSubKey($path)
  try { $key.SetValue($name, $value) } finally { $key.Close() }
}
function Test-OpenWith([string]$ext, [string]$id) {
  $key = $root.OpenSubKey("$classes\.$ext\OpenWithProgids", $false)
  if ($null -eq $key) { return $false }
  try { return ($key.GetValueNames() -contains $id) } finally { $key.Close() }
}
function Set-OpenWith([string]$ext, [string]$id, [bool]$present) {
  if ($present) {
    $key = $root.CreateSubKey("$classes\.$ext\OpenWithProgids")
    try { $key.SetValue($id, [byte[]]@(), [Microsoft.Win32.RegistryValueKind]::None) } finally { $key.Close() }
  } else {
    $key = $root.OpenSubKey("$classes\.$ext\OpenWithProgids", $true)
    if ($null -ne $key) { try { $key.DeleteValue($id, $false) } finally { $key.Close() } }
  }
}
# Current command is ours, or it is a MoonBeam.exe install that no longer exists and whose label and icon are ours.
function Test-ManagedClass([string]$ext) {
  $id = "MoonBeam.$ext"
  $current = [string](Read-Value "$classes\$id\shell\open\command" '')
  if ($current -eq $command) { return $true }
  if (-not ($current -cmatch $oldCommandShape)) { return $false }
  $oldExe = $Matches[1]
  $label = [string](Read-Value "$classes\$id" '')
  $icon = [string](Read-Value "$classes\$id\DefaultIcon" '')
  return ($label -eq "MoonBeam $ext") -and ($icon -eq "$oldExe,0") -and (-not [IO.File]::Exists($oldExe))
}
function Invoke-Journal($entries) {
  for ($i = $entries.Count - 1; $i -ge 0; $i--) {
    $entry = $entries[$i]
    if ($exts -notcontains $entry.ext) { throw 'unknown extension in journal' }
    $id = "MoonBeam.$($entry.ext)"
    switch ($entry.op) {
      'deleteClass' {
        # Only remove a class that still carries our current command.
        if ((Read-Value "$classes\$id\shell\open\command" '') -eq $command) { $root.DeleteSubKeyTree("$classes\$id", $false) }
      }
      'addOpenWith' { if (-not (Test-OpenWith $entry.ext $id)) { Set-OpenWith $entry.ext $id $true } }
      'removeOpenWith' { Set-OpenWith $entry.ext $id $false }
      'restoreClass' {
        if (-not (Test-Key "$classes\$id")) {
          if ($entry.command -cnotmatch $commandShape) { throw 'unexpected command in journal' }
          if ($entry.defaultValue) { Write-Value "$classes\$id" '' $entry.defaultValue }
          if ($entry.icon) { Write-Value "$classes\$id\DefaultIcon" '' $entry.icon }
          Write-Value "$classes\$id\shell\open\command" '' $entry.command
        }
      }
      'retargetClass' {
        if ((Read-Value "$classes\$id\shell\open\command" '') -eq $command) {
          if ($entry.command -cnotmatch $commandShape) { throw 'unexpected command in journal' }
          Write-Value "$classes\$id\DefaultIcon" '' $entry.icon
          Write-Value "$classes\$id\shell\open\command" '' $entry.command
        }
      }
      default { throw 'unknown journal operation' }
    }
  }
}

if ($mode -eq 'undo') {
  $entries = ConvertFrom-Json -InputObject $env:MOONBEAM_ASSOC_JOURNAL
  Invoke-Journal @($entries)
  return
}

$nativeReady = $false
if ($notify) {
  try {
    Add-Type -Namespace MoonBeamShell -Name Native -MemberDefinition '[System.Runtime.InteropServices.DllImport("shell32.dll")] public static extern void SHChangeNotify(int e, uint f, System.IntPtr a, System.IntPtr b);'
    $nativeReady = $true
  } catch { $nativeReady = $false }
}

try {
  $changed = $false
  if ($enabled) {
    foreach ($ext in $exts) {
      $id = "MoonBeam.$ext"
      if ((Test-Key "$classes\$id") -and -not (Test-ManagedClass $ext)) {
        throw "$id is owned by another command"
      }
    }
    foreach ($ext in $exts) {
      $id = "MoonBeam.$ext"
      if ((Read-Value "$classes\$id\shell\open\command" '') -ne $command) {
        if (Test-Key "$classes\$id") {
          if (-not (Test-ManagedClass $ext)) { throw "$id appeared with another command after preflight" }
          [void]$journal.Add(@{
            op = 'retargetClass'
            ext = $ext
            command = [string](Read-Value "$classes\$id\shell\open\command" '')
            icon = [string](Read-Value "$classes\$id\DefaultIcon" '')
          })
          Write-Value "$classes\$id\DefaultIcon" '' "$exe,0"
          Write-Value "$classes\$id\shell\open\command" '' $command
        } else {
          [void]$journal.Add(@{ op = 'deleteClass'; ext = $ext })
          Write-Value "$classes\$id" '' "MoonBeam $ext"
          Write-Value "$classes\$id\DefaultIcon" '' "$exe,0"
          Write-Value "$classes\$id\shell\open\command" '' $command
        }
        $changed = $true
      }
      if (-not (Test-OpenWith $ext $id)) {
        [void]$journal.Add(@{ op = 'removeOpenWith'; ext = $ext })
        Set-OpenWith $ext $id $true
        $changed = $true
      }
    }
  } else {
    foreach ($ext in $exts) {
      $id = "MoonBeam.$ext"
      if (-not (Test-ManagedClass $ext)) { continue }
      if (Test-OpenWith $ext $id) {
        [void]$journal.Add(@{ op = 'addOpenWith'; ext = $ext })
        Set-OpenWith $ext $id $false
        $changed = $true
      }
      $chosen = ([string](Read-Value "$userChoices\.$ext\UserChoice" 'ProgId') -eq $id) -or ((Read-Value "$classes\.$ext" '') -eq $id)
      if (-not $chosen) {
        [void]$journal.Add(@{
          op = 'restoreClass'
          ext = $ext
          defaultValue = [string](Read-Value "$classes\$id" '')
          icon = [string](Read-Value "$classes\$id\DefaultIcon" '')
          command = [string](Read-Value "$classes\$id\shell\open\command" '')
        })
        $root.DeleteSubKeyTree("$classes\$id", $false)
        $changed = $true
      }
    }
  }
  if ($changed -and $nativeReady) {
    try { [MoonBeamShell.Native]::SHChangeNotify(0x08000000, 0, [IntPtr]::Zero, [IntPtr]::Zero) } catch { }
  }
  Write-Output (ConvertTo-Json -InputObject @($journal.ToArray()) -Compress -Depth 4)
} catch {
  Invoke-Journal $journal.ToArray()
  throw
}
`

export type WindowsScriptRunner = (
  file: string,
  args: string[],
  options: { env: NodeJS.ProcessEnv; windowsHide: boolean; timeout: number }
) => Promise<string>

const runPowerShell: WindowsScriptRunner = (file, args, options) =>
  new Promise((resolve, reject) => {
    execFile(file, args, { ...options, encoding: 'utf8' }, (err, stdout) => (err ? reject(err) : resolve(String(stdout))))
  })

async function invoke(runner: WindowsScriptRunner, env: Record<string, string>, executable: string): Promise<string> {
  try {
    return await runner('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_ASSOCIATION_SCRIPT], {
      env: { ...process.env, MOONBEAM_ASSOC_EXE: executable, ...env },
      windowsHide: true,
      timeout: 30_000
    })
  } catch (err) {
    throw new Error('无法更改 Windows 文件关联，请检查系统权限后重试。', { cause: err })
  }
}

// Returns an undo for exactly the changes this call made; an empty journal makes undo a no-op.
export async function runWindowsFileAssociationScript(
  enabled: boolean,
  executable: string,
  runner: WindowsScriptRunner = runPowerShell
): Promise<() => Promise<void>> {
  const stdout = await invoke(
    runner,
    { MOONBEAM_ASSOC_MODE: 'apply', MOONBEAM_ASSOC_ENABLED: enabled ? '1' : '0', MOONBEAM_ASSOC_JOURNAL: '' },
    executable
  )
  const journal = stdout.trim().split(/\r?\n/).pop() || '[]'
  return async () => {
    if (journal === '[]') return
    await invoke(runner, { MOONBEAM_ASSOC_MODE: 'undo', MOONBEAM_ASSOC_ENABLED: '0', MOONBEAM_ASSOC_JOURNAL: journal }, executable)
  }
}
