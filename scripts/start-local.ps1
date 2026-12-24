[CmdletBinding()]
param(
    [switch]$NoBrowser,
    [switch]$Rebuild,
    # Another agent under models\, without extension. Its manifest and its
    # weights are verified in the same way as those of the default one.
    [ValidatePattern('^[A-Za-z0-9_.-]+$')]
    [string]$Model = "sng6_selfplay_v1"
)

$ErrorActionPreference = "Stop"
$projectRoot = Split-Path -Parent $PSScriptRoot
$dataRoot = if ($env:POKERLAB_DATA_ROOT) { $env:POKERLAB_DATA_ROOT } else { "D:\PokerBotData" }
$dataRoot = [System.IO.Path]::GetFullPath($dataRoot)
$runRoot = Join-Path $dataRoot "run"
$pidPath = Join-Path $runRoot "pokerlab-local.json"
$serverExe = Join-Path $projectRoot "target\release\pokerlab-server.exe"
$webEntry = Join-Path $projectRoot "dist\server\index.js"
$vinextCli = Join-Path $projectRoot "node_modules\vinext\dist\cli.js"
$nodeExe = (Get-Command node.exe -ErrorAction Stop).Source
$cargoCommand = Get-Command cargo.exe -ErrorAction SilentlyContinue
$cargoExe = if ($cargoCommand) { $cargoCommand.Source } else { Join-Path $env:USERPROFILE ".cargo\bin\cargo.exe" }
$onnxModel = Join-Path $projectRoot "models\$Model.onnx"
$onnxManifest = Join-Path $projectRoot "models\$Model.manifest.json"
$directMlDll = Join-Path $projectRoot "target\release\DirectML.dll"
$tokenBytes = New-Object byte[] 32
$tokenGenerator = [System.Security.Cryptography.RandomNumberGenerator]::Create()
try { $tokenGenerator.GetBytes($tokenBytes) } finally { $tokenGenerator.Dispose() }
$authToken = -join ($tokenBytes | ForEach-Object { $_.ToString("x2") })

New-Item -ItemType Directory -Force -Path $runRoot | Out-Null

if (Test-Path -LiteralPath $pidPath) {
    throw "PokerLab parece estar iniciado. Use scripts\stop-local.ps1 antes de crear otra instancia."
}
if (-not (Test-Path -LiteralPath $vinextCli)) { throw "Faltan dependencias web; ejecute npm.cmd install." }
if (-not (Test-Path -LiteralPath $onnxModel) -or -not (Test-Path -LiteralPath $onnxManifest)) {
    throw "Falta models\$Model.onnx o su manifest canónico asociado."
}

$rustInputs = @(
    Get-Item -LiteralPath (Join-Path $projectRoot "Cargo.toml"), (Join-Path $projectRoot "Cargo.lock")
    Get-ChildItem -LiteralPath (Join-Path $projectRoot "crates") -Recurse -File -Include *.rs,Cargo.toml
)
$rustNeedsBuild = -not (Test-Path -LiteralPath $serverExe) -or -not (Test-Path -LiteralPath $directMlDll)
if (-not $rustNeedsBuild) {
    $serverBuiltAt = (Get-Item -LiteralPath $serverExe).LastWriteTimeUtc
    $rustNeedsBuild = [bool]($rustInputs | Where-Object LastWriteTimeUtc -gt $serverBuiltAt | Select-Object -First 1)
}
if ($Rebuild -or $rustNeedsBuild) {
    if (-not (Test-Path -LiteralPath $cargoExe)) { throw "No se encontró cargo.exe para construir el motor Rust." }
    Push-Location $projectRoot
    try { & $cargoExe build --release -p poker-server } finally { Pop-Location }
    if ($LASTEXITCODE -ne 0) { throw "No se pudo compilar poker-server." }
}
if (-not (Test-Path -LiteralPath $directMlDll)) {
    throw "Falta target\release\DirectML.dll, dependencia nativa del motor ONNX."
}

$webInputs = @(
    Get-Item -LiteralPath (Join-Path $projectRoot "package.json"), (Join-Path $projectRoot "package-lock.json"), (Join-Path $projectRoot "next.config.ts"), (Join-Path $projectRoot "vite.config.ts"), (Join-Path $projectRoot "postcss.config.mjs"), (Join-Path $projectRoot "tsconfig.json")
    Get-ChildItem -LiteralPath (Join-Path $projectRoot "app"), (Join-Path $projectRoot "public"), (Join-Path $projectRoot "worker"), (Join-Path $projectRoot ".openai") -Recurse -File
)
$webNeedsBuild = -not (Test-Path -LiteralPath $webEntry)
if (-not $webNeedsBuild) {
    $webBuiltAt = (Get-Item -LiteralPath $webEntry).LastWriteTimeUtc
    $webNeedsBuild = [bool]($webInputs | Where-Object LastWriteTimeUtc -gt $webBuiltAt | Select-Object -First 1)
}
if ($Rebuild -or $webNeedsBuild) {
    Push-Location $projectRoot
    try { & npm.cmd run build } finally { Pop-Location }
    if ($LASTEXITCODE -ne 0) { throw "No se pudo compilar la interfaz. Si falta un paquete, ejecute npm.cmd install." }
}

$modelManifest = Get-Content -Raw -LiteralPath $onnxManifest | ConvertFrom-Json
$expectedModelSha256 = [string]$modelManifest.model_sha256
$actualModelSha256 = (Get-FileHash -LiteralPath $onnxModel -Algorithm SHA256).Hash.ToLowerInvariant()
if ($expectedModelSha256 -notmatch '^[0-9a-f]{64}$' -or $actualModelSha256 -ne $expectedModelSha256) {
    throw "El SHA-256 del modelo ONNX no coincide con su manifest."
}
$expectedStatus = [string]$modelManifest.artifact_status
$expectedTrained = $modelManifest.training.trained
if (-not (($expectedStatus -eq "trained_candidate" -and $expectedTrained -eq $true) -or
        ($expectedStatus -eq "untrained_smoke" -and $expectedTrained -eq $false))) {
    throw "El manifest debe declarar trained_candidate / trained=true o untrained_smoke / trained=false."
}

