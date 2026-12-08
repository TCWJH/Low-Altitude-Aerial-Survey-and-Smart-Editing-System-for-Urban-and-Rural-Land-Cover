param(
    [string]$RuntimeDir = '',
    [ValidateSet('pixel', 'mock', 'hrnet')][string]$ModelVariant = 'pixel',
    [switch]$NoOpen
)

$ErrorActionPreference = 'Stop'
$project = Split-Path -Parent $PSScriptRoot
if (!$PSBoundParameters.ContainsKey('ModelVariant') -and
    (Test-Path -LiteralPath (Join-Path $project 'models/hrnet-w32-loveda.onnx') -PathType Leaf)) {
    $ModelVariant = 'hrnet'
}
$frontend = Join-Path $project 'frontend'
$backendLauncher = Join-Path $PSScriptRoot 'start-backend-local.ps1'
$frontendUrl = 'http://127.0.0.1:3000/'

function Assert-FrontendSource([string]$directory) {
    foreach ($file in 'index.html', 'package.json', 'package-lock.json') {
        if (!(Test-Path -LiteralPath (Join-Path $directory $file) -PathType Leaf)) {
            throw "Frontend source is incomplete. Missing frontend/$file."
        }
    }

    $html = Get-Content -LiteralPath (Join-Path $directory 'index.html') -Raw
    $module = [regex]::Match($html, '(?i)<script\b(?=[^>]*\btype\s*=\s*["'']module["''])[^>]*\bsrc\s*=\s*["''](?<path>/?(?!/)[^"'':?]+\.[cm]?[jt]sx?)["'']')
    $entry = $module.Groups['path'].Value -replace '^(?:\./|/)', ''
    if (!$entry -or !(Test-Path -LiteralPath (Join-Path $directory $entry) -PathType Leaf)) {
        throw 'Frontend source is incomplete. A local module referenced by frontend/index.html is required.'
    }

    $scaffold = Join-Path $directory 'src/App.tsx'
    if ($entry -eq 'src/main.tsx' -and (Test-Path -LiteralPath $scaffold -PathType Leaf)) {
        $appSource = Get-Content -LiteralPath $scaffold -Raw
        if ($appSource.Contains('LoginPage TODO(C)') -and $appSource.Contains('TasksListPage TODO(C)')) {
            throw 'This checkout still has the placeholder frontend. Import the full LAI-LCS frontend before starting.'
        }
    }
}

function Get-SavedFrontendProcess([string]$recordPath) {
    if (!(Test-Path -LiteralPath $recordPath -PathType Leaf)) { return }

    $record = ([string](Get-Content -LiteralPath $recordPath -Raw)).Trim()
    if ($record -match '^(\d+)\|(\d+)$') {
        $existing = Get-Process -Id ([int]$Matches[1]) -ErrorAction SilentlyContinue
        if ($existing -and $existing.ProcessName -eq 'node' -and $existing.StartTime.ToUniversalTime().Ticks -eq [long]$Matches[2]) {
            return $existing
        }
    }
}

function Assert-FrontendPortAvailable {
    $client = [System.Net.Sockets.TcpClient]::new()
    try {
        $client.Connect('127.0.0.1', 3000)
        throw 'Port 3000 is already in use. Close the other service and run the launcher again.'
    } catch [System.Net.Sockets.SocketException] {
        if ($_.Exception.SocketErrorCode -ne [System.Net.Sockets.SocketError]::ConnectionRefused) { throw }
    } finally {
        $client.Dispose()
    }
}

function Wait-Frontend($process) {
    for ($attempt = 0; $attempt -lt 60; $attempt++) {
        if ($process.HasExited) { return $false }
        try {
            $response = Invoke-WebRequest -Uri "${frontendUrl}@vite/client" -UseBasicParsing -TimeoutSec 2
            if ($response.StatusCode -eq 200) { return $true }
        } catch {
            # The listener may still be starting.
        }
        Start-Sleep -Seconds 1
    }
    return $false
}

