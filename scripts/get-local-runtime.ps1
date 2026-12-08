$project = Split-Path -Parent $PSScriptRoot
$runtimeLink = Join-Path $project '.local-runtime'
if (Test-Path -LiteralPath $runtimeLink -PathType Container) {
    # Pass the ASCII target to PostgreSQL and to services that store file paths.
    $item = Get-Item -LiteralPath $runtimeLink -Force
    if ($item.LinkType -eq 'Junction') { return [string](@($item.Target)[0]) }
    return $item.FullName
}
return (Join-Path (Split-Path -Parent $project) 'tmp/software-course-runtime')
