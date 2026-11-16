param([string]$Worker, [string]$Root)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
. $Worker
$identity = [Guid]::NewGuid().ToString('N')
$keyRoot = 'Software\Cortex\CommandTests\' + $identity
$environmentKey = $keyRoot + '\Environment'
$ownerKey = $keyRoot + '\Owner'
$legacyKey = $keyRoot + '\LegacyOwner'
$options = @{ EnvironmentKey=$environmentKey; OwnerKey=$ownerKey; LegacyOwnerKey=$legacyKey; MachinePath=''; MutexName=('Local\CortexCommandTest-' + $identity) }
function Require([bool]$Condition, [string]$Message) { if (-not $Condition) { throw $Message } }
function UserPath {
    $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($environmentKey)
    try { return $key.GetValue('Path', $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames) }
    finally { $key.Dispose() }
}
function State([string]$Directory) { return Invoke-CortexCommandPath @options -Request @{ operation='inspect'; directory=$Directory } }
function Apply([string]$Operation, [string]$Directory) {
    $state = State $Directory
    return Invoke-CortexCommandPath @options -Request @{ operation=$Operation; directory=$Directory; expected=$state.fingerprint }
}
try {
    $desktop = Join-Path $Root ('Desktop space ' + [char]0x4e2d + [char]0x6587)
    $other = Join-Path $Root 'Other Desktop'
    $npm = Join-Path $Root 'npm'
    $system = Join-Path $Root 'system'
    New-Item -ItemType Directory -Force $desktop, $other, $npm, $system | Out-Null
    [IO.File]::WriteAllText((Join-Path $desktop 'cortex.cmd'), 'fixture')
    [IO.File]::WriteAllText((Join-Path $other 'cortex.cmd'), 'fixture')
    [IO.File]::WriteAllText((Join-Path $npm 'cortex.cmd'), 'fixture')
    $key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey($environmentKey)
    try { $key.SetValue('Path', $npm, [Microsoft.Win32.RegistryValueKind]::ExpandString) }
    finally { $key.Dispose() }
    $before = State $desktop
    # .NET may expand a CI runner's short temporary-directory name.
    $desktop = $before.directory
    $other = (State $other).directory
    Require ($before.activeCommand -eq (Join-Path $npm 'cortex.cmd')) 'existing npm command was not detected'
    [void](Apply 'install' $desktop)
    Require ((UserPath) -eq ($desktop + ';' + $npm)) 'installation changed unrelated PATH entries'
    $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($environmentKey, $true)
    try { $key.SetValue('Path', (UserPath) + ';extra-user-entry', [Microsoft.Win32.RegistryValueKind]::ExpandString) }
    finally { $key.Dispose() }
    [void](Apply 'remove' $desktop)
    Require ((UserPath) -eq ($npm + ';extra-user-entry')) 'removal lost concurrent user entries'
    $stale = State $desktop
    $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($environmentKey, $true)
    try { $key.SetValue('Path', (UserPath) + ';newer-entry', [Microsoft.Win32.RegistryValueKind]::ExpandString) }
    finally { $key.Dispose() }
    $rejected = $false
    try { [void](Invoke-CortexCommandPath @options -Request @{ operation='install'; directory=$desktop; expected=$stale.fingerprint }) }
    catch { $rejected = $_.Exception.Data['code'] -eq 'ESTALE' }
    Require $rejected 'stale confirmation was accepted'
    [void](Apply 'install' $desktop)
    [void](Apply 'install' $other)
    $newer = UserPath
    [void](Apply 'remove' $desktop)
    Require ((UserPath) -eq $newer) 'old installation removed the newer command'
    Require ((State $other).managed) 'old installation deleted newer ownership'
    [IO.File]::WriteAllText((Join-Path $system 'cortex.exe'), 'fixture')
    $options.MachinePath = $system
    Require ((State $other).activeCommand -eq (Join-Path $system 'cortex.exe')) 'machine PATH precedence was hidden'
    [void](Apply 'remove' $other)
    $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($environmentKey, $true)
    $manualPath = $npm + ';' + $desktop + ';' + $desktop
    try { $key.SetValue('Path', $manualPath, [Microsoft.Win32.RegistryValueKind]::ExpandString) }
    finally { $key.Dispose() }
    [void](Apply 'remove' $desktop)
    Require ((UserPath) -eq $manualPath) 'unowned manual PATH entries were removed'
    [void](Apply 'install' $desktop)
    [void](Apply 'install' $desktop)
    Require ((UserPath) -eq ($desktop + ';' + $manualPath)) 'repair adopted or duplicated manual PATH entries'
    [void](Apply 'remove' $desktop)
    Require ((UserPath) -eq $manualPath) 'removal did not preserve preexisting duplicates'
    [void](Apply 'install' $desktop)
    $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($environmentKey, $true)
    try { $key.SetValue('Path', $manualPath, [Microsoft.Win32.RegistryValueKind]::ExpandString) }
    finally { $key.Dispose() }
    [void](Apply 'remove' $desktop)
    Require ((UserPath) -eq $manualPath) 'removal deleted a retained entry after the owned entry was removed manually'
    [IO.File]::Delete((Join-Path $npm 'cortex.cmd'))
    [IO.File]::WriteAllText((Join-Path $npm 'cortex.ps1'), 'fixture')
    $options.MachinePath = ''
    Require ((State $desktop).activeCommand -eq (Join-Path $npm 'cortex.ps1')) 'PowerShell launcher was not detected'
    $invalidPath = 'C:\invalid|entry;C:\<missing>;' + $npm
    $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($environmentKey, $true)
    try { $key.SetValue('Path', $invalidPath, [Microsoft.Win32.RegistryValueKind]::ExpandString) }
    finally { $key.Dispose() }
    Require ((State $desktop).activeCommand -eq (Join-Path $npm 'cortex.ps1')) 'invalid PATH entries prevented command discovery'
    [void](Apply 'install' $desktop)
    function Add-Type { throw 'Environment notification is unavailable' }
    try { Send-CortexCommandEnvironmentChange } finally { Remove-Item Function:\Add-Type }
    Require ((UserPath) -eq ($desktop + ';' + $invalidPath)) 'a notification failure changed the committed PATH'
    [void](Apply 'remove' $desktop)
    Require ((UserPath) -eq $invalidPath) 'removal changed invalid user PATH entries'
    # Ownership recorded under the earlier shared key: another product's record stays, this launcher's record moves once.
    function LegacyValue([string]$Name) {
        $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($legacyKey)
        if (-not $key) { return $null }
        try { return $key.GetValue($Name, $null) } finally { $key.Dispose() }
    }
    function SetLegacy([string]$Directory) {
        $key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey($legacyKey)
        try {
            $key.SetValue('Directory', $Directory, [Microsoft.Win32.RegistryValueKind]::String)
            $key.SetValue('PathWasAbsent', 1, [Microsoft.Win32.RegistryValueKind]::DWord)
            $key.SetValue('RetainedEntries', 2, [Microsoft.Win32.RegistryValueKind]::DWord)
        } finally { $key.Dispose() }
    }
    SetLegacy $system
    $foreign = State $desktop
    Require ($null -eq $foreign.ownedDirectory) 'another product ownership record was adopted'
    Require ((LegacyValue 'Directory') -eq $system) 'another product ownership record was changed'
    [void](Apply 'install' $desktop)
    Require ((LegacyValue 'Directory') -eq $system) 'installation changed another product ownership record'
    Require ((UserPath) -eq ($desktop + ';' + $invalidPath)) 'installation removed another product PATH entry'
    SetLegacy $other
    Require ((State $desktop).ownedDirectory -eq $desktop) 'an existing ownership record was replaced by the earlier one'
    Require ((LegacyValue 'Directory') -eq $other) 'the earlier record was removed although ownership was already recorded'
    [void](Apply 'remove' $desktop)
    $carried = State $other
    Require ($carried.ownedDirectory -eq $other -and $carried.managed) 'the earlier ownership record was not carried over'
    Require ($null -eq (LegacyValue 'Directory')) 'the earlier ownership record was not deleted after carry-over'
    $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($ownerKey)
    try { Require ($key.GetValue('PathWasAbsent') -eq 1 -and $key.GetValue('RetainedEntries') -eq 2) 'carry-over lost the recorded PATH state' }
    finally { $key.Dispose() }
    'WINDOWS_COMMAND_PATH_OK'
} finally {
    [Microsoft.Win32.Registry]::CurrentUser.DeleteSubKeyTree($keyRoot, $false)
}