Assert-FrontendSource $frontend
if (!(Test-Path -LiteralPath $backendLauncher -PathType Leaf)) {
    throw 'The local backend launcher at scripts/start-backend-local.ps1 is missing.'
}
if (!$RuntimeDir) {
    $RuntimeDir = & (Join-Path $PSScriptRoot 'get-local-runtime.ps1')
    $nativeFiles = @(
        (Join-Path $RuntimeDir 'postgres/bin/postgres.exe')
        (Join-Path $RuntimeDir 'postgres/share/extension/postgis.control')
        (Join-Path $RuntimeDir 'redis/redis-server.exe')
        (Join-Path $project 'backend/target/lailcs-backend.jar')
        (Join-Path $project 'inference/target/lailcs-inference.jar')
    )
    if (@($nativeFiles | Where-Object { !(Test-Path -LiteralPath $_ -PathType Leaf) }).Count) {
        $oldVariant = $env:MODEL_VARIANT
        try {
            if ($PSBoundParameters.ContainsKey('ModelVariant') -or $ModelVariant -eq 'hrnet') { $env:MODEL_VARIANT = $ModelVariant }
            & (Join-Path $PSScriptRoot 'start-compose.ps1') -NoOpen:$NoOpen
        } finally {
            $env:MODEL_VARIANT = $oldVariant
        }
        return
    }
}
if (!(Test-Path -LiteralPath $RuntimeDir -PathType Container)) {
    throw "The local service runtime directory is missing at $RuntimeDir."
}
$runtime = (Resolve-Path -LiteralPath $RuntimeDir).Path
$pidFile = Join-Path $runtime 'frontend.pid'
$outLog = Join-Path $runtime 'frontend.log'
$errorLog = Join-Path $runtime 'frontend-error.log'
$vite = Join-Path $frontend 'node_modules/vite/bin/vite.js'

$mutex = [System.Threading.Mutex]::new($false, 'Local\LAI-LCS-Start-Local')
$hasLock = $false
try {
    try { $hasLock = $mutex.WaitOne(0) } catch [System.Threading.AbandonedMutexException] { $hasLock = $true }
    if (!$hasLock) { throw 'Another LAI-LCS launcher is already starting the project.' }

    $process = Get-SavedFrontendProcess $pidFile
    if (!$process) {
        Assert-FrontendPortAvailable
        $node = (Get-Command node.exe -ErrorAction Stop).Source
        if (!(Test-Path -LiteralPath $vite -PathType Leaf)) {
            $npm = (Get-Command npm.cmd -ErrorAction Stop).Source
            Write-Output 'Installing frontend dependencies from package-lock.json...'
            Push-Location -LiteralPath $frontend
            try {
                & $npm ci --include=dev --no-audit --no-fund
                if ($LASTEXITCODE -ne 0) { throw 'Failed to install frontend dependencies.' }
            } finally {
                Pop-Location
            }
            if (!(Test-Path -LiteralPath $vite -PathType Leaf)) { throw 'The frontend dependency installation did not provide Vite.' }
        }
    }

    # Use a child PowerShell so backend credentials do not go into Vite's environment.
    & powershell.exe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $backendLauncher -RuntimeDir $runtime -ModelVariant $ModelVariant
    if ($LASTEXITCODE -ne 0) { throw "The local backend could not start. Check its logs in $runtime." }

    $startedFrontend = !$process
    if ($startedFrontend) {
        $previousApiBase = $env:VITE_API_BASE_URL
        $previousMock = $env:VITE_USE_MOCK
        try {
            $env:VITE_API_BASE_URL = '/api/v1'
            $env:VITE_USE_MOCK = 'false'
            $arguments = @(('"' + $vite + '"'), '--host', '127.0.0.1', '--port', '3000', '--strictPort')
            $process = Start-Process -FilePath $node -ArgumentList $arguments -WorkingDirectory $frontend `
                -WindowStyle Hidden -PassThru -RedirectStandardOutput $outLog -RedirectStandardError $errorLog
        } finally {
            $env:VITE_API_BASE_URL = $previousApiBase
            $env:VITE_USE_MOCK = $previousMock
        }
        Set-Content -LiteralPath $pidFile -Encoding ascii -Value "$($process.Id)|$($process.StartTime.ToUniversalTime().Ticks)"
    }

    if (!(Wait-Frontend $process)) {
        if ($startedFrontend -and !$process.HasExited) {
            Stop-Process -InputObject $process -ErrorAction SilentlyContinue
        }
        throw "The frontend could not start. Check $outLog and $errorLog."
    }

    Write-Output "Frontend ready at $frontendUrl"
    if (!$NoOpen) {
        try { Start-Process $frontendUrl } catch { Write-Warning "Open $frontendUrl in a browser." }
    }
} finally {
    if ($hasLock) { $mutex.ReleaseMutex() }
    $mutex.Dispose()
}
