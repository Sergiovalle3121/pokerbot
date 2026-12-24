[CmdletBinding()]
param()

$ErrorActionPreference = "Stop"
$dataRoot = if ($env:POKERLAB_DATA_ROOT) { $env:POKERLAB_DATA_ROOT } else { "D:\PokerBotData" }
$dataRoot = [System.IO.Path]::GetFullPath($dataRoot)
$pidPath = Join-Path (Join-Path $dataRoot "run") "pokerlab-local.json"

if (-not (Test-Path -LiteralPath $pidPath)) {
    Write-Host "PokerLab no tiene una sesión registrada."
    exit 0
}

$session = Get-Content -Raw -LiteralPath $pidPath | ConvertFrom-Json
$targets = @(
    @{ Id = [int]$session.webPid; Path = [string]$session.webPath; Started = [datetime]$session.webStartUtc },
    @{ Id = [int]$session.enginePid; Path = [string]$session.enginePath; Started = [datetime]$session.engineStartUtc }
)
foreach ($target in $targets) {
    $process = Get-Process -Id $target.Id -ErrorAction SilentlyContinue
    if (-not $process) { continue }
    # Path is empty when this window has fewer rights than the process.
    if (-not $process.Path -and $process.ProcessName -eq [System.IO.Path]::GetFileNameWithoutExtension($target.Path)) {
        throw "No se puede comprobar el PID $($target.Id). Ejecuta este script con los mismos permisos con los que iniciaste PokerLab. Si PokerLab ya no está abierto, borra $pidPath."
    }
    # Windows hands out the numbers of closed processes again.
    $ours = $process.Path -and $process.StartTime -and
        [System.IO.Path]::GetFullPath($process.Path) -eq [System.IO.Path]::GetFullPath($target.Path) -and
        [math]::Abs(($process.StartTime.ToUniversalTime() - $target.Started.ToUniversalTime()).TotalSeconds) -lt 2
    if (-not $ours) {
        Write-Warning "El PID $($target.Id) ahora es de otro programa; no se toca."
        continue
    }
    # Compatible with Windows PowerShell 5.1/.NET Framework. Both tracked
    # services are direct processes and their identity was verified above.
    Stop-Process -Id $process.Id -Force -ErrorAction Stop
    $process.WaitForExit(5000) | Out-Null
}
Remove-Item -LiteralPath $pidPath -Force
Write-Host "PokerLab se detuvo." -ForegroundColor Green
