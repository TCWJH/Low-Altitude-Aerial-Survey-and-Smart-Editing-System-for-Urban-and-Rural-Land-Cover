# LAI-LCS 契约 §7 十三步闭环验收（跑在本机，打 http://localhost:8000）
#
# 用法：
#   $env:DB_PASSWORD='changeme'; docker compose up -d db redis backend inference worker
#   pwsh -File scripts/e2e.ps1
#
# 依赖：backend/target/test-2048.tif（由 `mvn test -Dtest=MakeTifTest` 生成）

param(
    [string]$Base = 'http://localhost:8000/api/v1',
    [string]$Tif = ''
)

$ErrorActionPreference = 'Stop'
function Section($text) { Write-Host "`n=== $text ===" -ForegroundColor Cyan }
function Fail($text) { Write-Host "FAIL: $text" -ForegroundColor Red; exit 1 }
function Ok($text) { Write-Host "OK: $text" -ForegroundColor Green }

if (-not $Tif) {
    $Tif = Join-Path $PSScriptRoot '..\backend\target\test-2048.tif'
    $Tif = [System.IO.Path]::GetFullPath($Tif)
}
if (-not (Test-Path $Tif)) { Fail "测试 GeoTIFF 不存在：$Tif（先跑 mvn test -Dtest=MakeTifTest）" }

Section '第 1 步：登录'
$login = Invoke-RestMethod -Method Post -Uri "$Base/auth/login" -ContentType 'application/json' `
    -Body (@{ username = 'admin'; password = 'admin123' } | ConvertTo-Json)
if (-not $login.access_token) { Fail '登录没拿到 access_token' }
if ($login.expires_in -ne 86400) { Fail "expires_in 应为 86400，实际 $($login.expires_in)" }
$H = @{ Authorization = "Bearer $($login.access_token)" }
Ok "登录成功 role=$($login.user.role) expires_in=$($login.expires_in)"

Section '第 2 步：创建任务'
$name = 'e2e-' + (Get-Date -Format 'HHmmss')
$task = Invoke-RestMethod -Method Post -Uri "$Base/tasks" -Headers $H -ContentType 'application/json' `
    -Body (@{ name = $name; description = '端到端验收' } | ConvertTo-Json)
if ($task.status -ne 'pending') { Fail "新任务状态应为 pending，实际 $($task.status)" }
if ($task.current_version -ne 0) { Fail "新任务 current_version 应为 0，实际 $($task.current_version)" }
$tid = $task.id
Ok "任务 $tid status=$($task.status) current_version=$($task.current_version)"

Section '第 3 步：上传影像'
$upload = curl.exe -s -X POST "$Base/tasks/$tid/images" -H "Authorization: Bearer $($login.access_token)" -F "files=@$Tif"
$up = $upload | ConvertFrom-Json
if ($up.uploaded.Count -ne 1) { Fail "上传失败：$upload" }
$img = $up.uploaded[0]
$imgId = $img.id
Ok "上传成功 size=$($img.size_bytes) patches=$($img.patches_count) resolution=$($img.resolution_m)"

Section '第 4 步：启动推理'
$infer = Invoke-RestMethod -Method Post -Uri "$Base/tasks/$tid/infer" -Headers $H -ContentType 'application/json' `
    -Body (@{ model = 'loveda_convnext_base'; tta = $false } | ConvertTo-Json)
if ($infer.patches_total -ne $img.patches_count) { Fail "patches_total 应等于 $($img.patches_count)，实际 $($infer.patches_total)" }
Ok "已入队 inference_count=$($infer.inference_ids.Count) patches_total=$($infer.patches_total)"

Section '第 5 步：轮询进度到 100%'
$deadline = (Get-Date).AddMinutes(5)
$lastPercent = -1
while ((Get-Date) -lt $deadline) {
    Start-Sleep -Milliseconds 800
    $p = Invoke-RestMethod -Method Get -Uri "$Base/tasks/$tid/progress" -Headers $H
    if ($p.percent -ne $lastPercent) { Write-Host "  progress=$($p.percent)% status=$($p.status)"; $lastPercent = $p.percent }
    if ($p.status -eq 'succeeded') { break }
    if ($p.status -eq 'failed') { Fail "推理失败：$($p.error)" }
}
if ($p.status -ne 'succeeded') { Fail "推理超时，最后状态 $($p.status) $($p.percent)%" }
Ok "进度 100%，状态 succeeded"

Section '第 6 步：AI 多边形已落库'
$coll = Invoke-RestMethod -Method Get -Uri "$Base/tasks/$tid/polygons" -Headers $H
if ($coll.features.Count -lt 5) { Fail "AI 结果太少：$($coll.features.Count) 个图斑" }
$v1 = $coll.version
$classes = ($coll.features | ForEach-Object { $_.properties.class_id } | Sort-Object -Unique) -join ','
Ok "版本 v$v1 共 $($coll.features.Count) 个图斑，类别 $classes"

Section '第 7 步：画一个新多边形（建筑）'
$box = @{ type = 'Polygon'; coordinates = @(@(@(117.10, 30.40), @(117.12, 30.40), @(117.12, 30.42), @(117.10, 30.42), @(117.10, 30.40))) }
$created = Invoke-RestMethod -Method Post -Uri "$Base/tasks/$tid/polygons" -Headers $H -ContentType 'application/json' `
    -Body (@{ base_version = $v1; class_id = 2; geometry = $box; reason = '手绘验收' } | ConvertTo-Json -Depth 10)
