$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\guard.ps1" -LibraryOnly
$stamp = [DateTimeOffset]::Parse('2026-12-21T10:00:00+09:00')
$record = [pscustomobject]@{
    session = $true
    at = $stamp.ToString('o')
    diagnostics = @{phase='PUBLISHED'; startedAt=$stamp.AddSeconds(-100).ToString('o')}
    expected = @{running=$false; status='PARTIAL'}
}
function Assert-Decision([string]$ExpectedValue, [bool]$Healthy=$true, $Last=$null, [int]$Total=0) {
    $actual = Get-FormulaRecoveryDecision $record $stamp $Last $Total $Healthy
    if ($actual -ne $ExpectedValue) {throw "Expected $ExpectedValue, got $actual"}
}
Assert-Decision OK
$record.expected.status = 'WAITING'
$record.diagnostics.phase = 'NO_DATA'
Assert-Decision OK $false
$record.expected.running = $true
$record.diagnostics.phase = 'SCANNING'
Assert-Decision OK
$record.diagnostics.startedAt = $stamp.AddSeconds(-310).ToString('o')
Assert-Decision HUNG_SCAN
Assert-Decision COOLDOWN $true ($stamp.AddMinutes(-20)) 1
Assert-Decision COOLDOWN $true ($stamp.AddHours(-1)) 2
$record.expected.running = $false
$record.at = $stamp.AddSeconds(-350).ToString('o')
Assert-Decision HUNG_API $false
Assert-Decision OK
$record.at = $stamp.AddSeconds(-450).ToString('o')
Assert-Decision HUNG_SCHEDULER
$record.session = $false
Assert-Decision OUTSIDE
Write-Output 'All 10 recovery decisions passed'
