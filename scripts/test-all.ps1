[CmdletBinding()]
param(
    [switch]$Acceptance,
    [switch]$Performance,
    [string]$TrainingPython = "D:\PokerBotData\venvs\training312\Scripts\python.exe",
    [string]$CloudPython = "D:\PokerBotData\venvs\cloud312\Scripts\python.exe",
    [ValidateRange(0, 256)]
    [int]$BenchmarkProcesses = 4,
    [ValidateRange(1, 4096)]
    [int]$BenchmarkBatchSize = 16,
    [ValidateRange(1, 99)]
    [int]$BenchmarkPairs = 7,
    [ValidateRange(1, 1000000)]
    [int]$BenchmarkTournaments = 256,
    [ValidateRange(0, 1000000)]
    [int]$BenchmarkWarmupTournaments = 16,
    [ValidateRange(0, 3600)]
    [double]$BenchmarkMinimumArmSeconds = 10,
    [string]$BenchmarkOutput = ""
)

$ErrorActionPreference = "Stop"
$tempRoot = "D:\dev\.cache\tmp"
if (-not (Test-Path -LiteralPath $tempRoot -PathType Container)) {
    throw "No existe el directorio temporal obligatorio en D: $tempRoot"
}
$env:TMP = $tempRoot
$env:TEMP = $tempRoot
$env:POKERLAB_DATA_ROOT = "D:\PokerBotData"
$env:npm_config_cache = "D:\dev\.cache\npm"
$env:PIP_CACHE_DIR = "D:\dev\.cache\pip"

$projectRoot = Split-Path -Parent $PSScriptRoot
$projectRoot = (Resolve-Path -LiteralPath $projectRoot).Path
if ([System.IO.Path]::GetPathRoot($projectRoot) -ne "D:\") {
    throw "El proyecto debe ejecutarse desde D:, no desde $projectRoot"
}
$env:CARGO_TARGET_DIR = Join-Path $projectRoot "target"

$cargoCommand = Get-Command cargo.exe -ErrorAction SilentlyContinue
$cargoExe = if ($cargoCommand) { $cargoCommand.Source } else { Join-Path $env:USERPROFILE ".cargo\bin\cargo.exe" }
if (-not (Test-Path -LiteralPath $cargoExe)) { throw "No se encontró cargo.exe." }
if (-not $cargoCommand) { $env:Path = (Split-Path -Parent $cargoExe) + ";" + $env:Path }

if (-not (Test-Path -LiteralPath $TrainingPython -PathType Leaf)) {
    throw "No existe el entorno de training en D: $TrainingPython"
}
if (-not (Test-Path -LiteralPath $CloudPython -PathType Leaf)) {
    throw "No existe el entorno cloud en D: $CloudPython"
}
foreach ($pythonPath in @($TrainingPython, $CloudPython)) {
    $resolvedPython = (Resolve-Path -LiteralPath $pythonPath).Path
    if ([System.IO.Path]::GetPathRoot($resolvedPython) -ne "D:\") {
        throw "Los entornos Python de esta tarea deben residir en D:, no en $resolvedPython"
    }
}

function Assert-LastExitCode([string]$Message) {
    if ($LASTEXITCODE -ne 0) { throw $Message }
}

function Assert-DiskSpace([string]$Stage) {
    $cDrive = Get-PSDrive -Name C -ErrorAction Stop
    $dDrive = Get-PSDrive -Name D -ErrorAction Stop
    $cFreeGb = [math]::Round($cDrive.Free / 1GB, 2)
    $dFreeGb = [math]::Round($dDrive.Free / 1GB, 2)
    Write-Host "Espacio [$Stage]: C=$cFreeGb GB libres; D=$dFreeGb GB libres; TMP=$env:TMP"
    if ($cDrive.Free -lt 20GB) {
        throw "C: cayó por debajo del límite de seguridad de 20 GB ($cFreeGb GB libres)."
    }
    if ($env:TMP -ne $tempRoot -or $env:TEMP -ne $tempRoot) {
        throw "TMP/TEMP dejaron de apuntar al directorio obligatorio en D:."
    }
}

function Invoke-TrainingTests {
    & $TrainingPython -m unittest discover -s training\tests -v
    Assert-LastExitCode "Fallaron las pruebas de training."
}

