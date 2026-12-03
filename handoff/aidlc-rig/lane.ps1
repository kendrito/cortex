<#
 Lane helper, dot-sourced by start.ps1, stop.ps1 and lock.ps1 (RIG.md "Lanes"). Mirrors lib\lane.mjs over the
 same lanes.json, so PowerShell and Node agree on every port and folder of a lane.
   . .\lane.ps1 ; $L = Get-RigLane -Lane 2 [-Port 3091] [-HomeDir <dir>] [-WorkspacesDir <dir>]
 Folders: "cortex" and "buildDir" (the lock folder) of lanes.json are taken against the rig folder when they are not
 absolute; RIG_CORTEX, RIG_LOCK_DIR and RIG_WORKSPACES win over the file; workspaces default to <temp>\cortex-rig.
 $L.Model is the model route (lanes.json "model"): providerId, displayName, baseURL, apiKeyEnv, id, secondId.
 Also here, for the same three scripts: whose process the number in a pid file or a lock is (Test-RigCommandLine,
 Get-RigProcess, Test-RigLanePid, Test-RigHolderPid; the same rules as lib\proc.mjs) and which home folders the rig
 may wipe (Test-RigInside, Test-RigOwnHome).
#>
$RigReservedPort = 3080
$RigHomeMarker = 'rig-home.txt'

<#
 Is this command line the lane's server, its fault proxy or a scenario run? Pure (the same rules as lib\proc.mjs).
   server: holds apps\cli\lib\bin.js and "--port <Number>";  proxy: holds faultproxy.mjs and "--lane <Number>";
   runner: holds scenarios\run.mjs.
#>
function Test-RigCommandLine {
  param([string]$CommandLine, [ValidateSet('server', 'proxy', 'runner')][string]$Kind, [int]$Number = 0)
  $cl = ([string]$CommandLine).Replace('/', '\').Replace('"', ' ').ToLowerInvariant()
  switch ($Kind) {
    'server' { return $cl.Contains('apps\cli\lib\bin.js') -and $cl -match "--port[ =]+$Number(\s|$)" }
    'proxy'  { return $cl.Contains('faultproxy.mjs') -and $cl -match "--lane[ =]+$Number(\s|$)" }
    'runner' { return $cl.Contains('scenarios\run.mjs') }
  }
  return $false
}

<# The running process with this id (Win32_Process: ProcessId, Name, CommandLine, CreationDate), or $null. #>
function Get-RigProcess {
  param([int]$Id)
  if ($Id -le 0) { return $null }
  return Get-CimInstance Win32_Process -Filter "ProcessId=$Id" -ErrorAction SilentlyContinue | Select-Object -First 1
}

<# The first line of a pid file as a number, 0 when the file is missing or holds no number. #>
function Read-RigPidFile {
  param([string]$File)
  $id = 0
  if (Test-Path -LiteralPath $File) { [void][int]::TryParse(([string](Get-Content -LiteralPath $File -ErrorAction SilentlyContinue | Select-Object -First 1)).Trim(), [ref]$id) }
  return $id
}

<#
 Is process $Id this lane's server (Kind server) or fault proxy (Kind proxy)? A pid file can outlive its process (a
 crash, a reboot) and Windows then gives the number to another program: only a process whose command line is the
 lane's own counts. The server's port is the one lane.json names for this very pid (a start with -Port), else the
 lane's.
#>
function Test-RigLanePid {
  param($L, [int]$Id, [ValidateSet('server', 'proxy')][string]$Kind)
  $proc = Get-RigProcess -Id $Id
  if ($null -eq $proc) { return $false }
  if ($Kind -eq 'proxy') { return Test-RigCommandLine -CommandLine $proc.CommandLine -Kind proxy -Number $L.Lane }
  $port = [int]$L.Port
  try {
    $state = Get-Content -Raw -LiteralPath $L.LaneState -ErrorAction Stop | ConvertFrom-Json
    if ([int]$state.pid -eq $Id -and [int]$state.port -gt 0) { $port = [int]$state.port }
  } catch { }
  return Test-RigCommandLine -CommandLine $proc.CommandLine -Kind server -Number $port
}

<#
 Is process $Id still the holder a lock named with pid=? It is when it runs and was started before the lock was
 taken ($Taken, UTC: a number Windows gave to a later program is not the holder). When either time cannot be read,
 only a scenario run (scenarios\run.mjs) counts.
#>
function Test-RigHolderPid {
  param([int]$Id, [datetime]$Taken = [datetime]::MinValue)
  $proc = Get-RigProcess -Id $Id
  if ($null -eq $proc) { return $false }
  if ($Taken -gt [datetime]::MinValue -and $null -ne $proc.CreationDate) { return $proc.CreationDate.ToUniversalTime() -le $Taken.AddSeconds(5) }
  return Test-RigCommandLine -CommandLine $proc.CommandLine -Kind runner
}

<# Is $Dir the folder $Tree or inside it (case and slash direction ignored)? Pure. #>
function Test-RigInside {
  param([string]$Dir, [string]$Tree)
  if (-not $Dir -or -not $Tree) { return $false }
  $d = [IO.Path]::GetFullPath($Dir).TrimEnd([char]92, [char]47).ToLowerInvariant()
  $t = [IO.Path]::GetFullPath($Tree).TrimEnd([char]92, [char]47).ToLowerInvariant()
  return $d -eq $t -or $d.StartsWith($t + [char]92)
}

