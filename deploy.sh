#!/usr/bin/env bash
# ============================================================================
# OralExam — serverga to'liq o'rnatish (Ubuntu/Debian):
#
#   git clone https://github.com/Farhod2521/oralexam.git && cd oralexam
#   cp /yo'l/.env.production .env        # yoki .env bo'lmasa skript o'zi yaratadi
#   sudo bash deploy.sh
#
# Skript (qayta ishga tushirish xavfsiz — yangilash uchun ham shu buyruq):
#   1. Docker, nginx, certbot o'rnatilmagan bo'lsa — o'rnatadi
#   2. .env dagi bo'sh portlarni serverdagi BO'SH portlar bilan to'ldiradi
#      (boshqa loyihalar band qilgan portlarga tegmaydi), server IP'sini aniqlaydi
#   3. Docker konteynerlarini yig'ib ishga tushiradi (docker-compose.prod.yml)
#   4. nginx'ga ikkala domen uchun sayt qo'shadi, Let's Encrypt SSL oladi
#      (avtomatik yangilanadi), firewall'da LiveKit media portlarini ochadi
#
# Parametrlar:  --pull  (avval git pull)   --no-ssl  (sertifikatsiz, faqat sinov)
# ============================================================================
set -euo pipefail

cd "$(dirname "$(readlink -f "$0")")"
ROOT="$(pwd)"
COMPOSE=(docker compose -f docker-compose.prod.yml --env-file .env)
NGINX_SITE_NAME="oralexam"
ACME_ROOT="/var/www/certbot"

PULL=0
SSL=1
for a in "$@"; do
  case "$a" in
    --pull) PULL=1 ;;
    --no-ssl) SSL=0 ;;
    *) echo "Noma'lum parametr: $a"; exit 1 ;;
  esac
done

