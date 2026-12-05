# Builds the pinned Verre runtime used by the bundled-verre Cargo feature.
[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
$revision = '453f46b2c653932c2a3c2674c502678113a21a32'
$output = Join-Path $PSScriptRoot '../desktop/target/verre-core'
$patch = Join-Path $PSScriptRoot 'verre-panel/composer.patch'
$bridge = Join-Path $PSScriptRoot 'verre-panel/prt-embed.ts'
$stamp = Join-Path $output 'build.json'
$exe = Join-Path $output 'verre.exe'
$inputs = "$revision/$((Get-FileHash $patch).Hash)/$((Get-FileHash $bridge).Hash)/$((Get-FileHash $PSCommandPath).Hash)"
if ((Test-Path -LiteralPath $stamp) -and (Test-Path -LiteralPath $exe)) {
    $prior = Get-Content -Raw -LiteralPath $stamp | ConvertFrom-Json
    if ($prior.inputs -ceq $inputs -and $prior.sha256 -ceq (Get-FileHash $exe).Hash) {
        Write-Host "Using verified Verre build $revision"
        return
    }
}
function Run([string]$File, [string[]]$Arguments) {
    & $File @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$File failed ($LASTEXITCODE)" }
}
$tempRoot = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\', '/')
$source = Join-Path $tempRoot ('prt-verre-' + [guid]::NewGuid().ToString('N'))
try {
    Run git @('init', '--quiet', $source)
    Run git @('-C', $source, 'fetch', '--depth', '1', 'https://github.com/EveningStudy/verre.git', $revision)
    Run git @('-C', $source, 'checkout', '--quiet', '--detach', 'FETCH_HEAD')
    if ((git -C $source rev-parse HEAD) -cne $revision) { throw 'Unexpected Verre source revision' }
    Copy-Item -LiteralPath $bridge -Destination (Join-Path $source 'apps/web/src')
    Run git @('-C', $source, 'apply', '--unidiff-zero', $patch)
    Push-Location $source
    try {
        Run pnpm @('--dir', 'apps/web', 'install', '--frozen-lockfile')
        Run pnpm @('--dir', 'apps/web', 'build')
        Run cargo @('+stable', 'build', '--locked', '--release', '--target-dir', (Join-Path $source 'target'), '-p', 'verre-cli', '--features', 'claude,codex,acp,antigravity-store')
    } finally { Pop-Location }
    [IO.Directory]::CreateDirectory($output) | Out-Null
    Copy-Item -LiteralPath (Join-Path $source 'target/release/verre.exe') -Destination $exe -Force
    $manifest = @{ inputs = $inputs; sha256 = (Get-FileHash $exe).Hash }
    [IO.File]::WriteAllText($stamp, ($manifest | ConvertTo-Json), [Text.UTF8Encoding]::new($false))
} finally {
    $resolved = [IO.Path]::GetFullPath($source)
    if ([IO.Path]::GetDirectoryName($resolved) -eq $tempRoot -and [IO.Path]::GetFileName($resolved) -match '^prt-verre-[a-f0-9]{32}$' -and (Test-Path -LiteralPath $resolved)) {
        # pnpm creates directory junctions. Node removes junctions without following them.
        & node -e "require('node:fs').rmSync(process.argv[1], {recursive:true,force:true,maxRetries:4})" $resolved
    }
}
