# Runs independently of Java. Never interpret browser output or downloaded commands.
param([switch]$LibraryOnly)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

function Get-FormulaRecoveryDecision {
    param($Heartbeat, [DateTimeOffset]$Now, $LastRestart, $RestartsToday, $ApiHealthy)
    if (!$Heartbeat -or !$Heartbeat.session) {return 'OUTSIDE'}
    if ($RestartsToday -ge 2 -or ($LastRestart -and ($Now - [DateTimeOffset]$LastRestart).TotalMinutes -lt 30)) {return 'COOLDOWN'}
    $age = ($Now - [DateTimeOffset]::Parse($Heartbeat.at)).TotalSeconds
    if ($age -lt 0 -or $age -gt 25200) {return 'OUTSIDE'}
    if ($age -gt 300 -and !$ApiHealthy) {return 'HUNG_API'}
    if ($age -gt 420) {return 'HUNG_SCHEDULER'}
    $d = $Heartbeat.diagnostics
    if ($Heartbeat.expected.running -and $d.phase -eq 'SCANNING' -and $d.startedAt -and
        ($Now - [DateTimeOffset]::Parse($d.startedAt)).TotalSeconds -gt 300) {return 'HUNG_SCAN'}
    # Do not restart Java for a zero, a partial result, KIS outage, or a cloud/UI error.
    return 'OK'
}
if ($LibraryOnly) {return}

$inbox = Join-Path (Split-Path -Parent $PSScriptRoot) 'inbox'
$statePath = Join-Path $inbox 'state.json'
if (!(Test-Path -LiteralPath (Join-Path $inbox 'enabled'))) {return}
$now = [DateTimeOffset]::Now
$kst = $now.ToOffset([TimeSpan]::FromHours(9))
$log = Join-Path $inbox 'recovery.log'
function Write-FormulaRecord([string]$Event) {
    Add-Content -LiteralPath $log -Value ("{0:o} {1}" -f [DateTimeOffset]::Now, $Event) -Encoding utf8
}
$watch = Get-ScheduledTask -TaskName 'JustBuy-Watchdog' -TaskPath '\'
if ($watch.State -eq 'Ready') {
    Start-ScheduledTask -InputObject $watch
    Write-FormulaRecord 'RESUMED_EXISTING_WATCHDOG'
}
if (!(Test-Path -LiteralPath $statePath) -or $kst.Hour -lt 9 -or $kst.TimeOfDay.TotalMinutes -ge 930) {return}
$state = Get-Content -LiteralPath $statePath -Raw -Encoding UTF8 | ConvertFrom-Json
if (!$state.session) {return}
$history = Join-Path $inbox 'restart-times.txt'
$recent = @()
if (Test-Path -LiteralPath $history) {
    $recent = @(Get-Content -LiteralPath $history | ForEach-Object { [DateTimeOffset]::Parse($_) } | Where-Object { ($now - $_).TotalHours -lt 24 })
}
$healthy = $false
try { $healthy = (Invoke-RestMethod -Uri 'http://127.0.0.1:8080/api/health' -TimeoutSec 6).status -eq 'ok' } catch {}
$decision = Get-FormulaRecoveryDecision $state $now $recent[-1] $recent.Count $healthy
if ($decision -notin @('HUNG_API','HUNG_SCAN','HUNG_SCHEDULER')) {return}

# Bind the decision to the same scheduled deployment, PID, port and original jar.
$task = Get-ScheduledTask -TaskName 'BitMan-JustBuy-Api' -TaskPath '\'
if ($task.State -ne 'Running' -or $task.Actions.Count -ne 1 -or
    $task.Actions[0].Arguments -notmatch '(?i)^/c\s+"?C:\\bitman_justbuy\\scripts\\start-springboot\.bat"?$') {return}
$javaProcess = Get-CimInstance Win32_Process -Filter ('ProcessId = ' + [int]$state.pid)
if (!$javaProcess -or $javaProcess.Name -ne 'java.exe' -or $javaProcess.CommandLine -notmatch '(?i)-jar\s+"?justbuy-api-1\.0\.0\.jar"?\s*$') {return}
if (!(Get-NetTCPConnection -State Listen -LocalPort 8080 -OwningProcess $state.pid -ErrorAction SilentlyContinue)) {return}
if ($javaProcess.CreationDate -gt [DateTimeOffset]::Parse($state.at).LocalDateTime) {return}
$latest = Get-Content -LiteralPath $statePath -Raw -Encoding UTF8 | ConvertFrom-Json
if ($latest.pid -ne $state.pid -or (Get-FormulaRecoveryDecision $latest ([DateTimeOffset]::Now) $recent[-1] $recent.Count $healthy) -ne $decision) {return}
@($recent + $now) | ForEach-Object { $_.ToString('o') } | Set-Content -LiteralPath $history -Encoding ASCII
Write-FormulaRecord ("RECOVER " + $decision)
Stop-ScheduledTask -InputObject $task
Start-Sleep -Seconds 5
if (!(Get-NetTCPConnection -State Listen -LocalPort 8080 -ErrorAction SilentlyContinue)) {
    Start-ScheduledTask -InputObject $task
}
for ($i = 0; $i -lt 12; $i++) {
    Start-Sleep -Seconds 5
    try {
        $health = Invoke-RestMethod -Uri 'http://127.0.0.1:8080/api/health' -TimeoutSec 3
        $after = Get-Content -LiteralPath $statePath -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($health.status -eq 'ok' -and $after.pid -ne $state.pid) {Write-FormulaRecord 'RESTART_VERIFIED'; return}
    } catch {}
}
Write-FormulaRecord 'RESTART_UNCONFIRMED'
exit 2
