# Run on the MiniPC as an administrator, from a verified release directory.
$ErrorActionPreference = 'Stop'
$root = 'C:\Program Files\BitManFormula'
$node = 'C:\Program Files\nodejs\node.exe'
if (!(Test-Path -LiteralPath $node) -or !(Test-Path -LiteralPath 'C:\bitman_justbuy\SERVICE-OWNER.txt')) {throw 'Wrong target or Node missing'}
if (!(Get-ScheduledTask -TaskName 'BitMan-JustBuy-Api' -TaskPath '\')) {throw 'Missing BitMan service'}
if (!(Get-ScheduledTask -TaskName 'JustBuy-Watchdog' -TaskPath '\')) {throw 'Missing JustBuy watchdog'}
if ((Get-Item -LiteralPath $root).Attributes -band [IO.FileAttributes]::ReparsePoint) {throw 'Unsafe installation directory'}
if ((Split-Path -Parent $PSScriptRoot) -ne $root) {throw 'Unexpected release directory'}

function Set-FormulaDirectoryAcl([string]$Directory,[string]$BrowserRights) {
    if (!(Test-Path -LiteralPath $Directory)) {New-Item -ItemType Directory -Path $Directory | Out-Null}
    if ((Get-Item -LiteralPath $Directory).Attributes -band [IO.FileAttributes]::ReparsePoint) {throw 'Reparse point rejected'}
    $acl = [Security.AccessControl.DirectorySecurity]::new()
    $acl.SetAccessRuleProtection($true,$false)
    foreach ($sid in @('S-1-5-18','S-1-5-32-544','S-1-5-19')) {
        $rights = if ($sid -eq 'S-1-5-19') {$BrowserRights} else {'FullControl'}
        $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new(
            [Security.Principal.SecurityIdentifier]::new($sid), $rights, 'ContainerInherit, ObjectInherit','None','Allow'))
    }
    Set-Acl -LiteralPath $Directory -AclObject $acl
}
Set-FormulaDirectoryAcl $root 'ReadAndExecute'
Set-FormulaDirectoryAcl "$root\inbox" 'ReadAndExecute'
Set-FormulaDirectoryAcl "$root\reports" 'Modify'
# Pin the dependency by the shipped npm lockfile and disable install scripts.
Push-Location $PSScriptRoot
try {
    & 'C:\Program Files\nodejs\npm.cmd' ci --ignore-scripts --no-fund --no-audit
    if ($LASTEXITCODE -ne 0) {throw 'Browser dependency install failed'}
    & $node --test verify.test.cjs watch.test.cjs
    if ($LASTEXITCODE -ne 0) {throw 'Card checks failed'}
    & "$PSScriptRoot\guard.test.ps1"
} finally {Pop-Location}

function Register-FormulaTask([string]$Name, $Action, [string]$Sid, [int]$EveryMinutes, [int]$Timeout) {
    $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Seconds $Timeout)
    $triggers = @(
        (New-ScheduledTaskTrigger -AtStartup),
        (New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes $EveryMinutes))
    )
    $level = if ($Sid -eq 'S-1-5-18') {'Highest'} else {'Limited'}
    $principal = New-ScheduledTaskPrincipal -UserId $Sid -LogonType ServiceAccount -RunLevel $level
    Register-ScheduledTask -TaskName $Name -TaskPath '\' -Action $Action -Principal $principal -Trigger $triggers -Settings $settings -Force | Out-Null
}
$browser = New-ScheduledTaskAction -Execute $node -Argument ('"' + "$PSScriptRoot\watch.cjs" + '"') -WorkingDirectory $PSScriptRoot
$guard = New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -Argument ('-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "' + "$PSScriptRoot\guard.ps1" + '"') -WorkingDirectory $PSScriptRoot
Register-FormulaTask 'BitMan-Formula-Card' $browser 'S-1-5-19' 1 110
Register-FormulaTask 'BitMan-Formula-Guard' $guard 'S-1-5-18' 2 110
Set-Content -LiteralPath "$root\inbox\enabled" -Value 'v1' -Encoding ascii
Set-Content -LiteralPath "$root\inbox\check-now" -Value 'install' -Encoding ascii
Start-ScheduledTask -TaskName 'BitMan-Formula-Guard'
Write-Output 'Installed BitMan formula checks'