if ($created.version -ne $v1 + 1) { Fail "版本应递增到 $($v1+1)，实际 $($created.version)" }
$newId = $created.feature.id
Ok "新增图斑 $newId 版本 v$($created.version)"

Section '第 8 步：改类别（保留 confidence）'
$moved = Invoke-RestMethod -Method Patch -Uri "$Base/polygons/$newId" -Headers $H -ContentType 'application/json' `
    -Body (@{ base_version = $created.version; class_id = 4; reason = '改成水体' } | ConvertTo-Json)
if ($moved.feature.properties.class_id -ne 4) { Fail '类别没改成功' }
if ($moved.feature.properties.source -ne 'manual') { Fail "source 应为 manual，实际 $($moved.feature.properties.source)" }
Ok "类别改为 4，source=manual"

Section '第 9 步：删除刚才那个多边形'
$deleted = Invoke-RestMethod -Method Delete -Uri "$Base/polygons/$newId`?base_version=$($moved.version)&reason=误画" -Headers $H
if ($deleted.version -ne $moved.version + 1) { Fail '删除后版本没递增' }
Ok "删除成功，当前版本 v$($deleted.version)"

Section '第 10 步：统计'
$stats = Invoke-RestMethod -Method Get -Uri "$Base/tasks/$tid/stats" -Headers $H
if ($stats.items.Count -ne 7) { Fail "统计应固定 7 行，实际 $($stats.items.Count)" }
$ratio = ($stats.items | Measure-Object -Property ratio -Sum).Sum
Ok "统计 7 行，ratio 合计 $ratio，总面积 $([math]::Round($stats.total_area_m2,1)) m²"

Section '第 11 步：版本链'
$versions = Invoke-RestMethod -Method Get -Uri "$Base/tasks/$tid/versions" -Headers $H
$kinds = ($versions.items | ForEach-Object { $_.change_type }) -join ','
Ok "版本链 $($versions.items.Count) 条：$kinds"

Section '第 12 步：提交审核 → 通过'
$null = Invoke-RestMethod -Method Post -Uri "$Base/tasks/$tid/submit" -Headers $H -ContentType 'application/json' -Body (@{ comment = 'AI 结果已复核' } | ConvertTo-Json)
$rev = Invoke-RestMethod -Method Post -Uri "$Base/tasks/$tid/review" -Headers $H -ContentType 'application/json' -Body (@{ action = 'approve'; comment = '通过' } | ConvertTo-Json)
if ($rev.status -ne 'done') { Fail "审核通过后状态应为 done，实际 $($rev.status)" }
Ok "任务已 done"

Section '第 13 步：导出 GeoJSON'
$out = Join-Path $env:TEMP ("lailcs-e2e-" + $tid + ".geojson")
$resp = curl.exe -s -D - -o $out "$Base/tasks/$tid/export?format=geojson&crs=EPSG:4326" -H "Authorization: Bearer $($login.access_token)"
$cd = ($resp | Select-String -Pattern 'Content-Disposition:').Line
$gj = Get-Content $out -Raw | ConvertFrom-Json
if ($gj.features.Count -lt 1) { Fail '导出的 GeoJSON 没有要素' }
Ok "导出 $($gj.features.Count) 个要素，$($cd)"
Write-Host "  导出文件：$out"

Section '第 14 步：PDF 报告（中文不能是方块 + 地图截图）'
Add-Type -AssemblyName System.Drawing
$bmp = New-Object System.Drawing.Bitmap 40,24
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.Clear([System.Drawing.Color]::FromArgb(30,136,229))
$g.Dispose()
$ms = New-Object System.IO.MemoryStream
$bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
$bmp.Dispose()
$snap = [Convert]::ToBase64String($ms.ToArray())
$ms.Dispose()

$rep = Invoke-RestMethod -Method Post -Uri "$Base/tasks/$tid/report" -Headers $H -ContentType 'application/json' -Body (@{ version = $stats.version; map_snapshot = "data:image/png;base64,$snap" } | ConvertTo-Json)
if ($rep.status -ne 'ready') { Fail "报告应同步生成完成，实际 $($rep.status)" }
$pdf = Join-Path $env:TEMP ("lailcs-e2e-" + $tid + ".pdf")
$code = curl.exe -s -o $pdf -w '%{http_code}' "$Base/tasks/$tid/report/$($rep.id)?download=1" -H "Authorization: Bearer $($login.access_token)"
if ($code -ne '200') { Fail "下载报告应 200，实际 $code" }
$bytes = [System.IO.File]::ReadAllBytes($pdf)
$head = [System.Text.Encoding]::ASCII.GetString($bytes, 0, 5)
if ($head -ne '%PDF-') { Fail "下载内容不是 PDF：$head" }
$latin = [System.Text.Encoding]::GetEncoding(28591).GetString($bytes)
if ($latin -notmatch '/FontFile[23]') { Fail 'PDF 未内嵌字体，中文在阅读器里会是方块' }
if ($latin -notmatch '/Subtype\s*/Image') { Fail 'PDF 里没有地图截图' }
Ok "PDF 报告 $([math]::Round($bytes.Length/1KB,1)) KB：已内嵌中文字体、含地图截图"

Write-Host "`nE2E OK: 契约 §7 十三步闭环 + PDF 报告全部通过" -ForegroundColor Green
