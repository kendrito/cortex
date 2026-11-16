<#
 Starts Cortex from the shared checkout for ONE rig lane (RIG.md "Lanes"), against that lane's throwaway home.
   .\start.ps1 [-Lane 1] [-Port <p>] [-HomeDir <dir>] [-Fresh] [-WipeWorkspaces] [-TimeoutSec 180]
              [-KitPath <dir>] [-DevScenarios] [-AidlcJson '{"autoStart":"suggest"}'] [-AidlcOff]
              [-FaultProxy] [-HidePython] [-ExtraPatch <file.yml>] [-SecondModelWindow 180000] [-SecondModelMaxTokens 8192]
              [-NoModel] [-RenderOnly] [-ProfileName web]
 Lane 1 = port 3090, folders at the rig root (home, logs, cortex-rig.pid); lanes 2, 3 and 4 = 3091, 3092 and 3093,
 folders under lanes\<n>; lane 4 is the lane for short targeted checks. Every lane's workspaces
 folder is outside the rig tree (RIG_WORKSPACES, else <temp>\cortex-rig, then lane<n>\workspaces), so the model of
 a live run cannot walk up into the rig. Take the lane's lock first (.\lock.ps1 -Lane <n> -Label <who>).
 The model route (provider id, base URL, key variable, model ids) comes from lanes.json "model"; the key is read
 from the environment variable that block names (OPENROUTER_API_KEY as shipped), never from a file.
 -NoModel is for the scenarios that make no model request (L8, L10, L11): the start does not ask for the key, and
  when the variable is empty the server gets a placeholder value, so a request that is made anyway fails honestly.
 -Fresh wipes the lane's home first; -WipeWorkspaces empties its workspaces folder (recreates workspaces\probe).
  The home (-HomeDir, else the lane's own) must be a throwaway folder: the caller's CORTEX_HOME and
  <user profile>\.cortex are refused, and a folder that already holds files is used, and wiped by -Fresh, only when
  the rig made it (inside the rig folder or the workspaces root, or holding rig-home.txt, written into every home
  this script creates): "Refusing to wipe <dir>: it was not made by the rig".
 The profile patch is rendered from config\cordis.patch.yml on EVERY start from these parameters, so a restart
 without -KitPath goes back to the bundled kit (settings saved from the UI live elsewhere and are kept).
 -KitPath sets the aidlc kitPath setting (empty = the kit the integration finds itself: bundled, then legacy).
 -DevScenarios turns on the hidden devScenarios setting (MASTER-PLAN C.4: the scripted source with ?aidlcScenario=).
 -AidlcJson adds aidlc settings (e.g. {"maxRounds":6} for L15, {"autoStart":"suggest"} for L7).
 -AidlcOff sets the aidlc row's enabled to false.
 -FaultProxy routes model calls through faultproxy.mjs on the lane's proxy port (forced provider errors, L2/L12; the borderline request capture, L7).
 -HidePython starts the server with a PATH that holds no Python folder and PY_PYTHON3=99 (L4 part 2).
 -ExtraPatch appends the rows of a yml file to the rendered profile (e.g. L18 disables the aidlc row). A row for a
  plugin the template already configures (llm-pi-ai, agent-default-model, ...) REPLACES that row's whole config, so
  never use it to change the model list (the providers block would be lost): use the two parameters below.
 -SecondModelWindow / -SecondModelMaxTokens set contextWindow / maxTokens of the second route
  (lanes.json model.secondId, deepseek/deepseek-v4.1-flash as shipped: L12's model switch). Defaults 180000 / 8192: the switch compacts and succeeds
  (threshold = window - maxTokens - 65536 headroom, above the fixed ~61k first request). Both must be positive.
 -RenderOnly writes the profile patch (into profiles\<ProfileName>, default web) and starts nothing (L19 renders the
  desktop profile of the packed app this way: -RenderOnly -ProfileName desktop). -ProfileName is refused without
  -RenderOnly: the lane server always runs profile web.
 Never uses port 3080 (reserved for a Cortex a person runs on this machine beside the rig), a real Cortex home, or
 another lane's folders.
#>
param(
  [int]$Lane = 1, [int]$Port = 0, [string]$HomeDir = '', [switch]$Fresh, [switch]$WipeWorkspaces, [int]$TimeoutSec = 180,
  [string]$KitPath = '', [switch]$DevScenarios, [string]$AidlcJson = '', [switch]$AidlcOff,
  [switch]$FaultProxy, [switch]$HidePython, [string]$ExtraPatch = '',
  [int]$SecondModelWindow = 180000, [int]$SecondModelMaxTokens = 8192,
  [switch]$RenderOnly, [string]$ProfileName = 'web', [switch]$NoModel
)
$ErrorActionPreference = 'Stop'
# the lane server always starts with "--profile web": another profile name would be rendered and then never loaded
if ($ProfileName -ne 'web' -and -not $RenderOnly) { throw '-ProfileName is for -RenderOnly (the lane server always runs profile web).' }
$rig = $PSScriptRoot
. (Join-Path $rig 'lane.ps1')
$L = Get-RigLane -Lane $Lane -Port $Port -HomeDir $HomeDir
# The home is a throwaway folder of the rig, never a Cortex home a person uses: not the caller's CORTEX_HOME, not
# <user profile>\.cortex, and a folder that already holds files only when the rig made it (inside the rig folder or
# the workspaces root, or marked with rig-home.txt, which this script writes into every home it creates).
$homeFull = [IO.Path]::GetFullPath($L.Home).TrimEnd('\')
$realHomes = @((Join-Path $env:USERPROFILE '.cortex'))
if ($env:CORTEX_HOME) { $realHomes += $env:CORTEX_HOME }
foreach ($real in $realHomes) {
  if ($homeFull -ieq [IO.Path]::GetFullPath($real).TrimEnd('\')) { throw "Refusing $($L.Home): that is a real home, not a throwaway one." }
}
$homeHasFiles = (Test-Path -LiteralPath $L.Home) -and [bool](Get-ChildItem -LiteralPath $L.Home -Force | Select-Object -First 1)
if ($homeHasFiles -and -not (Test-RigOwnHome -HomeDir $L.Home -Rig $rig -WorkspacesRoot $L.WorkspacesRoot)) {
  $why = "it was not made by the rig (it is outside the rig folder and the workspaces root and holds no $RigHomeMarker). Name an empty or new folder."
  if ($Fresh) { throw "Refusing to wipe $($L.Home): $why" }
  throw "Refusing to write a profile into $($L.Home): $why"
}
$M = $L.Model
if ($M.apiKeyEnv -notmatch '^[A-Za-z_][A-Za-z0-9_]*$') { throw "lanes.json model.apiKeyEnv is not an environment variable name: $($M.apiKeyEnv)" }
$modelUri = [Uri]$M.baseURL
if (-not $modelUri.IsAbsoluteUri -or $modelUri.Scheme -notmatch '^https?$') { throw "lanes.json model.baseURL must be an http or https URL: $($M.baseURL)" }
$modelBase = $M.baseURL.TrimEnd('/')
$keyMissing = [string]::IsNullOrWhiteSpace([Environment]::GetEnvironmentVariable($M.apiKeyEnv))
if ($keyMissing -and -not $NoModel) { throw "$($M.apiKeyEnv) is not set in this environment (the model key; lanes.json model.apiKeyEnv names the variable)." }
if (-not (Test-Path -LiteralPath $L.LockFile)) { Write-Warning "Lane $Lane lock $($L.LockFile) is not held. Take it first: .\lock.ps1 -Lane $Lane -Label <who>" }
if (-not $RenderOnly) {
  if (Test-Path -LiteralPath $L.PidFile) {
    # only this lane's own server counts (lane.ps1 Test-RigLanePid): a pid file left by a crash or a reboot, whose
    # number another program has now, is deleted and the start goes on
    $old = Read-RigPidFile -File $L.PidFile
    if ($old -gt 0 -and (Test-RigLanePid -L $L -Id $old -Kind server)) { throw "Lane $Lane already running (PID $old). Run .\stop.ps1 -Lane $Lane first." }
    Remove-Item -LiteralPath $L.PidFile -Force
  }
  if (Get-NetTCPConnection -State Listen -LocalPort $L.Port -ErrorAction SilentlyContinue) { throw "Port $($L.Port) is already in use." }
}
if ($SecondModelWindow -le 0 -or $SecondModelMaxTokens -le 0) { throw '-SecondModelWindow and -SecondModelMaxTokens must be positive.' }
if ($SecondModelMaxTokens -ge $SecondModelWindow) { throw '-SecondModelMaxTokens must be smaller than -SecondModelWindow.' }
# free space on the drives the run writes to: the rig folder (homes, logs, pictures) and the workspaces folder
$drives = @{}
foreach ($dir in $rig, $L.Workspaces) {
  try { $root = [IO.Path]::GetPathRoot([IO.Path]::GetFullPath($dir)) } catch { $root = '' }
  if ($root -and -not $drives.ContainsKey($root.ToUpperInvariant())) { $drives[$root.ToUpperInvariant()] = $dir }
}
foreach ($root in $drives.Keys) {
  try { $free = [math]::Round((New-Object IO.DriveInfo $root).AvailableFreeSpace / 1GB, 1) } catch { Write-Warning "Free space of $root could not be read ($($_.Exception.Message)); not checked."; continue }
  if ($free -lt 4) { throw "diskLow: only $free GB free on $root (holds $($drives[$root])); the rig needs 4 GB." }
}

if ($Fresh -and (Test-Path -LiteralPath $L.Home)) { Remove-Item -LiteralPath $L.Home -Recurse -Force }
if ($WipeWorkspaces -and (Test-Path -LiteralPath $L.Workspaces)) { Get-ChildItem -LiteralPath $L.Workspaces | Remove-Item -Recurse -Force }
New-Item -ItemType Directory -Force -Path $L.Logs, (Join-Path $L.Workspaces 'probe') | Out-Null
$profileDir = Join-Path $L.Home "profiles\$ProfileName"
New-Item -ItemType Directory -Force -Path (Join-Path $profileDir 'plugins') | Out-Null
# mark the home as the rig's own (it was empty, new or already the rig's: checked above), so a later -Fresh may wipe it
$marker = Join-Path $L.Home $RigHomeMarker
if (-not (Test-Path -LiteralPath $marker)) {
  [IO.File]::WriteAllText($marker, "This folder is a throwaway Cortex home made by the AIDLC rig (start.ps1, lane $Lane). start.ps1 -Fresh deletes it.`n", (New-Object Text.UTF8Encoding($false)))
}

# ---- render the profile patch
function Yaml-Scalar($v) {
  if ($v -is [bool]) { if ($v) { 'true' } else { 'false' } }
  elseif ($v -is [int] -or $v -is [long] -or $v -is [double] -or $v -is [decimal]) { "$v" }
  else { "'" + ([string]$v).Replace("'", "''") + "'" }
}
$aidlc = [ordered]@{ enabled = (-not $AidlcOff) }
if ($KitPath) { $aidlc.kitPath = ([IO.Path]::GetFullPath($KitPath)).Replace('\', '/') }
if ($DevScenarios) { $aidlc.devScenarios = $true }
if ($AidlcJson) { ($AidlcJson | ConvertFrom-Json).PSObject.Properties | ForEach-Object { $aidlc[$_.Name] = $_.Value } }
$aidlcLines = ($aidlc.GetEnumerator() | ForEach-Object { "    $($_.Key): $(Yaml-Scalar $_.Value)" }) -join "`n"
$baseUrl = if ($FaultProxy) { "http://127.0.0.1:$($L.Proxy)$($modelUri.AbsolutePath.TrimEnd('/'))" } else { $modelBase }
$extra = if ($ExtraPatch) { "`n" + (Get-Content -Raw -LiteralPath $ExtraPatch) } else { '' }
$yml = (Get-Content -Raw -LiteralPath (Join-Path $rig 'config\cordis.patch.yml')).
  Replace('__BASEURL__', $baseUrl).
  Replace('__PROVIDER_NAME__', $M.displayName.Replace("'", "''")).
  Replace('__PROVIDER__', $M.providerId).
  Replace('__APIKEYENV__', $M.apiKeyEnv).
  Replace('__SECOND_MODEL__', $M.secondId).
  Replace('__MODEL__', $M.id).
  Replace('__SECOND_WINDOW__', "$SecondModelWindow").
  Replace('__SECOND_MAXTOKENS__', "$SecondModelMaxTokens").
  Replace('__DOCUMENTS__', $L.Workspaces.Replace('\', '/').Replace("'", "''")).
  Replace('__AIDLC_CONFIG__', $aidlcLines).
  Replace('__EXTRA__', $extra)
[IO.File]::WriteAllText((Join-Path $profileDir 'cordis.patch.yml'), $yml, (New-Object Text.UTF8Encoding($false)))
Copy-Item (Join-Path $rig 'config\plugins\*') (Join-Path $profileDir 'plugins') -Force
if ($RenderOnly) { Write-Output "Rendered $(Join-Path $profileDir 'cordis.patch.yml') for lane $Lane (nothing started)."; exit 0 }

# ---- optional fault proxy (forwards to the model route of lanes.json; arms failures on request; see faultproxy.mjs)
$node = (Get-Command node -ErrorAction Stop).Source
if ($FaultProxy) {
  if (Get-NetTCPConnection -State Listen -LocalPort $L.Proxy -ErrorAction SilentlyContinue) { throw "Proxy port $($L.Proxy) is already in use." }
  $px = Start-Process -FilePath $node -ArgumentList @(('"' + (Join-Path $rig 'faultproxy.mjs') + '"'), '--lane', "$Lane") -WorkingDirectory $rig -WindowStyle Hidden -PassThru `
    -RedirectStandardOutput (Join-Path $L.Logs 'proxy.stdout.log') -RedirectStandardError (Join-Path $L.Logs 'proxy.stderr.log')
  $px.Id | Set-Content -LiteralPath $L.ProxyPidFile
}

# ---- server
foreach ($f in $L.StdoutLog, $L.StderrLog) { if (Test-Path -LiteralPath $f) { Remove-Item -LiteralPath $f -Force } }
$saved = @{ CORTEX_HOME = $env:CORTEX_HOME; PATH = $env:PATH; PY_PYTHON3 = $env:PY_PYTHON3; RIG_MODEL_ID = $env:RIG_MODEL_ID; RIG_MODEL_ENDPOINT = $env:RIG_MODEL_ENDPOINT }
try {
  $env:CORTEX_HOME = $L.Home
  # the replay-compat profile plugin fixes requests of this model to this endpoint only (config\plugins)
  $env:RIG_MODEL_ID = $M.id
  $env:RIG_MODEL_ENDPOINT = "$modelBase/chat/completions"
  # -NoModel without a key: a placeholder for the server process only (no model request is expected; one that is
  # made anyway is refused by the provider and shows as an honest error)
  if ($keyMissing) { [Environment]::SetEnvironmentVariable($M.apiKeyEnv, 'rig-no-model-placeholder', 'Process') }
  if ($HidePython) {
    $env:PATH = (($env:PATH -split ';') | Where-Object { $_ -and -not (Test-Path (Join-Path $_ 'python.exe')) -and -not (Test-Path (Join-Path $_ 'python3.exe')) -and $_ -notmatch '\\Python\d*\\?' -and $_ -notmatch 'WindowsApps' }) -join ';'
    $env:PY_PYTHON3 = '99'   # the py launcher (C:\Windows\py.exe) then finds no Python 3 for "py -3"
  }
  $p = Start-Process -FilePath $node -ArgumentList @(
    ('"' + (Join-Path $L.Cortex 'apps\cli\lib\bin.js') + '"'),
    '--profile', 'web', '--host', '127.0.0.1', '--port', "$($L.Port)", '--no-open'
  ) -WorkingDirectory $L.Cortex -WindowStyle Hidden -PassThru -RedirectStandardOutput $L.StdoutLog -RedirectStandardError $L.StderrLog
} finally {
  $env:CORTEX_HOME = $saved.CORTEX_HOME; $env:PATH = $saved.PATH; $env:PY_PYTHON3 = $saved.PY_PYTHON3
  $env:RIG_MODEL_ID = $saved.RIG_MODEL_ID; $env:RIG_MODEL_ENDPOINT = $saved.RIG_MODEL_ENDPOINT
  if ($keyMissing) { [Environment]::SetEnvironmentVariable($M.apiKeyEnv, $null, 'Process') }
}
$p.Id | Set-Content -LiteralPath $L.PidFile
$state = [ordered]@{ lane = $Lane; port = $L.Port; home = $L.Home; workspaces = $L.Workspaces; proxy = $(if ($FaultProxy) { $L.Proxy } else { $null }); noModel = [bool]$NoModel; model = $M.id; pid = $p.Id; started = (Get-Date).ToUniversalTime().ToString('o'); aidlc = $aidlc; hidePython = [bool]$HidePython }
[IO.File]::WriteAllText($L.LaneState, ($state | ConvertTo-Json -Depth 4), (New-Object Text.UTF8Encoding($false)))
$sw = [Diagnostics.Stopwatch]::StartNew()
while ($sw.Elapsed.TotalSeconds -lt $TimeoutSec) {
  if ($p.HasExited) { throw "Cortex exited early (code $($p.ExitCode)). See $($L.StderrLog) and $($L.StdoutLog)" }
  if (Get-NetTCPConnection -State Listen -LocalPort $L.Port -ErrorAction SilentlyContinue) { break }
  Start-Sleep -Milliseconds 500
}
if (-not (Get-NetTCPConnection -State Listen -LocalPort $L.Port -ErrorAction SilentlyContinue)) { throw "Port $($L.Port) not listening after $TimeoutSec s. See $($L.StderrLog)" }
# The server writes its login URL line a moment after the port listens: wait for it (at most 20 s, never a failure
# here: lib\browser.mjs waitServerUrl waits again and names the error), so "up" also means the line can be read.
$urlWait = [Diagnostics.Stopwatch]::StartNew()
while ($urlWait.Elapsed.TotalSeconds -lt 20 -and -not $p.HasExited) {
  $hasUrl = $false
  try { $hasUrl = [bool](Select-String -LiteralPath $L.StdoutLog -Pattern 'https?://\S+' -Quiet -ErrorAction Stop) } catch { $hasUrl = $false }
  if ($hasUrl) { break }
  Start-Sleep -Milliseconds 250
}
Write-Output ("Cortex rig lane {0} up: PID {1}, port {2}, ready in {3:N1}s{4}. Token URL is in {5} (do not paste it anywhere)." -f $Lane, $p.Id, $L.Port, $sw.Elapsed.TotalSeconds, $(if ($FaultProxy) { ", fault proxy on $($L.Proxy)" } else { '' }), $L.StdoutLog)
