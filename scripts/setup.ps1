# .env faylini yaratadi va maxfiy kalitlarni tasodifiy qiymatlar bilan to'ldiradi (Windows).
#   powershell -ExecutionPolicy Bypass -File scripts\setup.ps1          # localhost
#   powershell -ExecutionPolicy Bypass -File scripts\setup.ps1 -Lan     # LAN + HTTPS (Caddy)
param([switch]$Lan)

$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

if (Test-Path ".env") {
    Write-Host ".env allaqachon mavjud - o'zgartirilmadi."
    exit 0
}

function New-Secret([int]$len) {
    $chars = [char[]]'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789'
    -join (1..$len | ForEach-Object { $chars[(Get-Random -Maximum $chars.Length)] })
}

$content = Get-Content ".env.example" -Raw
$content = $content -replace '(?m)^JWT_SECRET=.*$', ("JWT_SECRET=" + (New-Secret 48))
$content = $content -replace '(?m)^LIVEKIT_API_SECRET=.*$', ("LIVEKIT_API_SECRET=" + (New-Secret 48))
$content = $content -replace '(?m)^MINIO_ROOT_PASSWORD=.*$', ("MINIO_ROOT_PASSWORD=" + (New-Secret 24))

$ip = (Get-NetIPAddress -AddressFamily IPv4 |
    Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' -and $_.PrefixOrigin -ne 'WellKnown' -and $_.InterfaceAlias -notmatch 'vEthernet|WSL|Docker|Loopback' } |
    Select-Object -First 1).IPAddress
if ($ip) {
    Write-Host "LAN IP: $ip"
    $content = $content -replace '(?m)^LIVEKIT_NODE_IP=.*$', "LIVEKIT_NODE_IP=$ip"
} else {
    Write-Host "DIQQAT: LAN IP aniqlanmadi - .env dagi LIVEKIT_NODE_IP ni qo'lda yozing."
}

if ($Lan) {
    $content = $content -replace '(?m)^LIVEKIT_PUBLIC_URL=.*$', "LIVEKIT_PUBLIC_URL=wss://${ip}:7443"
    $content = $content -replace '(?m)^S3_PUBLIC_ENDPOINT=.*$', "S3_PUBLIC_ENDPOINT=${ip}:9443"
    $content = $content -replace '(?m)^S3_PUBLIC_SECURE=.*$', "S3_PUBLIC_SECURE=true"
    $content = $content -replace '(?m)^PUBLIC_HOST=.*$', "PUBLIC_HOST=$ip"
    $content = $content -replace '(?m)^COOKIE_SECURE=.*$', "COOKIE_SECURE=true"
    $content = $content -replace '(?m)^CORS_ORIGINS=.*$', "CORS_ORIGINS=https://$ip,http://localhost:3000"
}

[System.IO.File]::WriteAllText((Join-Path $root ".env"), $content, (New-Object System.Text.UTF8Encoding $false))
Write-Host ".env yaratildi."