$occupiedPorts = [System.Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners() |
    Where-Object { $_.Port -in @(3000, 3030) }
if ($occupiedPorts) {
    $ports = ($occupiedPorts | ForEach-Object Port | Sort-Object -Unique) -join ", "
    throw "Los puertos locales requeridos ya están ocupados: $ports. No se inició ningún proceso."
}

$launchEnvironment = [ordered]@{
    POKERLAB_DATA_ROOT = $dataRoot
    POKERLAB_LISTEN_ADDRESS = "127.0.0.1:3030"
    POKERLAB_DB_PATH = (Join-Path $dataRoot "pokerlab.sqlite")
    POKERLAB_AUTH_TOKEN = $authToken
    POKERLAB_ALLOWED_ORIGIN = "http://127.0.0.1:3000"
    POKERLAB_ONNX_ENABLED = "true"
    POKERLAB_ONNX_MODEL_PATH = $onnxModel
    POKERLAB_ONNX_MANIFEST_PATH = $onnxManifest
    POKERLAB_ONNX_TIMEOUT_MS = "100"
    POKERLAB_MAX_EVALUATION_TOURNAMENTS = "100"
    POKERLAB_MAX_BOOTSTRAP_ITERATIONS = "10000"
}
$previousEnvironment = @{}
foreach ($name in $launchEnvironment.Keys) {
    $previousEnvironment[$name] = [Environment]::GetEnvironmentVariable($name, "Process")
    [Environment]::SetEnvironmentVariable($name, [string]$launchEnvironment[$name], "Process")
}
try {
    $engine = Start-Process -FilePath $serverExe -WorkingDirectory $projectRoot -WindowStyle Hidden -PassThru
} finally {
    foreach ($name in $launchEnvironment.Keys) {
        [Environment]::SetEnvironmentVariable($name, $previousEnvironment[$name], "Process")
    }
}

try {
    $web = Start-Process -FilePath $nodeExe -ArgumentList @($vinextCli, "start", "--hostname", "127.0.0.1", "--port", "3000") -WorkingDirectory $projectRoot -WindowStyle Hidden -PassThru
    $deadline = [DateTime]::UtcNow.AddSeconds(30)
    do {
        Start-Sleep -Milliseconds 350
        if ($engine.HasExited) { throw "El motor Rust terminó durante el inicio." }
        if ($web.HasExited) { throw "La interfaz web terminó durante el inicio." }
        try {
            $health = Invoke-RestMethod -Uri "http://127.0.0.1:3030/api/health" -TimeoutSec 1
            $engineReady = $health.status -eq "ok" -and $health.service -eq "pokerlab-server" -and $health.schemaVersion -eq 1
        } catch { $engineReady = $false }
        try {
            $modelStatus = Invoke-RestMethod `
                -Uri "http://127.0.0.1:3030/api/models/onnx" `
                -Headers @{ Origin = "http://127.0.0.1:3000"; Authorization = "Bearer $authToken" } `
                -TimeoutSec 2
            if (-not $modelStatus.available) { throw "El servidor no pudo cargar ONNX: $($modelStatus.error)" }
            $modelReady = $modelStatus.modelSha256 -eq $expectedModelSha256 -and $modelStatus.trained -eq $expectedTrained -and $modelStatus.artifactStatus -eq $expectedStatus
        } catch {
            if ($engineReady -and $_.Exception.Message.StartsWith("El servidor no pudo cargar ONNX:")) { throw }
            $modelReady = $false
        }
        try {
            $webResponse = Invoke-WebRequest -UseBasicParsing -Uri "http://127.0.0.1:3000/" -TimeoutSec 1
            $webReady = $webResponse.StatusCode -eq 200 -and $webResponse.Content.Contains("PokerLab SNG6") -and $webResponse.Content.Contains("LABORATORIO PRIVADO")
        } catch { $webReady = $false }
    } until (($engineReady -and $modelReady -and $webReady) -or [DateTime]::UtcNow -gt $deadline)

    if (-not ($engineReady -and $modelReady -and $webReady)) { throw "Los servicios o el modelo ONNX no respondieron correctamente dentro de 30 segundos." }

    [ordered]@{
        schemaVersion = 1
        enginePid = $engine.Id
        webPid = $web.Id
        enginePath = $serverExe
        webPath = $nodeExe
        engineStartUtc = $engine.StartTime.ToUniversalTime().ToString("o")
        webStartUtc = $web.StartTime.ToUniversalTime().ToString("o")
        startedAtUtc = [DateTime]::UtcNow.ToString("o")
        projectRoot = $projectRoot
        dataRoot = $dataRoot
    } | ConvertTo-Json | Set-Content -LiteralPath $pidPath -Encoding utf8

    if (-not $NoBrowser) { Start-Process "http://127.0.0.1:3000/" | Out-Null }
    Write-Host "PokerLab está listo en http://127.0.0.1:3000/" -ForegroundColor Green
    Write-Host "Para detenerlo: powershell -ExecutionPolicy Bypass -File scripts\stop-local.ps1"
} catch {
    if ($web -and -not $web.HasExited) { Stop-Process -Id $web.Id -Force -ErrorAction SilentlyContinue }
    if ($engine -and -not $engine.HasExited) { Stop-Process -Id $engine.Id -Force -ErrorAction SilentlyContinue }
    throw
}