<#
 May the rig wipe this home folder (start.ps1 -Fresh)? Only one it made: a folder inside the rig folder or the
 workspaces root, or one that holds the marker file start.ps1 writes into every home it creates.
#>
function Test-RigOwnHome {
  param([string]$HomeDir, [string]$Rig, [string]$WorkspacesRoot)
  if (Test-RigInside -Dir $HomeDir -Tree $Rig) { return $true }
  if (Test-RigInside -Dir $HomeDir -Tree $WorkspacesRoot) { return $true }
  return Test-Path -LiteralPath (Join-Path $HomeDir $RigHomeMarker)
}

function Get-RigLane {
  param([int]$Lane = 1, [int]$Port = 0, [string]$HomeDir = '', [string]$WorkspacesDir = '')
  $rig = $PSScriptRoot
  $table = Get-Content -Raw -LiteralPath (Join-Path $rig 'lanes.json') | ConvertFrom-Json
  $row = $table.lanes."$Lane"
  if ($null -eq $row) { throw "Unknown lane $Lane. Lanes: $(( $table.lanes.PSObject.Properties.Name) -join ', ')." }
  $root = [IO.Path]::GetFullPath((Join-Path $rig $row.root))
  $logs = Join-Path $root 'logs'
  $p = if ($Port -gt 0) { $Port } else { [int]$row.port }
  if ($p -eq $RigReservedPort) { throw 'Port 3080 is reserved for a Cortex a person runs on this machine beside the rig; the rig never uses it.' }
  $abs = { param($x) if ([IO.Path]::IsPathRooted($x)) { $x } else { [IO.Path]::GetFullPath((Join-Path $rig $x)) } }
  # the same rules as lib\lane.mjs resolveTable: "cortex" and "buildDir" against the rig root when not absolute,
  # RIG_CORTEX / RIG_LOCK_DIR / RIG_WORKSPACES first, workspaces under the temp folder unless named
  # the temp folder as Node's os.tmpdir() reads it (TEMP, then TMP), so both sides name the same workspaces root
  $tmp = if ($env:TEMP) { $env:TEMP } elseif ($env:TMP) { $env:TMP } else { [IO.Path]::GetTempPath() }
  if ($tmp.Length -gt 3) { $tmp = $tmp.TrimEnd('\') }
  $has = { param($k) ($table.PSObject.Properties.Name -contains $k) -and $table.$k }
  $cortex = & $abs $(if ($env:RIG_CORTEX) { $env:RIG_CORTEX } elseif (& $has 'cortex') { $table.cortex } else { '../cortex' })
  $lockDir = & $abs $(if ($env:RIG_LOCK_DIR) { $env:RIG_LOCK_DIR } elseif (& $has 'buildDir') { $table.buildDir } else { 'locks' })
  $workspaces = & $abs $(if ($env:RIG_WORKSPACES) { $env:RIG_WORKSPACES } elseif (& $has 'workspaces') { $table.workspaces } else { Join-Path $tmp 'cortex-rig' })
  # the model route: lanes.json "model" over the defaults of lib\lane.mjs MODEL_DEFAULTS
  $model = [ordered]@{ providerId = 'model-gateway'; displayName = 'Model gateway'; baseURL = 'https://models.internal/api/v1'; apiKeyEnv = 'RIG_MODEL_API_KEY'; id = 'deepseek/deepseek-v4.1-flash-1017'; secondId = 'deepseek/deepseek-v4.1-flash' }
  if (($table.PSObject.Properties.Name -contains 'model') -and $table.model) { foreach ($mp in $table.model.PSObject.Properties) { if ($model.Contains($mp.Name) -and $mp.Value) { $model[$mp.Name] = [string]$mp.Value } } }
  [pscustomobject]@{
    Lane         = $Lane
    Role         = if ($row.PSObject.Properties.Name -contains 'role') { [string]$row.role } else { 'scenario' }
    Port         = $p
    Cdp          = [int]$row.cdp
    Proxy        = [int]$row.proxy
    Root         = $root
    Home         = if ($HomeDir) { & $abs $HomeDir } else { Join-Path $root 'home' }
    # outside the rig tree (lanes.json "workspaces"): a live run's model must not reach the rig by walking up
    WorkspacesRoot = $workspaces
    Workspaces   = if ($WorkspacesDir) { & $abs $WorkspacesDir } else { [IO.Path]::GetFullPath((Join-Path $workspaces "lane$Lane\workspaces")) }
    Logs         = $logs
    Profile      = Join-Path $root 'browser-profile'
    PidFile      = Join-Path $root 'cortex-rig.pid'
    ProxyPidFile = Join-Path $root 'proxy.pid'
    StdoutLog    = Join-Path $logs 'cortex.stdout.log'
    StderrLog    = Join-Path $logs 'cortex.stderr.log'
    LaneState    = Join-Path $logs 'lane.json'
    LockFile     = Join-Path $lockDir $row.lock
    Cortex       = $cortex
    Model        = $model
  }
}
