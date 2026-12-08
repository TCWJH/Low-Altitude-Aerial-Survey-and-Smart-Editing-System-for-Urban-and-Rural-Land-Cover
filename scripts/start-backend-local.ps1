param(
    [string]$RuntimeDir = '',
    [ValidateSet('pixel', 'mock', 'hrnet')][string]$ModelVariant = 'pixel',
    [switch]$DatabaseOnly
)

$ErrorActionPreference = 'Stop'
$project = Split-Path -Parent $PSScriptRoot
if (!$RuntimeDir) {
    $RuntimeDir = & (Join-Path $PSScriptRoot 'get-local-runtime.ps1')
}
$runtime = (Resolve-Path -LiteralPath $RuntimeDir).Path
$pgBin = Join-Path $runtime 'postgres/bin'
$pgData = Join-Path $runtime 'pgdata'
$pgPassword = Join-Path $runtime 'db-password'
$redisDir = Join-Path $runtime 'redis'
$backendJar = Join-Path $project 'backend/target/lailcs-backend.jar'
$inferenceJar = Join-Path $project 'inference/target/lailcs-inference.jar'
$pgPort = 55432
$redisPort = 6379

function Assert-LocalFile([string]$path) {
    if (!(Test-Path -LiteralPath $path -PathType Leaf)) {
        throw "Missing local runtime file: $path"
    }
}

function Get-LocalSecret([string]$path) {
    if (!(Test-Path -LiteralPath $path)) {
        $bytes = New-Object byte[] 32
        $random = [System.Security.Cryptography.RandomNumberGenerator]::Create()
        try { $random.GetBytes($bytes) } finally { $random.Dispose() }
        $value = [BitConverter]::ToString($bytes).Replace('-', '').ToLowerInvariant()
        Set-Content -LiteralPath $path -Value $value -Encoding ascii
    }
    return (Get-Content -LiteralPath $path -Raw).Trim()
}

function Test-LocalPort([int]$port) {
    $client = New-Object System.Net.Sockets.TcpClient
    try {
        $client.Connect('127.0.0.1', $port)
        return $true
    } catch {
        return $false
    } finally {
        $client.Dispose()
    }
}

function Wait-LocalService([string]$name, $process, [scriptblock]$isReady) {
    for ($attempt = 0; $attempt -lt 60; $attempt++) {
        if ($process.HasExited) { break }
        if (& $isReady) { return }
        Start-Sleep -Seconds 1
    }
    throw "$name did not start. Check $runtime/$name.log and $runtime/$name-error.log"
}

function Start-LocalProcess([string]$name, [string]$program, [string[]]$arguments, [string]$workingDirectory, [int]$port = 0) {
    $pidFile = Join-Path $runtime "$name.pid"
    if (Test-Path -LiteralPath $pidFile) {
        $saved = (Get-Content -LiteralPath $pidFile -Raw).Trim().Split('|')
        $existing = Get-Process -Id ([int]$saved[0]) -ErrorAction SilentlyContinue
        if ($existing -and $existing.StartTime.ToUniversalTime().Ticks -eq [long]$saved[1]) {
            return $existing
        }
    }
    if ($port -and (Test-LocalPort $port)) { throw "Local port $port is already in use ($name)." }

    $process = Start-Process -FilePath $program -ArgumentList $arguments -WorkingDirectory $workingDirectory `
        -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $runtime "$name.log") `
        -RedirectStandardError (Join-Path $runtime "$name-error.log")
    Set-Content -LiteralPath $pidFile -Encoding ascii `
        -Value "$($process.Id)|$($process.StartTime.ToUniversalTime().Ticks)"
    return $process
}

function Test-LocalHealth([string]$url) {
    try {
        $response = Invoke-RestMethod -Uri $url -TimeoutSec 2
        return $response.status -eq 'ok'
    } catch {
        return $false
    }
}

Assert-LocalFile (Join-Path $pgBin 'postgres.exe')
if (!$DatabaseOnly) {
    Assert-LocalFile (Join-Path $runtime 'postgres/share/extension/postgis.control')
    Assert-LocalFile (Join-Path $redisDir 'redis-server.exe')
    Assert-LocalFile $backendJar
    Assert-LocalFile $inferenceJar
}

$env:DB_PASSWORD = Get-LocalSecret $pgPassword
if (!(Test-Path -LiteralPath (Join-Path $pgData 'PG_VERSION'))) {
    & (Join-Path $pgBin 'initdb.exe') -D $pgData -U lailcs --encoding=UTF8 --locale=C `
        --auth-host=scram-sha-256 --auth-local=scram-sha-256 "--pwfile=$pgPassword"
    if ($LASTEXITCODE -ne 0) { throw 'PostgreSQL initialization failed.' }
}

