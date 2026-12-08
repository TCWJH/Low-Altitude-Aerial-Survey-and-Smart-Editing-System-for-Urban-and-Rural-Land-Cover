param([switch]$NoOpen, [switch]$WithModels)

$ErrorActionPreference = 'Stop'
$project = Split-Path -Parent $PSScriptRoot
$web = 'http://127.0.0.1:3000'

function Initialize-ComposeConfig {
    $envFile = Join-Path $project '.env'
    $lock = [Threading.Mutex]::new($false, 'LAI-LCS-ComposeConfig')
    $held = $false
    $temporary = $null
    try {
        try { $held = $lock.WaitOne(30000) } catch [Threading.AbandonedMutexException] { $held = $true }
        if (!$held) { throw '另一个启动进程正在准备配置，请稍后重试。' }
        $exists = [IO.File]::Exists($envFile)
        $source = if ($exists) { $envFile } else { Join-Path $project '.env.example' }
        $original = [IO.File]::ReadAllText($source)
        $settings = $original
        $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
        try {
            foreach ($key in 'DB_PASSWORD', 'JWT_SECRET', 'INTERNAL_TOKEN') {
                $pattern = '(?m)^[ \t]*(?:export[ \t]+)?' + $key + '[ \t]*=[ \t]*(?<value>[^\r\n]*)'
                $assignments = [regex]::Matches($settings, $pattern)
                if ($assignments.Count) {
                    $last = $assignments[$assignments.Count - 1].Groups['value']
                    if ($last.Value.Trim() -notmatch '^(?:""|'''')?\s*(?:#.*)?$') { continue }
                }
                $bytes = New-Object byte[] 32
                $rng.GetBytes($bytes)
                $secret = [BitConverter]::ToString($bytes).Replace('-', '').ToLowerInvariant()
                if ($assignments.Count) {
                    $comment = $last.Value.IndexOf('#')
                    if ($comment -ge 0) { $secret += ' ' + $last.Value.Substring($comment) }
                    $settings = $settings.Remove($last.Index, $last.Length).Insert($last.Index, $secret)
                } else {
                    $settings += [Environment]::NewLine + "$key=$secret" + [Environment]::NewLine
                }
            }
        } finally { $rng.Dispose() }
        if ($exists -and $settings -ceq $original) { return }
        $temporary = Join-Path $project ('.env.' + [Guid]::NewGuid().ToString('N') + '.tmp')
        [IO.File]::WriteAllText($temporary, $settings, [Text.UTF8Encoding]::new($false))
        if ($exists) {
            [IO.File]::Replace($temporary, $envFile, [System.Management.Automation.Language.NullString]::Value)
        } else {
            [IO.File]::Move($temporary, $envFile)
        }
        Write-Host '本机配置已保存到 .env，后续启动会沿用。'
    } finally {
        if ($temporary -and [IO.File]::Exists($temporary)) { [IO.File]::Delete($temporary) }
        if ($held) { $lock.ReleaseMutex() }
        $lock.Dispose()
    }
}

Push-Location -LiteralPath $project
$previousVariant = $env:MODEL_VARIANT
try {
    if (!(Get-Command docker -CommandType Application -ErrorAction SilentlyContinue)) {
        throw '请先安装并打开 Docker Desktop，等引擎就绪后再次启动。下载地址 https://docs.docker.com/desktop/setup/install/windows-install/'
    }
    & docker compose version
    if ($LASTEXITCODE -ne 0) { throw '需要 Docker Compose v2。请安装或更新 Docker Desktop 后重试。' }
    $engine = & docker info --format '{{.OSType}}'
    if ($LASTEXITCODE -ne 0) { throw 'Docker 引擎尚未就绪。请打开 Docker Desktop，等引擎启动后重试。' }
    if ("$engine".Trim() -ne 'linux') { throw '请在 Docker Desktop 中切换为 Linux containers 后重试。' }
    Initialize-ComposeConfig
    if ($WithModels) {
        $requiredModels = @('models/hrnet-w32-loveda.onnx','models/unetformer-loveda.onnx','models/hd-net-whu.onnx')
        $missing = @($requiredModels | Where-Object { !(Test-Path -LiteralPath (Join-Path $project $_) -PathType Leaf) })
        if ($missing.Count) {
            Write-Host '首次准备论文模型，需要联网下载官方权重并导出为 ONNX，请保留此窗口。'
            & docker compose -f compose.models.yml run --build --rm prepare-models
            if ($LASTEXITCODE -ne 0) { throw '论文模型准备失败。可检查下载网络后重试，或双击 start.bat 使用基础模式。' }
        }
        if (@($requiredModels | Where-Object { !(Test-Path -LiteralPath (Join-Path $project $_) -PathType Leaf) }).Count) {
            throw '论文模型准备未生成所需的 ONNX 文件。'
        }
        $env:MODEL_VARIANT = 'hrnet'
    }
    & docker compose config --quiet
    if ($LASTEXITCODE -ne 0) { throw 'Compose 配置校验失败，请查看上方具体提示。' }
    Write-Host '正在准备数据库、后端、推理服务和前端。首次启动需要联网下载，请保留此窗口。'
    & docker compose up -d --build --wait
    if ($LASTEXITCODE -ne 0) { throw '启动失败。请查看上方错误。可在此目录运行 docker compose ps -a 及 docker compose logs --tail 80。' }
    $deadline = [DateTime]::UtcNow.AddSeconds(90)
    do {
        try {
            $db = Invoke-RestMethod -Uri "$web/api/v1/health/db" -TimeoutSec 3
            $inference = Invoke-RestMethod -Uri 'http://127.0.0.1:8001/infer/health' -TimeoutSec 3
            $page = Invoke-WebRequest -Uri "$web/" -UseBasicParsing -TimeoutSec 3
            if ($db.status -eq 'ok' -and $inference.status -eq 'ok' -and $page.StatusCode -eq 200 -and
                (!$WithModels -or ($inference.model_variant -eq 'hrnet' -and $inference.model_loaded))) {
                Write-Host "软件课设已就绪。浏览器地址 $web/"
                if (!$NoOpen) {
                    try { Start-Process "$web/" } catch { Write-Host "请用浏览器打开 $web/" }
                }
                return
            }
        } catch { }
        Start-Sleep -Seconds 2
    } while ([DateTime]::UtcNow -lt $deadline)
    throw '容器已经启动，网页或后端仍未就绪。请运行 docker compose logs --tail 80 frontend backend inference。'
} finally {
    if ($WithModels) { $env:MODEL_VARIANT = $previousVariant }
    Pop-Location
}
