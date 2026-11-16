<#
 Stops exactly one lane's Cortex process tree (PID from that lane's cortex-rig.pid) and its fault proxy, if any.
   .\stop.ps1 [-Lane 1]
 Safe to run when nothing is running. Never touches another lane or any process the rig did not start: the number in
 a pid file is used only while it still belongs to this lane's server (command line: apps\cli\lib\bin.js with the
 lane's --port) or fault proxy (faultproxy.mjs with --lane <n>). A pid file left by a crash or a reboot, whose
 number Windows has since given to another program, is only deleted ("stale pid file, removed").
#>
param([int]$Lane = 1)
$ErrorActionPreference = 'Continue'
. (Join-Path $PSScriptRoot 'lane.ps1')
$L = Get-RigLane -Lane $Lane
$found = $false
foreach ($pair in @(@($L.PidFile, 'server'), @($L.ProxyPidFile, 'proxy'))) {
  $file = $pair[0]; $kind = $pair[1]
  $what = if ($kind -eq 'proxy') { 'fault proxy' } else { 'server' }
  if (-not (Test-Path -LiteralPath $file)) { continue }
  $found = $true
  $id = Read-RigPidFile -File $file
  if ($id -gt 0 -and (Test-RigLanePid -L $L -Id $id -Kind $kind)) {
    & taskkill.exe /PID $id /T /F | Out-Null
    Start-Sleep -Milliseconds 800
    Write-Output "Lane ${Lane}: stopped $what process tree of PID $id."
  } elseif ($id -gt 0 -and (Get-RigProcess -Id $id)) {
    Write-Output "Lane ${Lane}: stale pid file, removed ($what PID $id is now another program; nothing was stopped)."
  } else { Write-Output "Lane ${Lane}: $what PID $id was not running." }
  Remove-Item -LiteralPath $file -Force -ErrorAction SilentlyContinue
}
if (-not $found) { Write-Output "Lane ${Lane}: no pid file; nothing to stop." }
