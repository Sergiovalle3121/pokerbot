[CmdletBinding()]
param(
    [switch]$SkipBuild
)

$ErrorActionPreference = "Stop"
$projectRoot = Split-Path -Parent $PSScriptRoot
$serverExe = Join-Path $projectRoot "target\release\pokerlab-server.exe"
$cargoCommand = Get-Command cargo.exe -ErrorAction SilentlyContinue
$cargoExe = if ($cargoCommand) { $cargoCommand.Source } else { Join-Path $env:USERPROFILE ".cargo\bin\cargo.exe" }
if (-not (Test-Path -LiteralPath $cargoExe)) { throw "No se encontró cargo.exe." }
$origin = "http://127.0.0.1:3000"
$port = Get-Random -Minimum 35000 -Maximum 50000
$apiRoot = "http://127.0.0.1:$port"
$token = "e2e_" + ("a" * 60)
$modelPath = Join-Path $projectRoot "models\ppo_sng6_gru_untrained_smoke_v1.onnx"
$manifestPath = Join-Path $projectRoot "models\ppo_sng6_gru_untrained_smoke_v1.manifest.json"
$modelSha256 = "2928afc063370661ce2480e513701d470e7ded2cc0a20186cfe2e5b49793961b"
$trainedModelPath = Join-Path $projectRoot "models\sng6_selfplay_v1.onnx"
$trainedManifestPath = Join-Path $projectRoot "models\sng6_selfplay_v1.manifest.json"
$trainedModelSha256 = (Get-FileHash -LiteralPath $trainedModelPath -Algorithm SHA256).Hash.ToLowerInvariant()
$workRoot = [System.IO.Path]::GetFullPath((Join-Path $projectRoot ("work\e2e-" + [guid]::NewGuid().ToString("N"))))
$databasePath = Join-Path $workRoot "pokerlab.sqlite"
$server = $null
$socket = $null
$passed = $false

function Assert-True([bool]$Condition, [string]$Message) {
    if (-not $Condition) { throw "E2E: $Message" }
}

function Stop-TestServer {
    if ($script:server -and -not $script:server.HasExited) {
        # Windows PowerShell 5.1 runs on .NET Framework, where Process.Kill(bool)
        # is unavailable. The test server has no child process, so terminating
        # the verified process itself is sufficient and works on both shells.
        Stop-Process -Id $script:server.Id -Force -ErrorAction Stop
        $script:server.WaitForExit(5000) | Out-Null
    }
}

function Start-TestServer([string]$LogSuffix, [string]$Model = $modelPath, [string]$Manifest = $manifestPath) {
    $names = @(
        "POKERLAB_LISTEN_ADDRESS",
        "POKERLAB_DB_PATH",
        "POKERLAB_ALLOWED_ORIGIN",
        "POKERLAB_AUTH_TOKEN",
        "POKERLAB_ONNX_ENABLED",
        "POKERLAB_ONNX_MODEL_PATH",
        "POKERLAB_ONNX_MANIFEST_PATH",
        "POKERLAB_ONNX_TIMEOUT_MS",
        "POKERLAB_MAX_EVALUATION_TOURNAMENTS",
        "POKERLAB_MAX_BOOTSTRAP_ITERATIONS"
    )
    $old = @{}
    foreach ($name in $names) { $old[$name] = [Environment]::GetEnvironmentVariable($name, "Process") }
    try {
        $env:POKERLAB_LISTEN_ADDRESS = "127.0.0.1:$port"
        $env:POKERLAB_DB_PATH = $databasePath
        $env:POKERLAB_ALLOWED_ORIGIN = $origin
        $env:POKERLAB_AUTH_TOKEN = $token
        $env:POKERLAB_ONNX_ENABLED = "true"
        $env:POKERLAB_ONNX_MODEL_PATH = $Model
        $env:POKERLAB_ONNX_MANIFEST_PATH = $Manifest
        $env:POKERLAB_ONNX_TIMEOUT_MS = "100"
        $env:POKERLAB_MAX_EVALUATION_TOURNAMENTS = "2"
        $env:POKERLAB_MAX_BOOTSTRAP_ITERATIONS = "100"
        $script:server = Start-Process `
            -FilePath $serverExe `
            -WorkingDirectory $projectRoot `
            -WindowStyle Hidden `
            -RedirectStandardOutput (Join-Path $workRoot "server-$LogSuffix.stdout.log") `
            -RedirectStandardError (Join-Path $workRoot "server-$LogSuffix.stderr.log") `
            -PassThru
    } finally {
        foreach ($name in $names) { [Environment]::SetEnvironmentVariable($name, $old[$name], "Process") }
    }

    $deadline = [DateTime]::UtcNow.AddSeconds(20)
    do {
        Start-Sleep -Milliseconds 150
        if ($script:server.HasExited) { throw "El servidor E2E terminó antes de responder." }
        try {
            $ready = (Invoke-WebRequest -UseBasicParsing -Uri "$apiRoot/api/health" -TimeoutSec 1).StatusCode -eq 200
        } catch { $ready = $false }
    } until ($ready -or [DateTime]::UtcNow -gt $deadline)
    Assert-True $ready "el endpoint de salud no respondió"
}