$postgres = Start-LocalProcess 'postgres' (Join-Path $pgBin 'postgres.exe') `
    @('-D', ('"' + $pgData + '"'), '-h', '127.0.0.1', '-p', "$pgPort") $runtime $pgPort
Wait-LocalService 'postgres' $postgres {
    & (Join-Path $pgBin 'pg_isready.exe') -h 127.0.0.1 -p $pgPort -U lailcs -d postgres -q
    $LASTEXITCODE -eq 0
}

$previousPgPassword = $env:PGPASSWORD
try {
    $env:PGPASSWORD = $env:DB_PASSWORD
    $pgConnection = @('-h', '127.0.0.1', '-p', "$pgPort", '-U', 'lailcs', '-w')
    $databasePresent = & (Join-Path $pgBin 'psql.exe') @pgConnection -d postgres -At -c "SELECT 1 FROM pg_database WHERE datname='lailcs'"
    if ($LASTEXITCODE -ne 0) { throw 'Cannot connect to the local PostgreSQL cluster.' }
    if ($databasePresent -ne '1') {
        & (Join-Path $pgBin 'createdb.exe') @pgConnection lailcs
        if ($LASTEXITCODE -ne 0) { throw 'Cannot create the local lailcs database.' }
    }
} finally {
    $env:PGPASSWORD = $previousPgPassword
}
if ($DatabaseOnly) { return }

$redisCli = Join-Path $redisDir 'redis-cli.exe'
$redisStore = (New-Item -ItemType Directory -Path (Join-Path $runtime 'redis-data') -Force).FullName
$redis = Start-LocalProcess 'redis' (Join-Path $redisDir 'redis-server.exe') `
    @('--bind', '127.0.0.1', '--port', "$redisPort", '--protected-mode', 'yes') $redisStore $redisPort
Wait-LocalService 'redis' $redis { (& $redisCli -h 127.0.0.1 -p $redisPort PING 2>$null) -eq 'PONG' }

$env:DB_URL = "jdbc:postgresql://127.0.0.1:$pgPort/lailcs"
$env:DB_USER = 'lailcs'
$env:REDIS_HOST = '127.0.0.1'
$env:REDIS_PORT = "$redisPort"
$env:REDIS_DB = '0'
$env:JWT_SECRET = Get-LocalSecret (Join-Path $runtime 'jwt-secret')
$env:INTERNAL_TOKEN = Get-LocalSecret (Join-Path $runtime 'internal-token')
$env:INFERENCE_URL = 'http://127.0.0.1:8001'
$env:BACKEND_INTERNAL_URL = 'http://127.0.0.1:8000'
$env:MODEL_VARIANT = $ModelVariant
$env:LAND_COVER_MODEL_PATH = Join-Path $project 'models/hrnet-w32-loveda.onnx'
$env:BUILDING_MODEL_PATH = Join-Path $project 'models/hd-net-whu.onnx'
$env:DATA_DIR = (New-Item -ItemType Directory -Path (Join-Path $runtime 'data') -Force).FullName
$env:UPLOAD_DIR = Join-Path $env:DATA_DIR 'uploads'
$env:PREVIEW_DIR = Join-Path $env:DATA_DIR 'previews'
$env:RESULT_DIR = Join-Path $env:DATA_DIR 'results'
$env:REPORT_DIR = Join-Path $env:DATA_DIR 'reports'
$java = (Get-Command java.exe -ErrorAction Stop).Source
$javaArgs = @('-Dfile.encoding=UTF-8', '-Djava.awt.headless=true', '-jar')

$inference = Start-LocalProcess 'inference' $java `
    ($javaArgs + @('"' + $inferenceJar + '"', '--server.address=127.0.0.1', '--server.port=8001')) $project 8001
Wait-LocalService 'inference' $inference { Test-LocalHealth 'http://127.0.0.1:8001/infer/health' }

$backend = Start-LocalProcess 'backend' $java `
    ($javaArgs + @('"' + $backendJar + '"', '--server.address=127.0.0.1', '--server.port=8000')) $project 8000
Wait-LocalService 'backend' $backend { Test-LocalHealth 'http://127.0.0.1:8000/api/v1/health/db' }

$worker = Start-LocalProcess 'worker' $java `
    ($javaArgs + @('"' + $backendJar + '"', '--spring.profiles.active=worker')) $project
$workerLog = Join-Path $runtime 'worker.log'
Wait-LocalService 'worker' $worker { Select-String -LiteralPath $workerLog -SimpleMatch 'Started LailcsApplication' -Quiet }

Write-Output 'Backend ready at http://127.0.0.1:8000/api/v1'
Write-Output ("Inference ready at http://127.0.0.1:8001/infer/health (" +
    (Invoke-RestMethod -Uri 'http://127.0.0.1:8001/infer/health' -TimeoutSec 3).model_variant + ")")
