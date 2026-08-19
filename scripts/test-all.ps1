[CmdletBinding()]
param(
    [switch]$Acceptance,
    [string]$TrainingPython = ""
)

$ErrorActionPreference = "Stop"
$projectRoot = Split-Path -Parent $PSScriptRoot
$cargoCommand = Get-Command cargo.exe -ErrorAction SilentlyContinue
$cargoExe = if ($cargoCommand) { $cargoCommand.Source } else { Join-Path $env:USERPROFILE ".cargo\bin\cargo.exe" }
if (-not (Test-Path -LiteralPath $cargoExe)) { throw "No se encontró cargo.exe." }
if (-not $cargoCommand) { $env:Path = (Split-Path -Parent $cargoExe) + ";" + $env:Path }

function Assert-LastExitCode([string]$Message) {
    if ($LASTEXITCODE -ne 0) { throw $Message }
}

function Invoke-TrainingTests {
    if ($TrainingPython) {
        & $TrainingPython -m unittest discover -s training\tests -v
    } else {
        & py -3.12 -m unittest discover -s training\tests -v
    }
    Assert-LastExitCode "Fallaron las pruebas de training."
}

Push-Location $projectRoot
try {
    & npm.cmd test
    Assert-LastExitCode "Fallaron las pruebas web."
    & npm.cmd run lint
    Assert-LastExitCode "Falló ESLint."
    & npx.cmd tsc --noEmit --incremental false
    Assert-LastExitCode "Falló TypeScript."
    & $cargoExe fmt --all -- --check
    Assert-LastExitCode "Falló cargo fmt."
    & $cargoExe test --workspace --all-targets
    Assert-LastExitCode "Fallaron las pruebas Rust."
    & $cargoExe clippy --workspace --all-targets -- -D warnings
    Assert-LastExitCode "Falló cargo clippy."
    & py -3.12 -m unittest discover -s cloud\tests -v
    Assert-LastExitCode "Fallaron las pruebas del controlador cloud."
    Invoke-TrainingTests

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
    }
} finally {
    Pop-Location
}