c_ok() { printf "\033[32m✔ %s\033[0m\n" "$*"; }
c_info() { printf "\033[36m➜ %s\033[0m\n" "$*"; }
c_warn() { printf "\033[33m! %s\033[0m\n" "$*"; }
die() { printf "\033[31m✘ %s\033[0m\n" "$*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || die "Root huquqi kerak:  sudo bash deploy.sh"
command -v apt-get >/dev/null || die "Bu skript Ubuntu/Debian uchun (apt-get topilmadi)."

# ---------------------------------------------------------------- .env
env_get() {
  local v
  v="$(grep -E "^$1=" .env 2>/dev/null | tail -n1 | cut -d= -f2-)" || true
  v="${v%\"}"; v="${v#\"}"
  printf '%s' "$v"
}
env_set() {
  local k="$1" v="$2"
  if grep -qE "^$k=" .env; then
    # qiymatda | bo'lmaydi (kalitlar alfanumerik)
    sed -i "s|^$k=.*|$k=$v|" .env
  else
    echo "$k=$v" >> .env
  fi
}
rand() { tr -dc 'A-Za-z0-9' </dev/urandom | head -c "${1:-40}"; }

if [ ! -f .env ]; then
  [ -f .env.production.example ] || die ".env.production.example topilmadi"
  cp .env.production.example .env
  c_info ".env yaratildi (.env.production.example asosida)"
fi
# Bo'sh maxfiy kalitlarni tasodifiy qiymat bilan to'ldiramiz
for k in POSTGRES_PASSWORD JWT_SECRET MINIO_ROOT_PASSWORD LIVEKIT_API_SECRET; do
  [ -n "$(env_get $k)" ] || env_set "$k" "$(rand 48)"
done
[ -n "$(env_get LIVEKIT_API_KEY)" ] || env_set LIVEKIT_API_KEY "API$(rand 12)"
if [ -z "$(env_get SEED_ADMIN_PASSWORD)" ]; then
  env_set SEED_ADMIN_PASSWORD "$(rand 14)"
  c_warn "SEED_ADMIN_PASSWORD bo'sh edi — tasodifiy parol yozildi (.env ga qarang)"
fi
chmod 600 .env

FRONTEND_DOMAIN="$(env_get FRONTEND_DOMAIN)"
API_DOMAIN="$(env_get API_DOMAIN)"
[ -n "$FRONTEND_DOMAIN" ] && [ -n "$API_DOMAIN" ] || die ".env da FRONTEND_DOMAIN va API_DOMAIN bo'lishi kerak"
[ -n "$(env_get SEED_ADMIN_PHONE)" ] || die ".env da SEED_ADMIN_PHONE (admin telefon raqami) bo'lishi kerak"

# ---------------------------------------------------------------- git pull
if [ "$PULL" = 1 ]; then
  c_info "git pull..."
  git pull --ff-only
fi

# ---------------------------------------------------------------- paketlar
export DEBIAN_FRONTEND=noninteractive
need_apt=()
command -v curl >/dev/null || need_apt+=(curl)
command -v ss >/dev/null || need_apt+=(iproute2)
command -v nginx >/dev/null || need_apt+=(nginx)
command -v certbot >/dev/null || need_apt+=(certbot)
command -v dig >/dev/null || need_apt+=(dnsutils)
if [ ${#need_apt[@]} -gt 0 ]; then
  c_info "O'rnatilmoqda: ${need_apt[*]}"
  apt-get update -qq
  apt-get install -y -qq "${need_apt[@]}"
fi
if ! command -v docker >/dev/null; then
  c_info "Docker o'rnatilmoqda (get.docker.com)..."
  curl -fsSL https://get.docker.com | sh
fi
docker compose version >/dev/null 2>&1 || { apt-get install -y -qq docker-compose-plugin || die "docker compose plagini o'rnatilmadi"; }
systemctl enable --now docker >/dev/null 2>&1 || true
systemctl enable --now nginx >/dev/null 2>&1 || true
c_ok "Docker, nginx, certbot tayyor"

# ---------------------------------------------------------------- bo'sh portlar
# .env da allaqachon yozilgan port qayta tanlanmaydi (qayta deploy'da o'z konteynerlarimiz band qilgan bo'ladi)
USED_TCP="$(ss -Htln | awk '{print $4}' | grep -oE '[0-9]+$' | sort -un)" || true
USED_UDP="$(ss -Hunl | awk '{print $4}' | grep -oE '[0-9]+$' | sort -un)" || true
port_free() { # $1 port, $2 tcp|udp
  local list; [ "$2" = udp ] && list="$USED_UDP" || list="$USED_TCP"
  ! grep -qx "$1" <<<"$list"
}
pick_port() { # KEY start proto
  local k="$1" p="$2" proto="${3:-tcp}" cur
  cur="$(env_get "$k")"
  if [ -n "$cur" ]; then echo "  $k=$cur (.env dan)"; return; fi
  while ! port_free "$p" "$proto" || grep -qx "$p" <<<"$PICKED"; do p=$((p + 1)); done
  env_set "$k" "$p"; PICKED+=$'\n'"$p"
  echo "  $k=$p (bo'sh port tanlandi)"
}
PICKED=""
c_info "Portlar:"
pick_port FRONTEND_PORT 13100
pick_port BACKEND_PORT 18100
pick_port MINIO_PORT 19100
pick_port LIVEKIT_HTTP_PORT 17880
pick_port LIVEKIT_TCP_PORT 17881
if [ -z "$(env_get LIVEKIT_UDP_START)" ]; then
  start=50100
  while :; do
    end=$((start + 100)); ok=1
    for ((p = start; p <= end; p++)); do port_free "$p" udp || { ok=0; break; }; done
    [ "$ok" = 1 ] && break
    start=$((start + 200))
  done
  env_set LIVEKIT_UDP_START "$start"; env_set LIVEKIT_UDP_END "$end"
  echo "  LIVEKIT_UDP=$start-$end/udp (bo'sh diapazon tanlandi)"
else
  echo "  LIVEKIT_UDP=$(env_get LIVEKIT_UDP_START)-$(env_get LIVEKIT_UDP_END)/udp (.env dan)"
fi

# ---------------------------------------------------------------- server IP
if [ -z "$(env_get LIVEKIT_NODE_IP)" ]; then
  ip="$(curl -fsS4 --max-time 8 https://api.ipify.org || curl -fsS4 --max-time 8 https://ifconfig.me || true)"
  [ -n "$ip" ] || ip="$(hostname -I | awk '{print $1}')"
  env_set LIVEKIT_NODE_IP "$ip"
  c_ok "Server ochiq IP: $ip"
fi
NODE_IP="$(env_get LIVEKIT_NODE_IP)"

for d in "$FRONTEND_DOMAIN" "$API_DOMAIN"; do
  r="$(dig +short A "$d" | tail -n1 || true)"
  if [ "$r" != "$NODE_IP" ]; then
    [ -n "$r" ] || r="topilmadi"
    c_warn "DNS: $d -> $r (kutilgan: $NODE_IP). A yozuvini shu IP ga yo'naltiring, aks holda SSL olinmaydi."
  else
    c_ok "DNS: $d -> $r"
  fi
done

# ---------------------------------------------------------------- docker
c_info "Konteynerlar yig'ilmoqda va ishga tushirilmoqda (birinchi marta 5–15 daqiqa)..."
"${COMPOSE[@]}" up -d --build --remove-orphans
c_info "Backend tayyor bo'lishi kutilmoqda..."
BACKEND_PORT="$(env_get BACKEND_PORT)"
for i in $(seq 1 90); do
  curl -fsS "http://127.0.0.1:$BACKEND_PORT/api/health" >/dev/null 2>&1 && break
  sleep 2
  [ "$i" = 90 ] && die "Backend ishga tushmadi:  docker compose -f docker-compose.prod.yml logs backend"
done
c_ok "Konteynerlar ishlayapti"

# ---------------------------------------------------------------- nginx
if [ -d /etc/nginx/sites-available ]; then
  NGINX_CONF="/etc/nginx/sites-available/$NGINX_SITE_NAME.conf"
  NGINX_LINK="/etc/nginx/sites-enabled/$NGINX_SITE_NAME.conf"
else
  NGINX_CONF="/etc/nginx/conf.d/$NGINX_SITE_NAME.conf"
  NGINX_LINK=""
fi
mkdir -p "$ACME_ROOT"
CERT_NAME="$NGINX_SITE_NAME"
CERT_DIR="/etc/letsencrypt/live/$CERT_NAME"

FRONTEND_PORT="$(env_get FRONTEND_PORT)"
MINIO_PORT="$(env_get MINIO_PORT)"
LIVEKIT_HTTP_PORT="$(env_get LIVEKIT_HTTP_PORT)"
S3_BUCKET="$(env_get S3_BUCKET)"; S3_BUCKET="${S3_BUCKET:-oralexam}"

# IPv6 o'chirilgan serverlarda "[::]" qatori nginx'ni buzadi
if [ -f /proc/net/if_inet6 ]; then L6_80="listen [::]:80;"; L6_443="listen [::]:443 ssl http2;"; else L6_80=""; L6_443=""; fi

write_http_only() {
  cat >"$NGINX_CONF" <<EOF
# OralExam — vaqtinchalik (SSL olinguncha). deploy.sh yaratgan.
server {
    listen 80;
    $L6_80
    server_name $FRONTEND_DOMAIN $API_DOMAIN;
    location /.well-known/acme-challenge/ { root $ACME_ROOT; }
    location / { return 503 "OralExam: SSL sozlanmoqda"; }
}
EOF
}

proxy_common='proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;'

write_full() {
  local listen_ssl ssl_lines scheme_redirect
  if [ "$SSL" = 1 ]; then
    listen_ssl="listen 443 ssl http2;
    $L6_443"
    ssl_lines="ssl_certificate $CERT_DIR/fullchain.pem;
    ssl_certificate_key $CERT_DIR/privkey.pem;
    ssl_protocols TLSv1.2 TLSv1.3;
    ssl_session_cache shared:oralexam_ssl:10m;
    ssl_session_timeout 1d;"
    scheme_redirect='location / { return 301 https://$host$request_uri; }'
  else
    listen_ssl="listen 80;
    $L6_80"
    ssl_lines=""
    scheme_redirect=""
  fi
  cat >"$NGINX_CONF" <<EOF
# OralExam — deploy.sh yaratgan (qo'lda o'zgartirsangiz, keyingi deploy ustidan yozadi)
map \$http_upgrade \$oralexam_connection_upgrade {
    default upgrade;
    ''      close;
}
EOF
  if [ "$SSL" = 1 ]; then
    cat >>"$NGINX_CONF" <<EOF

server {
    listen 80;
    $L6_80
    server_name $FRONTEND_DOMAIN $API_DOMAIN;
    location /.well-known/acme-challenge/ { root $ACME_ROOT; }
    $scheme_redirect
}
EOF
  fi
  cat >>"$NGINX_CONF" <<EOF

# ---------------- Frontend: $FRONTEND_DOMAIN
server {
    $listen_ssl
    server_name $FRONTEND_DOMAIN;
    $ssl_lines
    client_max_body_size 25m;

    location /api/ {
        proxy_pass http://127.0.0.1:$BACKEND_PORT;
        $proxy_common
        proxy_read_timeout 120s;
    }
    location /_next/static/ {
        proxy_pass http://127.0.0.1:$FRONTEND_PORT;
        $proxy_common
        expires 30d;
        add_header Cache-Control "public, immutable";
    }
    location / {
        proxy_pass http://127.0.0.1:$FRONTEND_PORT;
        $proxy_common
        proxy_set_header Upgrade \$http_upgrade;
        proxy_set_header Connection \$oralexam_connection_upgrade;
        # sahifalar keshlanmasin — yangi versiya darhol ko'rinsin
        add_header Cache-Control "no-cache, must-revalidate" always;
    }
}

# ---------------- Backend: $API_DOMAIN  (API, LiveKit signal, yozuvlar/MinIO)
server {
    $listen_ssl
    server_name $API_DOMAIN;
    $ssl_lines
    client_max_body_size 25m;

    location = / { return 302 /api/docs; }

    location /api/ {
        proxy_pass http://127.0.0.1:$BACKEND_PORT;
        $proxy_common
        proxy_read_timeout 120s;
    }

    # LiveKit signal: wss://$API_DOMAIN/livekit
    location /livekit/ {
        proxy_pass http://127.0.0.1:$LIVEKIT_HTTP_PORT/;
        proxy_http_version 1.1;
        proxy_set_header Upgrade \$http_upgrade;
        proxy_set_header Connection \$oralexam_connection_upgrade;
        proxy_set_header Host \$host;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
        proxy_buffering off;
    }

    # MinIO presigned URL'lar (yozuvlar, suratlar): https://$API_DOMAIN/$S3_BUCKET/...
    # Host o'zgarmasligi shart — imzo shunga bog'langan
    location /$S3_BUCKET/ {
        proxy_pass http://127.0.0.1:$MINIO_PORT;
        proxy_http_version 1.1;
        proxy_set_header Host \$http_host;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_buffering off;
        proxy_request_buffering off;
        client_max_body_size 0;
        proxy_read_timeout 600s;
    }
}
EOF
}

enable_site() {
  if [ -n "$NGINX_LINK" ]; then ln -sf "$NGINX_CONF" "$NGINX_LINK"; fi
  nginx -t 2>&1 | tail -n 3
  nginx -t >/dev/null 2>&1 || die "nginx konfiguratsiyasida xato: $NGINX_CONF"
  systemctl reload nginx
}

if [ "$SSL" = 1 ] && [ ! -f "$CERT_DIR/fullchain.pem" ]; then
  c_info "nginx: SSL olish uchun vaqtinchalik sayt..."
  write_http_only
  enable_site
  EMAIL="$(env_get CERTBOT_EMAIL)"
  if [ -n "$EMAIL" ]; then email_args=(--email "$EMAIL"); else email_args=(--register-unsafely-without-email); fi
  c_info "Let's Encrypt sertifikati olinmoqda: $FRONTEND_DOMAIN, $API_DOMAIN"
  certbot certonly --webroot -w "$ACME_ROOT" --cert-name "$CERT_NAME" \
    -d "$FRONTEND_DOMAIN" -d "$API_DOMAIN" "${email_args[@]}" \
    --agree-tos --non-interactive --deploy-hook "systemctl reload nginx" \
    || die "SSL olinmadi. DNS A yozuvlari $NODE_IP ga yo'naltirilganini va 80-port ochiqligini tekshiring."
  c_ok "SSL sertifikati olindi (avtomatik yangilanadi)"
fi

c_info "nginx: to'liq konfiguratsiya..."
write_full
enable_site
c_ok "nginx sozlandi: $NGINX_CONF"

# ---------------------------------------------------------------- firewall
LK_TCP="$(env_get LIVEKIT_TCP_PORT)"; LK_U1="$(env_get LIVEKIT_UDP_START)"; LK_U2="$(env_get LIVEKIT_UDP_END)"
if command -v ufw >/dev/null && ufw status | grep -q "Status: active"; then
  ufw allow 80/tcp >/dev/null; ufw allow 443/tcp >/dev/null
  ufw allow "$LK_TCP/tcp" >/dev/null; ufw allow "$LK_U1:$LK_U2/udp" >/dev/null
  c_ok "ufw: 80, 443, $LK_TCP/tcp, $LK_U1-$LK_U2/udp ochildi"
fi

# ---------------------------------------------------------------- tekshiruv
scheme=https; [ "$SSL" = 1 ] || scheme=http
sleep 2
port=443; [ "$SSL" = 1 ] || port=80
code_f="$(curl -sk -o /dev/null -w '%{http_code}' --resolve "$FRONTEND_DOMAIN:$port:127.0.0.1" "$scheme://$FRONTEND_DOMAIN/login" || true)"
code_a="$(curl -sk -o /dev/null -w '%{http_code}' --resolve "$API_DOMAIN:$port:127.0.0.1" "$scheme://$API_DOMAIN/api/health" || true)"

echo
echo "================================================================"
c_ok "OralExam ishga tushdi"
echo "  Sayt:        $scheme://$FRONTEND_DOMAIN        (tekshiruv: $code_f)"
echo "  API:         $scheme://$API_DOMAIN/api/docs   (health: $code_a)"
echo "  LiveKit:     wss://$API_DOMAIN/livekit"
echo
echo "  Admin:       telefon $(env_get SEED_ADMIN_PHONE)  /  parol: .env dagi SEED_ADMIN_PASSWORD"
echo "               (birinchi ishga tushirishda yaratiladi; o'qituvchi va o'quvchilar admin panelda qo'shiladi)"
echo
echo "  Tashqaridan ochiq bo'lishi kerak (provayder/cloud firewall'da ham):"
echo "     80/tcp, 443/tcp, $LK_TCP/tcp, $LK_U1-$LK_U2/udp"
echo
echo "  Yangilash:   cd $ROOT && sudo bash deploy.sh --pull"
echo "  Loglar:      docker compose -f docker-compose.prod.yml logs -f backend"
echo "================================================================"
