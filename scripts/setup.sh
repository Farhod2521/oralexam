#!/usr/bin/env sh
# .env faylini yaratadi va maxfiy kalitlarni tasodifiy qiymatlar bilan to'ldiradi.
#   ./scripts/setup.sh            — localhost uchun
#   ./scripts/setup.sh --lan      — LAN IP'ni aniqlab, HTTPS (Caddy) uchun sozlaydi
set -e
cd "$(dirname "$0")/.."

if [ -f .env ]; then
  echo ".env allaqachon mavjud — o'zgartirilmadi."
  exit 0
fi

rand() { head -c 48 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c "$1"; }

cp .env.example .env
sed -i.bak \
  -e "s|^JWT_SECRET=.*|JWT_SECRET=$(rand 48)|" \
  -e "s|^LIVEKIT_API_SECRET=.*|LIVEKIT_API_SECRET=$(rand 48)|" \
  -e "s|^MINIO_ROOT_PASSWORD=.*|MINIO_ROOT_PASSWORD=$(rand 24)|" \
  .env

if [ "$1" = "--lan" ]; then
  IP=$(hostname -I 2>/dev/null | awk '{print $1}')
  [ -z "$IP" ] && IP=$(ipconfig getifaddr en0 2>/dev/null || true)
  echo "LAN IP: $IP"
  sed -i.bak \
    -e "s|^LIVEKIT_NODE_IP=.*|LIVEKIT_NODE_IP=$IP|" \
    -e "s|^LIVEKIT_PUBLIC_URL=.*|LIVEKIT_PUBLIC_URL=wss://$IP:7443|" \
    -e "s|^S3_PUBLIC_ENDPOINT=.*|S3_PUBLIC_ENDPOINT=$IP:9443|" \
    -e "s|^S3_PUBLIC_SECURE=.*|S3_PUBLIC_SECURE=true|" \
    -e "s|^PUBLIC_HOST=.*|PUBLIC_HOST=$IP|" \
    -e "s|^COOKIE_SECURE=.*|COOKIE_SECURE=true|" \
    -e "s|^CORS_ORIGINS=.*|CORS_ORIGINS=https://$IP,http://localhost:3000|" \
    .env
fi
rm -f .env.bak
echo ".env yaratildi."