function Receive-WebSocketText([System.Net.WebSockets.ClientWebSocket]$Client) {
    $buffer = New-Object byte[] 65536
    $segment = [ArraySegment[byte]]::new($buffer)
    $builder = [System.Text.StringBuilder]::new()
    $deadline = [System.Threading.CancellationTokenSource]::new([TimeSpan]::FromSeconds(5))
    try {
        do {
            $result = $Client.ReceiveAsync($segment, $deadline.Token).GetAwaiter().GetResult()
            Assert-True ($result.MessageType -eq [System.Net.WebSockets.WebSocketMessageType]::Text) "mensaje WebSocket no textual"
            [void]$builder.Append([System.Text.Encoding]::UTF8.GetString($buffer, 0, $result.Count))
        } until ($result.EndOfMessage)
        return $builder.ToString()
    } finally {
        $deadline.Dispose()
    }
}

Push-Location $projectRoot
try {
    New-Item -ItemType Directory -Force -Path $workRoot | Out-Null
    if (-not $SkipBuild -or -not (Test-Path -LiteralPath $serverExe)) {
        & $cargoExe build --release -p poker-server
        if ($LASTEXITCODE -ne 0) { throw "No se pudo construir pokerlab-server." }
    }

    Start-TestServer "first"
    $health = Invoke-RestMethod -Uri "$apiRoot/api/health"
    Assert-True ($health.status -eq "ok") "health no devolvió ok"

    $session = Invoke-RestMethod -Uri "$apiRoot/api/session" -Headers @{ Origin = $origin }
    Assert-True ($session.accessToken -eq $token) "la sesión no entregó el token efímero esperado"
    Assert-True ($session.allowedOrigin -eq $origin) "la sesión cambió el origen exacto"
    $headers = @{ Origin = $origin; Authorization = "Bearer $($session.accessToken)" }
    $modelStatus = Invoke-RestMethod -Uri "$apiRoot/api/models/onnx" -Headers $headers
    Assert-True $modelStatus.available "el ONNX de humo no quedó disponible"
    Assert-True ($modelStatus.modelSha256 -eq $modelSha256) "el servidor cargó otro SHA ONNX"
    Assert-True (-not $modelStatus.trained) "el ONNX de humo fue etiquetado como entrenado"
    Assert-True ($modelStatus.strengthLabel -eq "experimental") "el ONNX de humo recibió una etiqueta de fuerza"

    $human = Invoke-RestMethod `
        -Method Post `
        -Uri "$apiRoot/api/tournaments" `
        -Headers $headers `
        -ContentType "application/json" `
        -Body '{"mode":"human","agent":"baseline","seed":111222333}'
    Assert-True ($human.seed -eq "redacted") "una partida viva filtró su semilla"
    Assert-True (-not $human.completed) "la partida humana terminó antes de la primera decisión"
    $cardHolders = @($human.seats | Where-Object { $_.PSObject.Properties["cards"] -and $_.cards.Count -gt 0 })
    Assert-True ($cardHolders.Count -eq 1) "se expusieron cartas de más de un asiento"
    Assert-True ($cardHolders[0].seat -eq $human.heroSeat) "las únicas cartas visibles no pertenecen al humano"

    $liveReplayStatus = 200
    try {
        Invoke-WebRequest -UseBasicParsing -Uri "$apiRoot/api/tournaments/$($human.tournamentId)/replay" -Headers $headers | Out-Null
    } catch {
        $liveReplayStatus = [int]$_.Exception.Response.StatusCode
    }
    Assert-True ($liveReplayStatus -eq 409) "un replay vivo respondió $liveReplayStatus en vez de 409"

    $socket = [System.Net.WebSockets.ClientWebSocket]::new()
    $socket.Options.SetRequestHeader("Origin", $origin)
    $socket.Options.AddSubProtocol("pokerlab.v1")
    $socket.Options.AddSubProtocol($session.websocketProtocol)
    $connectTimeout = [System.Threading.CancellationTokenSource]::new([TimeSpan]::FromSeconds(5))
    try {
        $socket.ConnectAsync(
            [uri]("ws://127.0.0.1:$port/ws?tournamentId=" + [uri]::EscapeDataString($human.tournamentId)),
            $connectTimeout.Token
        ).GetAwaiter().GetResult()
    } finally {
        $connectTimeout.Dispose()
    }
    $connectedEvent = Receive-WebSocketText $socket | ConvertFrom-Json
    $snapshotEvent = Receive-WebSocketText $socket | ConvertFrom-Json
    Assert-True ($connectedEvent.type -eq "connected") "faltó el evento connected del WebSocket"
    Assert-True ($snapshotEvent.type -eq "snapshot") "faltó el snapshot inicial del WebSocket"
    Assert-True ($snapshotEvent.tournament.tournamentId -eq $human.tournamentId) "el WebSocket entregó otro torneo"
    $closeTimeout = [System.Threading.CancellationTokenSource]::new([TimeSpan]::FromSeconds(2))
    try {
        $socket.CloseAsync(
            [System.Net.WebSockets.WebSocketCloseStatus]::NormalClosure,
            "e2e complete",
            $closeTimeout.Token
        ).GetAwaiter().GetResult()
    } catch [System.Net.WebSockets.WebSocketException] {
        # The server may finish its close frame before the legacy .NET client
        # observes the peer handshake. Message/auth assertions above already
        # prove the WebSocket path; disposal remains deterministic below.
        Write-Verbose "El peer WebSocket cerró antes de completar el handshake del cliente."
    } finally {
        $closeTimeout.Dispose()
        $socket.Dispose()
        $socket = $null
    }

    $revision = [uint64]$human.decisionRevision
    $actionBody = @{ kind = "check_call"; expectedRevision = $revision } | ConvertTo-Json -Compress
    $afterAction = Invoke-RestMethod `
        -Method Post `
        -Uri "$apiRoot/api/tournaments/$($human.tournamentId)/actions" `
        -Headers $headers `
        -ContentType "application/json" `
        -Body $actionBody
    Assert-True ($afterAction.decisionRevision -gt $revision) "una acción humana no avanzó la revisión"
    $staleStatus = 200
    try {
        Invoke-WebRequest `
            -UseBasicParsing `
            -Method Post `
            -Uri "$apiRoot/api/tournaments/$($human.tournamentId)/actions" `
            -Headers $headers `
            -ContentType "application/json" `
            -Body $actionBody | Out-Null
    } catch {
        $staleStatus = [int]$_.Exception.Response.StatusCode
    }
    Assert-True ($staleStatus -eq 409) "una acción duplicada/stale respondió $staleStatus en vez de 409"

    $auto = Invoke-RestMethod `
        -Method Post `
        -Uri "$apiRoot/api/tournaments" `
        -Headers $headers `
        -ContentType "application/json" `
        -Body '{"mode":"auto","agent":"baseline","seed":424242}'
    Assert-True $auto.completed "el torneo automático no terminó"
    Assert-True ($auto.seed -eq "424242") "el torneo final no reveló su semilla auditable"
    $replay = Invoke-RestMethod -Uri "$apiRoot/api/tournaments/$($auto.tournamentId)/replay" -Headers $headers
    Assert-True ($replay.replayHash -match '^[0-9a-f]{64}$') "el replay no tiene SHA-256"
    Assert-True ($replay.replay.tournament_seed -eq 424242) "el replay cambió la semilla"

    $onnxTournament = Invoke-RestMethod `
        -Method Post `
        -Uri "$apiRoot/api/tournaments" `
        -Headers $headers `
        -ContentType "application/json" `
        -Body '{"mode":"auto","agent":"onnx_smoke","seed":515151}'
    Assert-True $onnxTournament.completed "el torneo ONNX de humo no terminó"
    $onnxReplay = Invoke-RestMethod -Uri "$apiRoot/api/tournaments/$($onnxTournament.tournamentId)/replay" -Headers $headers
    $onnxDecisionHashes = @(
        $onnxReplay.replay.events |
            Where-Object { $_.event_type -eq "action" -and $_.payload.record.decision_model_hash } |
            ForEach-Object { [string]$_.payload.record.decision_model_hash }
    )
    Assert-True ($onnxDecisionHashes -contains $modelSha256) "el replay ONNX no contiene ninguna decisión atribuida al SHA verificado"

    $evaluation = Invoke-RestMethod `
        -Method Post `
        -Uri "$apiRoot/api/evaluations" `
        -Headers $headers `
        -ContentType "application/json" `
        -Body '{"tournaments":2,"seed":20260817,"bootstrapIterations":100}'
    Assert-True ($evaluation.tournaments -eq 2) "la evaluación corta cambió su tamaño"
    Assert-True ($evaluation.status -eq "experimental") "una evaluación corta se promovió indebidamente"

    $autoTournamentId = $auto.tournamentId
    $replayHash = $replay.replayHash
    Stop-TestServer
    Start-TestServer "restart" $trainedModelPath $trainedManifestPath
    $session = Invoke-RestMethod -Uri "$apiRoot/api/session" -Headers @{ Origin = $origin }
    $headers = @{ Origin = $origin; Authorization = "Bearer $($session.accessToken)" }
    $listing = @(Invoke-RestMethod -Uri "$apiRoot/api/tournaments" -Headers $headers)
    Assert-True ($listing.tournamentId -contains $autoTournamentId) "el torneo no sobrevivió el reinicio"
    $reloaded = Invoke-RestMethod -Uri "$apiRoot/api/tournaments/$autoTournamentId/replay" -Headers $headers
    Assert-True ($reloaded.replayHash -eq $replayHash) "el hash del replay cambió tras reiniciar"

    $trainedStatus = Invoke-RestMethod -Uri "$apiRoot/api/models/onnx" -Headers $headers
    Assert-True ($trainedStatus.available -and $trainedStatus.trained) "el modelo entrenado no quedó disponible"
    Assert-True ($trainedStatus.modelSha256 -eq $trainedModelSha256) "el servidor cargó otro modelo entrenado"

    $trainedTournament = Invoke-RestMethod `
        -Method Post `
        -Uri "$apiRoot/api/tournaments" `
        -Headers $headers `
        -ContentType "application/json" `
        -Body '{"mode":"auto","agent":"trained","seed":616161}'
    Assert-True $trainedTournament.completed "el torneo del modelo entrenado no terminó"
    Assert-True ($trainedTournament.fallbackDecisions -eq 0) "un bot de reglas fijas jugó en lugar del modelo entrenado"
    $trainedReplay = Invoke-RestMethod -Uri "$apiRoot/api/tournaments/$($trainedTournament.tournamentId)/replay" -Headers $headers
    $otherHashes = @(
        $trainedReplay.replay.events |
            Where-Object { $_.event_type -eq "action" } |
            ForEach-Object { [string]$_.payload.record.decision_model_hash } |
            Where-Object { $_ -ne $trainedModelSha256 }
    )
    Assert-True ($otherHashes.Count -eq 0) "el replay atribuye jugadas a otro modelo"

    $table = Invoke-RestMethod `
        -Method Post `
        -Uri "$apiRoot/api/tournaments" `
        -Headers $headers `
        -ContentType "application/json" `
        -Body '{"mode":"human","agent":"trained","players":["Ana","Luis","Eva"],"seed":717171}'
    $people = @($table.seats | Where-Object { $_.isHuman })
    Assert-True ($people.Count -eq 3) "la mesa no sentó a las tres personas"
    for ($turn = 0; $turn -lt 6 -and -not $table.completed; $turn++) {
        $cardHolders = @($table.seats | Where-Object { $_.PSObject.Properties["cards"] -and $_.cards.Count -gt 0 })
        Assert-True ($cardHolders.Count -eq 1 -and $cardHolders[0].seat -eq $table.actingSeat) "la mesa mostró cartas de quien no juega"
        Assert-True ($cardHolders[0].isHuman) "la mesa esperó a un bot"
        $actionBody = @{ kind = "check_call"; expectedRevision = $table.decisionRevision } | ConvertTo-Json -Compress
        $table = Invoke-RestMethod `
            -Method Post `
            -Uri "$apiRoot/api/tournaments/$($table.tournamentId)/actions" `
            -Headers $headers `
            -ContentType "application/json" `
            -Body $actionBody
    }

    $passed = $true
    Write-Host "PASS local E2E: HTTP + sesión + privacidad + WebSocket + replay + SQLite + reinicio + modelo entrenado + varias personas" -ForegroundColor Green
} finally {
    if ($socket) { $socket.Dispose() }
    Stop-TestServer
    Pop-Location
    if ($passed) {
        $resolvedProject = [System.IO.Path]::GetFullPath($projectRoot).TrimEnd('\') + '\'
        Assert-True ($workRoot.StartsWith($resolvedProject, [System.StringComparison]::OrdinalIgnoreCase)) "ruta temporal fuera del workspace"
        Remove-Item -LiteralPath $workRoot -Recurse -Force
    } else {
        Write-Warning "Se conservaron logs E2E en $workRoot"
    }
}
