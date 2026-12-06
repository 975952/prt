# Compile the reader's local Verre sources. Cargo embeds the resulting web UI.
[CmdletBinding()]
param([switch]$NodeHost)
$ErrorActionPreference = 'Stop'
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$web = Join-Path $root 'vendor/verre/apps/web'
& pnpm --dir $web install --frozen-lockfile
if ($LASTEXITCODE -ne 0) { throw 'Installing Verre web dependencies failed.' }
& pnpm --dir $web build
if ($LASTEXITCODE -ne 0) { throw 'Compiling the Verre reader UI failed.' }
if ($NodeHost) {
    & cargo build --manifest-path (Join-Path $root 'desktop/Cargo.toml') --release --locked -p prt-verre-host --features node
    if ($LASTEXITCODE -ne 0) { throw 'Building the Node development host failed.' }
}
