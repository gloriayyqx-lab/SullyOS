[CmdletBinding()]
param([string]$ProxyUrl = '')
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$folder = Join-Path $root 'public/sully/private-stickers'
New-Item -ItemType Directory -Path $folder -Force | Out-Null
$files = 'see.png','fight.png','w.png','night.png','an.png','sDN.png','wait.png','sorry.png'

function Test-Png([string]$Path) {
    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { return $false }
    $bytes = [IO.File]::ReadAllBytes($Path)
    if ($bytes.Length -lt 45 -or $bytes.Length -gt 16777216) { return $false }
    $signature = [BitConverter]::ToString($bytes, 0, 8)
    $end = [BitConverter]::ToString($bytes, $bytes.Length - 12, 12)
    if ($signature -ne '89-50-4E-47-0D-0A-1A-0A' -or $end -ne '00-00-00-00-49-45-4E-44-AE-42-60-82') { return $false }
    try {
        Add-Type -AssemblyName System.Drawing
        $stream = New-Object IO.MemoryStream(,$bytes)
        try {
            $image = [Drawing.Image]::FromStream($stream, $true, $true)
            try { return ($image.Width -gt 0 -and $image.Height -gt 0) }
            finally { $image.Dispose() }
        } finally { $stream.Dispose() }
    } catch { Write-Warning "PNG validation failed: $($_.Exception.Message)"; return $false }
}

foreach ($file in $files) {
    $target = Join-Path $folder $file
    if (Test-Png $target) { continue }
    $temporary = Join-Path $folder ($file + '.download')
    $sources = @(
        "https://raw.githubusercontent.com/qegj567-cloud/SullyOS-assets/main/bgm/SULLY/$file",
        "https://cdn.jsdelivr.net/gh/qegj567-cloud/SullyOS-assets@main/bgm/SULLY/$file"
    )
    $ok = $false
    foreach ($url in $sources) {
        $curlArgs = @('--fail', '--location', '--silent', '--show-error', '--connect-timeout', '10', '--max-time', '30', '--max-filesize', '16777216', '--output', $temporary)
        if ($ProxyUrl) { $curlArgs += @('--proxy', $ProxyUrl) }
        & curl.exe @curlArgs $url
        if ($LASTEXITCODE -eq 0 -and (Test-Png $temporary)) {
            Move-Item -LiteralPath $temporary -Destination $target -Force
            $ok = $true
            break
        }
        Write-Warning "Could not download a valid upstream sticker: $file (curl exit $LASTEXITCODE)"
    }
    if (Test-Path -LiteralPath $temporary) { Remove-Item -LiteralPath $temporary -Force }
    if (-not $ok) { throw "Missing original sticker $file. Enable the desktop proxy and pass -ProxyUrl, or put the original PNG into $folder and retry." }
}
Write-Host 'All eight private APK sticker files validated.'
