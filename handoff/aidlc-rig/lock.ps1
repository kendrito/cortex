<#
 Takes or releases a lane's lock file (RIG.md "Lanes"): in the lock folder (<rig>\locks unless lanes.json "buildDir" or RIG_LOCK_DIR names another): lane 1 = RIG.lock, lane 2 = RIG-2.lock,
 lane 3 = RIG-3.lock, lane 4 = RIG-4.lock (the lane for short checks). Take it with your label BEFORE starting that
 lane's rig; release it after the rig is stopped.
   .\lock.ps1 -Lane 2 -Label "L5 by hand"                 # take; exit 2 and the holder when a live holder has it
   .\lock.ps1 -Lane 4 -Label "pane check" -Wait 30        # take, waiting up to 30 minutes for a live holder (looks every 2 minutes)
   .\lock.ps1 -Lane 2 -Label "L5 by hand" -HolderPid 1234 # the process that holds the lane (written as pid=; lets others see when it is gone)
   .\lock.ps1 -Lane 2 -Release                            # release (only deletes the lock file)
   .\lock.ps1 -Lane 2                                     # show the holder, if any, and whether it is still there
 A lock whose holder is gone is taken over: a lock with pid= whose process no longer runs (or whose number now
 belongs to a program started after the lock was taken), or a lock without one that is older than 15 minutes while
 the lane's own server is not running (always after 6 hours). The same rules as lib\lock.mjs, which
 scenarios\run.mjs uses. Never deletes another lane's lock and never stops anything.
#>
param([int]$Lane = 1, [string]$Label = '', [switch]$Release, [int]$HolderPid = 0, [int]$Wait = 0, [int]$EverySec = 120)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'lane.ps1')
$L = Get-RigLane -Lane $Lane

function Read-RigLock {
  if (-not (Test-Path -LiteralPath $L.LockFile)) { return $null }
  $text = Get-Content -Raw -LiteralPath $L.LockFile -ErrorAction SilentlyContinue
  if ($null -eq $text) { return $null }
  $f = @{}
  foreach ($line in ($text -split "`r?`n")) { $i = $line.IndexOf('='); if ($i -gt 0) { $f[$line.Substring(0, $i).Trim()] = $line.Substring($i + 1).Trim() } }
  $holder = 0; [void][int]::TryParse([string]$f['pid'], [ref]$holder)
  $taken = [datetime]::MinValue
  $hasTaken = [datetime]::TryParse([string]$f['taken'], [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::AdjustToUniversal, [ref]$taken)
  $ageMin = if ($hasTaken) { ((Get-Date).ToUniversalTime() - $taken).TotalMinutes } else { [double]::PositiveInfinity }
  $serverUp = $false
  # a pid counts only while it is still the process it named (lane.ps1): the lane's own server, and a holder that
  # was started before the lock was taken; a number Windows gave to another program since is not a holder
  $sp = Read-RigPidFile -File $L.PidFile
  if ($sp -gt 0) { $serverUp = [bool](Test-RigLanePid -L $L -Id $sp -Kind server) }
  $state = 'gone'
  if ($holder -gt 0) { if (Test-RigHolderPid -Id $holder -Taken $(if ($hasTaken) { $taken } else { [datetime]::MinValue })) { $state = 'live' } }
  elseif ($ageMin -le 360 -and ($serverUp -or $ageMin -lt 15)) { $state = 'live' }
  [pscustomobject]@{ Text = $text; State = $state }
}

if ($Release) {
  if (Test-Path -LiteralPath $L.LockFile) { Remove-Item -LiteralPath $L.LockFile -Force; Write-Output "Released lane $Lane lock ($($L.LockFile))." }
  else { Write-Output "Lane $Lane lock was not held." }
  exit 0
}
if (-not $Label) {
  $held = Read-RigLock
  if ($held) { Write-Output "Lane $Lane is held (holder $($held.State)):"; Write-Output $held.Text.TrimEnd() } else { Write-Output "Lane $Lane is free." }
  exit 0
}
$body = "label=$($Label -replace '[\r\n]+', ' ')`nlane=$Lane`nport=$($L.Port)`ntaken=$((Get-Date).ToUniversalTime().ToString('o'))`n"
if ($HolderPid -gt 0) { $body += "pid=$HolderPid`n" }
New-Item -ItemType Directory -Force -Path (Split-Path -Parent $L.LockFile) | Out-Null
$sw = [Diagnostics.Stopwatch]::StartNew()
$told = $false
$takeovers = 0
while ($true) {
  $took = $false
  try {
    # CreateNew: two callers racing for the same lane cannot both win.
    $fs = [IO.File]::Open($L.LockFile, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write)
    try { $bytes = [Text.Encoding]::UTF8.GetBytes($body); $fs.Write($bytes, 0, $bytes.Length) } finally { $fs.Dispose() }
    $took = $true
  } catch {
    # the file exists (held), or the folder cannot be written: only the first is a held lane
    if (-not (Test-Path -LiteralPath $L.LockFile)) { throw }
  }
  if ($took) { Write-Output "Took lane $Lane lock as '$Label' ($($L.LockFile))."; exit 0 }
  $held = Read-RigLock
  if ($null -eq $held) { continue }
  if ($held.State -eq 'gone') {
    $takeovers++
    if ($takeovers -gt 5) { throw "Lane ${Lane}: the abandoned lock $($L.LockFile) could not be removed." }
    # delete it only when it still reads as it did when it was judged (a lock taken meanwhile is never removed)
    $again = Get-Content -Raw -LiteralPath $L.LockFile -ErrorAction SilentlyContinue
    if ($again -eq $held.Text) { Remove-Item -LiteralPath $L.LockFile -Force -ErrorAction SilentlyContinue }
    Write-Output "Lane ${Lane}: the lock holder is gone; taking the lane over. The old lock read: $(($held.Text.TrimEnd() -split "`r?`n") -join '; ')"
    continue
  }
  if ($sw.Elapsed.TotalMinutes -ge $Wait) {
    Write-Output "Lane $Lane is already held by a live holder:"; Write-Output $held.Text.TrimEnd()
    exit 2
  }
  if (-not $told) { Write-Output "Lane $Lane is held by a live holder; waiting up to $Wait min, looking every $EverySec s."; $told = $true }
  Start-Sleep -Seconds ([math]::Max(1, [math]::Min($EverySec, [int](($Wait - $sw.Elapsed.TotalMinutes) * 60) + 1)))
}