Assert-DiskSpace "inicio"
Push-Location $projectRoot
try {
    & npm.cmd test
    Assert-LastExitCode "Fallaron las pruebas web."
    & npm.cmd run lint
    Assert-LastExitCode "Falló ESLint."
    & npx.cmd tsc --noEmit --incremental false
    Assert-LastExitCode "Falló TypeScript."
    Assert-DiskSpace "web"

    & $cargoExe fmt --all -- --check
    Assert-LastExitCode "Falló cargo fmt."
    & $cargoExe test --release --workspace --all-targets
    Assert-LastExitCode "Fallaron las pruebas Rust."
    & $cargoExe clippy --release --workspace --all-targets -- -D warnings
    Assert-LastExitCode "Falló cargo clippy."
    Assert-DiskSpace "rust-release"

    & $CloudPython -m unittest discover -s cloud\tests -v
    Assert-LastExitCode "Fallaron las pruebas del controlador cloud."
    # Sin el simulador y su tabla de fuerza se saltarían las pruebas del autojuego.
    & $cargoExe build --release -p poker-sim
    Assert-LastExitCode "Falló la compilación del simulador. Si hay un entrenamiento en marcha, espera a que termine."
    if (-not $env:POKERLAB_STRENGTH_TABLE) {
        $env:POKERLAB_STRENGTH_TABLE = "D:\PokerBotData\strength_v1.bin"
    }
    Invoke-TrainingTests
    Assert-DiskSpace "python"

    if ($Performance) {
        & $cargoExe build --release -p poker-engine --bin poker_training_driver
        Assert-LastExitCode "Falló la compilación release del driver para benchmark."

        if (-not $BenchmarkOutput) {
            $benchmarkDirectory = "D:\PokerBotData\benchmarks"
            New-Item -ItemType Directory -Force -Path $benchmarkDirectory | Out-Null
            $stamp = Get-Date -Format "yyyyMMdd-HHmmss"
            $BenchmarkOutput = Join-Path $benchmarkDirectory "bridge-vector-$stamp.json"
        }
        $BenchmarkOutput = [System.IO.Path]::GetFullPath($BenchmarkOutput)
        if ([System.IO.Path]::GetPathRoot($BenchmarkOutput) -ne "D:\") {
            throw "El resultado del benchmark debe guardarse en D:, no en $BenchmarkOutput"
        }
        & $TrainingPython training\tools\benchmark_bridge.py `
            --driver (Join-Path $projectRoot "target\release\poker_training_driver.exe") `
            --pairs $BenchmarkPairs `
            --tournaments $BenchmarkTournaments `
            --warmup-tournaments $BenchmarkWarmupTournaments `
            --processes $BenchmarkProcesses `
            --batch-size $BenchmarkBatchSize `
            --minimum-arm-seconds $BenchmarkMinimumArmSeconds `
            --require-speedup `
            --output $BenchmarkOutput
        Assert-LastExitCode "El benchmark vectorial no superó sus gates de validez/determinismo/rendimiento."
        Write-Host "Benchmark guardado en $BenchmarkOutput"
        Assert-DiskSpace "performance"
    }

    if ($Acceptance) {
        & powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts\test-local-e2e.ps1
        Assert-LastExitCode "Falló el E2E local."

        & py -3.14 crates\poker-engine\tools\validate_evaluator.py --hands 1000000 --seed 20260817
        Assert-LastExitCode "Falló la comparación de un millón de manos con Treys."

        & py -3.14 crates\poker-engine\tools\validate_pokerkit_parallel.py --traces 100000 --seed 20260817 --minimum-stack 1 --workers 12
        Assert-LastExitCode "Falló la comparación de 100,000 trazas con PokerKit."

        $openSpielPython = "D:\PokerBotData\venvs\openspiel314\Scripts\python.exe"
        if (-not (Test-Path -LiteralPath $openSpielPython)) {
            throw "No existe el entorno aislado OpenSpiel en $openSpielPython."
        }
        & $openSpielPython validation\openspiel_small_games.py `
            --kuhn-iterations 2000 `
            --leduc-iterations 200 `
            --output docs\openspiel-small-games.json
        Assert-LastExitCode "Falló la validación pequeña de OpenSpiel."
        Assert-DiskSpace "acceptance"
    }
} finally {
    Pop-Location
    Assert-DiskSpace "final"
}
