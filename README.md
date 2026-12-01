# OnlineExam — jonli og'zaki imtihon tizimi

O'qituvchi va o'quvchi brauzer orqali video-suhbatga kirishadi. Butun suhbat yozib olinadi:
ikkala tomon bitta composite videoda, o'quvchi kamerasi esa alohida faylda. Suhbat davomida
o'quvchining qarash yo'nalishi va ko'z harakatlari **o'quvchining o'z brauzerida** tahlil qilinadi.
Ogohlantirishlar o'quvchiga ham, o'qituvchiga ham real vaqtda ko'rinadi va loglanadi.

**Faqat sayt.** Hech narsa o'rnatilmaydi. Kompyuterdagi Google Chrome yoki Microsoft Edge kerak.

---

## Arxitektura

```
 O'quvchi brauzeri                                   O'qituvchi brauzeri
 ┌───────────────────────────────┐                   ┌──────────────────────────┐
 │ Next.js UI                    │  data channel     │ Next.js UI               │
 │  └ Web Worker:                ├────────┐ ┌────────┤  hodisalar lentasi,      │
 │     MediaPipe FaceLandmarker  │        │ │        │  shubha balli, ramka     │
 │     + COCO-SSD (telefon)      │        ▼ ▼        │                          │
 └──────┬───────────────┬────────┘    LiveKit SFU ◄──┴──────┬───────────────────┘
        │REST (JWT)     └──────────────►   │  webhook       │REST
        ▼                                  ▼                ▼
   ┌────────────────────── FastAPI ◄───────┘ ── start/stop egress ──┐
   └──┬──────────┬──────────┬────────────┐                          ▼
  Postgres     Redis      MinIO (S3) ◄──── LiveKit Egress (composite + o'quvchi kamerasi)
               │  ▲
               ▼  │  arq worker: Egress qayta urinish, saqlash muddati (cron)
```

| Qism | Texnologiya |
|---|---|
| Video-suhbat | LiveKit (self-hosted SFU), `livekit-client`, `@livekit/components-react` |
| Yozib olish | LiveKit Egress: RoomComposite (720p, grid) + TrackComposite (o'quvchi kamerasi va ovozi, 480p), to'g'ridan-to'g'ri MinIO'ga |
| Backend | FastAPI, SQLAlchemy 2 (async), Alembic, Pydantic v2, `livekit-api`, arq |
| Frontend | Next.js 15 (App Router), TypeScript, Tailwind |
| Ko'z nazorati | MediaPipe Tasks Vision Face Landmarker (iris, blendshapes, transformatsiya matritsasi) va TensorFlow.js COCO-SSD, Web Worker ichida |
| Saqlash | PostgreSQL, MinIO, Redis |

## Papkalar

```
backend/            FastAPI ilova, Alembic migratsiyalar, seed, pytest
  app/api/          auth, student, teacher, admin, webhooks
  app/services/     livekit_service, sessions, scoring, storage, credentials, excel_io
  app/worker/       arq: retry_egress, retention_cleanup
frontend/
  src/app/          login, student/*, teacher/*, admin/*
  src/proctoring/   worker, gaze, calibration, rules, engine, reporter
  src/i18n/uz.ts    BARCHA interfeys matnlari
  public/illustrations/login-hero.webp   login rasmi (almashtirish mumkin)
infra/caddy/        HTTPS (LAN yoki domen)
scripts/            setup.ps1 / setup.sh, e2e_smoke.py
```

---

## O'rnatish (lokal, Windows / Linux / macOS)

Kerak: **Docker Desktop** (yoki Docker Engine + Compose v2). Kamida 4 CPU va 8 GB RAM.

```powershell
# 1) .env yaratish: kalitlar va LAN IP avtomatik yoziladi
powershell -ExecutionPolicy Bypass -File scripts\setup.ps1     # Windows
./scripts/setup.sh                                              # Linux/macOS

# 2) Ishga tushirish
docker compose up -d --build
```

Birinchi yig'ish 5–10 daqiqa davom etadi: Egress image ~2 GB, MediaPipe/COCO-SSD modellari ham yuklanadi.

| Manzil | Nima |
|---|---|
| http://localhost:3000 | Sayt |
| http://localhost:8000/api/docs | API hujjati (Swagger) |
| http://localhost:9001 | MinIO konsoli |

### Seed ma'lumotlar

Tizimga **login va parol** bilan kiriladi. Telefon raqami kiritilgan foydalanuvchi login o'rniga
raqamini ham yozishi mumkin (telefon ixtiyoriy).

| Rol | Login | Parol |
|---|---|---|
| Admin | `admin` (`.env` dagi `SEED_ADMIN_USERNAME`) | `admin123` |
| O'qituvchi | `teacher1`, `teacher2` | `teacher123` |
| O'quvchi | `student01` … `student10` | `student123` |

Seed 3 ta namuna seans yaratadi. Birinchisi hozirdan 5 daqiqa keyinga belgilanadi, unga darhol kirish mumkin.
**Production'da admin parolini darhol o'zgartiring** (`.env` dagi `SEED_ADMIN_PASSWORD`).

### Muhim: `LIVEKIT_NODE_IP`

LiveKit media (UDP) uchun o'z IP manzilini e'lon qiladi. U **127.0.0.1 bo'lmasligi kerak**:
Egress ichidagi Chrome loopback manzilga ulana olmaydi, natijada composite yozuv
"Start signal not received" xatosi bilan to'xtaydi. Setup skripti LAN IP'ni o'zi yozadi.
Kompyuter IP'si o'zgarsa (DHCP), qiymatni `.env` da yangilang va qayta ishga tushiring:

```
docker compose up -d livekit egress
```

Windows Hyper-V ba'zi UDP portlarni band qiladi. Ularni ko'rish uchun:
`netsh int ipv4 show excludedportrange protocol=udp`. Diapazon to'qnashsa, `LIVEKIT_UDP_START/END` ni o'zgartiring.

### Lokal dev (hot reload)

```bash
docker compose up -d postgres redis minio livekit egress
cd backend  && pip install -r requirements-dev.txt && alembic upgrade head && python -m scripts.seed && uvicorn app.main:app --reload
cd frontend && npm install && npm run models && npm run dev
```

Lokal dev'da backend `.env` ni o'qiydi. Unda hostlarni `localhost` ga almashtiring:
`DATABASE_URL=postgresql+asyncpg://oralexam:oralexam@localhost:15432/oralexam`,
`REDIS_URL=redis://localhost:16379/0`, `LIVEKIT_URL=http://localhost:7880`, `S3_ENDPOINT=localhost:9000`.
LiveKit webhook'lari `http://backend:8000` ga ketadi. Lokal uvicorn uchun `docker-compose.yml` dagi
webhook URL'ni `http://host.docker.internal:8000/...` qiling.

Docker'siz faqat LiveKit kerak bo'lsa: `livekit-server --config infra/livekit/livekit.dev.yaml`.

---

## LAN orqali sinash (boshqa kompyuterlardan)

Kamera va WebRTC uchun brauzer **HTTPS** talab qiladi (`localhost` bundan mustasno).

```powershell
powershell -ExecutionPolicy Bypass -File scripts\setup.ps1 -Lan   # yangi .env uchun
docker compose --profile https up -d --build
```

- Sayt: `https://<LAN-IP>`
- Caddy self-signed (`tls internal`) sertifikat beradi. Har bir kompyuterda avval
  `https://<LAN-IP>`, `https://<LAN-IP>:7443` va `https://<LAN-IP>:9443` ni ochib, ogohlantirishni qabul qiling.
  Yoki Caddy root sertifikatini o'rnating: `docker compose cp caddy:/data/caddy/pki/authorities/local/root.crt .`
- Windows Firewall'da ochiq bo'lishi kerak: TCP 443, 7443, 9443, 7881 va UDP 52000–52100.

**Mavjud `.env` ni LAN'ga o'tkazish** (kalitlarni qayta yaratmasdan) — quyidagi qatorlarni o'zgartiring
(`192.168.1.10` o'rniga kompyuteringiz IP'si, `ipconfig` da ko'rinadi):

```env
LIVEKIT_NODE_IP=192.168.1.10
LIVEKIT_PUBLIC_URL=wss://192.168.1.10:7443
S3_PUBLIC_ENDPOINT=192.168.1.10:9443
S3_PUBLIC_SECURE=true
PUBLIC_HOST=192.168.1.10
COOKIE_SECURE=true
CORS_ORIGINS=https://192.168.1.10,http://localhost:3000
```

**Telefonlardan sinash** (kompyuter bilan bitta Wi-Fi'da):

1. Telefonda ketma-ket oching va har birida xavfsizlik ogohlantirishini qabul qiling
   (Chrome: "Qo'shimcha" → "Davom etish"):
   `https://<LAN-IP>:7443` (LiveKit), `https://<LAN-IP>:9443` (fayllar), keyin `https://<LAN-IP>` (sayt).
   7443/9443 sahifalari bo'sh yoki xato ko'rinishi normal — muhimi sertifikat qabul qilinadi.
2. **iPhone (Safari)** WebSocket uchun bir martalik istisnoni hisobga olmaydi — root sertifikatni o'rnating:
   `docker compose cp caddy:/data/caddy/pki/authorities/local/root.crt .` → faylni telefonga yuboring →
   Sozlamalar → "Profil yuklandi" → O'rnatish → Umumiy → Haqida → Sertifikat ishonchi → yoqing.
3. Mikrofon/kamera ruxsatini bering. Kompyuterdan ham `https://<LAN-IP>` orqali kiring
   (`localhost:3000` da `COOKIE_SECURE=true` sababli sessiya yangilanmasligi mumkin).

---

## Serverga deploy — bitta buyruq (exam.tmsiti.uz / api-exam.tmsiti.uz)

Ko'p loyihali server uchun: 80/443 ni server **nginx**'i ishlatadi, Docker konteynerlari faqat
`127.0.0.1` dagi **bo'sh portlarda** turadi (skript o'zi tanlaydi), SSL — Let's Encrypt (avtomatik yangilanadi).

| Domen | Nima |
|---|---|
| `https://exam.tmsiti.uz` | Sayt (frontend), `/api` → backend |
| `https://api-exam.tmsiti.uz` | Backend API (`/api`, hujjat: `/api/docs`), LiveKit signal (`/livekit`), yozuvlar (`/oralexam/...`) |

**Oldindan:** ikkala domenning DNS **A** yozuvi server IP'siga yo'naltirilgan bo'lsin; server Ubuntu/Debian.

```bash
git clone https://github.com/Farhod2521/oralexam.git
cd oralexam
cp /qayerdadir/.env.production .env      # kompyuterdagi .env.production faylini serverga ko'chiring
sudo bash deploy.sh
```

`deploy.sh`:
1. Docker, nginx, certbot o'rnatilmagan bo'lsa — o'rnatadi;
2. `.env` dagi bo'sh portlarni serverdagi **bo'sh** portlar bilan to'ldiradi (boshqa loyihalarga tegmaydi), server IP'sini aniqlaydi;
3. konteynerlarni yig'ib ishga tushiradi (`docker-compose.prod.yml`);
4. nginx'ga `/etc/nginx/sites-available/oralexam.conf` qo'shadi va SSL oladi;
5. `ufw` yoqilgan bo'lsa — LiveKit media portlarini ochadi;
6. oxirida manzillar, ochilishi kerak bo'lgan portlar va admin ma'lumotini chiqaradi.

**Admin** `.env` dagi `SEED_ADMIN_USERNAME` / `SEED_ADMIN_PASSWORD` (login `admin`) bilan birinchi ishga tushirishda yaratiladi.
Production'da namunaviy o'qituvchi/o'quvchilar yaratilmaydi (`SEED_DEMO=false`) — ularni admin panelda
qo'shasiz ("Foydalanuvchilar" → "Yangi foydalanuvchi" yoki Excel import).

**Tashqaridan ochiq bo'lishi kerak** (cloud provayder firewall'ida ham): `80/tcp`, `443/tcp`,
`LIVEKIT_TCP_PORT/tcp` va `LIVEKIT_UDP_START–LIVEKIT_UDP_END/udp` (aniq qiymatlarni skript oxirida yozadi).

**Yangilash** (GitHub'dagi yangi versiya): `cd oralexam && sudo bash deploy.sh --pull`

### Oraliq nazorat biletlari

Biletlar Word fayldan yuklanadi (fayl GitHub'ga **yuklanmaydi** — repo ochiq):
guruh nomi → `1-BILET` → `1. Savol...`; `Zaxira biletlar` bo'limi barcha guruhlarga ko'rinadi.

- Admin panel: **Biletlar** → "Word fayldan yuklash".
- Yoki serverda:
  ```bash
  docker compose -f docker-compose.prod.yml cp "savollar.docx" backend:/tmp/savollar.docx
  docker compose -f docker-compose.prod.yml exec backend python -m scripts.import_tickets /tmp/savollar.docx
  ```
Qayta yuklansa — guruh+raqam bo'yicha yangilanadi. Faylda yangi guruh bo'lsa, u yaratiladi.

O'quvchi suhbatga kirishdan oldin **o'z guruhining bilet raqamini** tanlaydi (yozma ishni shu bilet bo'yicha
yozgan). Bilet savollari suhbat savollariga aylanadi: o'quvchi ekranida (kompyuterda o'ng panel, telefonda pastki
panel) va o'qituvchi sahifasida ko'rinib turadi. O'qituvchi "Savol berildi" ni bosganda o'quvchida shu savol
ajralib turadi. O'qituvchi suhbat davomida biletni almashtira oladi; o'quvchi — faqat suhbat boshlanguncha.

**BIAo‘-26 guruhini qo'shish** (17 o'quvchi + o'qituvchi, `backend/scripts/add_biao26.py`):
```bash
docker compose -f docker-compose.prod.yml exec backend python -m scripts.add_biao26
docker compose -f docker-compose.prod.yml cp backend:/tmp/biao26_logins.xlsx .   # login/parollar Excel'da
```
O'quvchi logini: familiya va ism bosh harflari + `202612` + tartib raqami (Abidjanova Shohida → `ASH-2026121`),
paroli — 6 xonali son (faqat yaratilganda chiqariladi). O'qituvchi: `kuchkarov` / `12345678`.

**BIAo'-26 o'quvchilarini bugungi suhbatlarga qo'yish:**
```bash
docker compose -f docker-compose.prod.yml exec backend   python -m scripts.schedule_biao26_today
```
Default: birinchi suhbat hozirdan 10 daqiqa keyin, har biri 20 daqiqadan. Masalan, aniq 09:00 dan
15 daqiqalik suhbatlar:
```bash
docker compose -f docker-compose.prod.yml exec backend   python -m scripts.schedule_biao26_today --start 09:00 --duration 15
```
Skript qayta ishga tushirilsa, shu o'quvchiga bugungi mavjud suhbat bo'lsa, takror yaratmaydi.

**BIAo'-26 ni Word fayl bilan to'liq qayta boshlash** (faqat BIAo'-26 guruhi, uning o'quvchilari,
biletlar va suhbatlarini o'chiradi; boshqa guruhlarga tegmaydi):
```bash
docker compose -f docker-compose.prod.yml cp "savollar.docx" backend:/tmp/savollar.docx
docker compose -f docker-compose.prod.yml exec backend   python -m scripts.reset_biao26 --docx /tmp/savollar.docx --confirm-reset
```
`--confirm-reset` ataylab majburiy: bu amal BIAo'-26 eski suhbatlari va biletlari o'chirilishini tasdiqlaydi.
Skript Word savollarini qayta import qiladi, 17 o'quvchini qayta yaratadi va bugungi suhbatlarni ketma-ket belgilaydi.
Suhbatga kirishda o'quvchiga avval bilet tanlash modal oynasi chiqadi.

Loglar: `docker compose -f docker-compose.prod.yml logs -f backend` ·
To'xtatish: `docker compose -f docker-compose.prod.yml down` (ma'lumotlar volume'larda saqlanadi).

---

## Real domen bilan deploy (Caddy, alohida server)

Masalan: `exam.example.uz` (sayt), `lk.example.uz` (LiveKit), `files.example.uz` (MinIO).

1. DNS A yozuvlari server IP'siga yo'naltiriladi.
2. `.env`:
   ```
   PUBLIC_HOST=exam.example.uz
   CADDY_TLS=admin@example.uz          # email → Let's Encrypt
   LIVEKIT_PUBLIC_URL=wss://exam.example.uz:7443
   LIVEKIT_NODE_IP=<serverning ochiq IP'si>     # yoki LIVEKIT_USE_EXTERNAL_IP=true
   S3_PUBLIC_ENDPOINT=exam.example.uz:9443
   S3_PUBLIC_SECURE=true
   COOKIE_SECURE=true
   CORS_ORIGINS=https://exam.example.uz
   ```
   Alohida subdomenlar kerak bo'lsa, `infra/caddy/Caddyfile` dagi `:7443`/`:9443` bloklarini
   `lk.example.uz` / `files.example.uz` ga almashtiring va `LIVEKIT_PUBLIC_URL`, `S3_PUBLIC_ENDPOINT` ni moslang.
3. `docker compose --profile https up -d --build`

### Portlar (firewall)

| Port | Protokol | Nima uchun |
|---|---|---|
| 80, 443 | TCP | Sayt (HTTP→HTTPS, ACME) |
| 7443 | TCP | LiveKit signal (WSS) |
| 9443 | TCP | Yozuvlar va screenshotlar (presigned URL) |
| 7881 | TCP | WebRTC TCP fallback |
| 52000–52100 | UDP | WebRTC media |
| 3478 | UDP | TURN/UDP (yoqilgan bo'lsa) |
| 5349 | TCP | TURN/TLS (yoqilgan bo'lsa) |

### TURN server (maktab/korporativ tarmoqlar uchun)

Ko'p maktab tarmoqlarida UDP bloklangan yoki faqat 443 port ochiq bo'ladi. Bunday holda o'quvchi
ulana olmaydi yoki video qotadi. LiveKit'ning o'rnatilgan TURN serverini yoqing:

```
LIVEKIT_TURN_ENABLED=true
LIVEKIT_TURN_DOMAIN=turn.example.uz      # DNS → server IP
LIVEKIT_TURN_TLS_PORT=5349
LIVEKIT_TURN_UDP_PORT=3478
```

`turn.example.uz` uchun TLS'ni L4 load balancer yoki Caddy layer4 tugatadi (`external_tls: true`).
Batafsil: <https://docs.livekit.io/home/self-hosting/deployment/>.
Muqobil yo'l: alohida coturn server.

### Kattalashtirish (ko'p parallel suhbat)

- Composite yozuv headless Chrome ishlatadi va har biri ~2–4 CPU yadro oladi. O'quvchi kamerasi yozuvi ~0.5–1 yadro.
- Dev'da Egress'ga 1 nusxa va kamaytirilgan CPU narxi beriladi (`EGRESS_COMPOSITE_CPU_COST=1.0`).
  Production'da haqiqiy qiymatlarni qo'ying: `3.0` / `2.0`.
- Bir nechta Egress kerak bo'lsa, ularni bir xil Redis bilan alohida serverlarda ishga tushiring.
  LiveKit so'rovni bo'sh Egress'ga o'zi yuboradi:
  ```
  docker compose up -d --scale egress=3     # bitta mashinada
  ```
  Yoki boshqa serverda faqat `egress` servisini o'sha `redis` va `ws_url` bilan ishga tushiring.
  Taxmin: 8 yadroli server ≈ 2–3 parallel suhbat, 32 yadro ≈ 8–10.
- LiveKit'ning o'zi kam resurs oladi. Bitta server yuzlab ishtirokchini ko'taradi.
- Backend stateless, `uvicorn --workers N` yoki bir nechta konteyner bilan kengaytiriladi.

---

## Foydalanish oqimi

**O'quvchi:** login → "Mening suhbatlarim" (vaqtidan 10 daqiqa oldin ochiladi) →
**Rozilik** → **Tekshiruv** (brauzer, kamera, mikrofon, karnay, yuz, internet, bitta monitor, yuz surati) →
**Kalibratsiya** (5 nuqta, har biri ~1.5 s) → **Kutish xonasi** → o'qituvchi "Boshlash" bosgach suhbat
(to'liq ekran, yozuv, ko'z nazorati).

**O'qituvchi:** Suhbatlar ro'yxati (bugun/kelgusi/o'tgan/barchasi, tartib raqami, o'quvchi holati, statistika
kartalari; filtrlar: sana oralig'i, guruh, fan/mavzu, holat; boshlanmagan suhbatni tahrirlash va o'chirish; joriy yoki barcha ro'yxatni Excel (XLSX) va Word (DOCX)
ga eksport) → "Suhbatga kirish" →
kutish xonasidagi o'quvchini oldindan ko'radi → **Boshlash** (Egress) → savol markerlari, belgi (bookmark),
eslatmalar, tayyor ogohlantirishlar → **Yakunlash** → **Ko'rib chiqish**: pleyer, timeline,
hodisalar jadvali ("Haqiqiy qoidabuzarlik"/"Xato signal"), qarash xaritasi, yuz surati, baholash, yuklab olish.

**Admin:** dashboard, foydalanuvchilar (CRUD, guruhlar, Excel import, vaqtinchalik parollarni Excel/PDF eksport,
bitta yoki guruh bo'yicha parol tiklash, bloklash), seanslar (filtr, guruh uchun ommaviy yaratish),
natijalar (100 yoki 5 ballik shkala, Excel eksport), sozlamalar, audit log.

### Parollar

Parollar bcrypt bilan saqlanadi, shuning uchun ochiq holda faqat **yaratilgan paytda** ko'rinadi:
yangi foydalanuvchi, Excel import yoki parolni tiklashda. Shu oynadan Excel/PDF yuklab oling, paket 30 daqiqa saqlanadi.
Yaratilgan parol vaqtinchalik: birinchi kirishda foydalanuvchi uni almashtirishi shart.
Bu talabni Sozlamalar → Xavfsizlik bo'limida o'chirish mumkin.

---

## Ko'z va qarash nazorati

Tahlil o'quvchining brauzerida, Web Worker ichida ishlaydi. Yuz tahlili soniyasiga ~8 marta,
telefon aniqlash ~2 marta (sozlanadi). **Video kadrlar serverga yuborilmaydi.** Serverga faqat
hodisalar va ularning kichik JPEG suratlari boradi.

| Hodisa | Usul | Default |
|---|---|---|
| Yon tomonga qarash | bosh yaw (kalibratsiya markaziga nisbatan) **yoki** iris kalibratsiya diapazonidan tashqarida | > 2 s |
| Pastga qarash | pitch, iris vertikal holati, `eyeLookDown` blendshape | > 2 s |
| Tepaga qarash | pitch, iris, `eyeLookUp` | > 3 s |
| Tez-tez qarash | 60 s ichida bir yo'nalishga ≥ 5 qisqa qarash | — |
| Matn o'qish naqshi | iris'ning "sekin siljish → keskin qaytish" naqshi | eksperimental, faqat log |
| Yuz yo'q / 2+ yuz | Face Landmarker | 2 s / darhol |
| Telefon | COCO-SSD `cell phone` > 0.6, ketma-ket ≥ 2 | darhol |
| Yuz kadrdan chiqmoqda | bbox hajmi va holati | > 3 s |
| Tab / fokus / fullscreen | `visibilitychange`, `blur`, `fullscreenchange` | darhol |
| Kamera/mikrofon uzildi | track `ended`/`mute`, `LocalTrackUnpublished` | darhol |

Barcha chegaralar Admin → Sozlamalar bo'limida o'zgartiriladi. O'qituvchi ularni har bir suhbat uchun alohida ham sozlay oladi.
Bir turdagi ogohlantirish uchun 10 s cooldown bor. **Tizim avtomatik jazolamaydi**, yakuniy qarorni o'qituvchi qabul qiladi.

**Debug rejimi:** kalibratsiya yoki suhbat sahifasi manziliga `?debug=1` qo'shing:
`/student/session/<id>/calibrate?debug=1` va `/room?debug=1`. Ekranda yuz nuqtalari, burchaklar,
iris nisbatlari, joriy yo'nalish va ochiq hodisalar ko'rinadi. Chegaralarni sozlashda shundan foydalaning.

**Shubha balli** (`backend/app/services/scoring.py`):
`S = 100·(1 − e^(−R/k))`, `R = Σ w(tur)·severity·(1 + min(davomiylik, 30 s)/10)`.
"Xato signal" deb belgilangan hodisalar hisobga olinmaydi. Og'irliklar sozlamalarda.

### Vaqt sinxroni

Hodisa vaqtlari server soatiga moslanadi (`GET /api/v1/time`). Offset composite fayl haqiqatda
boshlangan paytdan hisoblanadi, bu vaqt `egress_ended` webhook'idagi `file.started_at` dan olinadi.
O'quvchi kamerasi yozuvi tanlanganda timeline shu faylning boshlanishiga avtomatik siljitiladi.
Composite fayl Chrome ishga tushishi sababli 3–6 s kechroq boshlanadi, suhbatning boshi esa o'quvchi kamerasi yozuvida to'liq bor.

---

## Xavfsizlik

- JWT: access 15 daqiqa, refresh 7 kun. Refresh httpOnly cookie'da va rotatsiya qilinadi. Login'da rate limit bor (Redis).
- LiveKit token'larini faqat backend beradi. Ular 10 daqiqa amal qiladi va faqat shu seans xonasiga ruxsat beradi.
  O'quvchi faqat kamera va mikrofon publish qila oladi, `roomAdmin` yo'q. O'qituvchida ham `roomAdmin` yo'q,
  shuning uchun o'quvchining mikrofonini o'chira olmaydi.
- Bitta o'quvchi bir vaqtda faqat bitta qurilma yoki tabdan ulanadi. Ikkinchi ulanish bloklanadi va `duplicate_login` hodisasi yoziladi.
- Yozuv va suratlarga faqat presigned URL orqali kiriladi (60 daqiqa). Har bir kirish audit log'ga yoziladi.
- LiveKit webhook imzosi tekshiriladi.

## Saqlash

- `sessions/{id}/composite.mp4`, `sessions/{id}/student_cam.mp4`
  (Egress qayta ishga tushsa `composite.part2.mp4` va h.k.),
  `sessions/{id}/events/{event_id}.jpg`, `sessions/{id}/face.jpg`
- Egress xatoga uchrasa, worker 3 martagacha qayta urinadi. Xato dashboard'da "Yozuv xatolari" bo'limida chiqadi.
- Saqlash muddati (default 90 kun) tugagach, cron (har kuni 03:00 UTC) video, surat va yuz suratlarini o'chiradi.
  Hodisalar va baholar DB'da qoladi.

---

## Testlar

```bash
# Backend unit/integration (SQLite + fakeredis, LiveKit mock)
docker build -t oralexam-backend-dev --build-arg INSTALL_DEV=true backend
docker run --rm oralexam-backend-dev python -m pytest -q

# Haqiqiy stack ustida E2E (LiveKit + Egress + MinIO), livekit-cli demo video bilan
python scripts/e2e_smoke.py
```

## API

To'liq ro'yxat: http://localhost:8000/api/docs. Asosiy guruhlar:
`/auth/*`, `/me/sessions`, `/sessions/{id}/{consent,precheck,calibration,token,events,...}`,
`/teacher/*`, `/sessions/{id}/{start,end,markers,notes,review,grade}`, `/admin/*`, `/webhooks/livekit`.


### Rus guruhlar va ruscha biletlar

Ruscha Word fayl (`magistrlar_uchun_oraliq_nazorat_savollari_rus_guruhlar_uchun.docx`) import qilinsa,
`БИЛЕТ № 1` formati taniladi va guruhlar `language=ru` bilan yaratiladi. Talabalar ro'yxatini XLSX/CSV orqali qo'shish:

```bash
docker compose -f docker-compose.prod.yml cp rus_students.xlsx backend:/tmp/rus_students.xlsx
docker compose -f docker-compose.prod.yml exec backend \n  python -m scripts.import_russian_students /tmp/rus_students.xlsx
```

Fayl ustunlari: `Guruh`, `Talabaning F.I.Sh.`, `Login` (ixtiyoriy), `Parol` (ixtiyoriy).

### Guruh + talabalarni JSON'dan import qilish va imtihonlarni rejalash

`backend/data/kuchkarov_students.json` — guruhlar (`r` bilan tugaganlari `language=ru`) va talabalar.
Bor guruh/talaba qayta yaratilmaydi (`aliases` — Word fayldagi muqobil nom, masalan `SHTa-26`).
`--start` berilsa, har bir talabaga ketma-ket 15 daqiqalik imtihon qo'yiladi (Toshkent vaqti):

```bash
docker compose -f docker-compose.prod.yml exec backend \
  python -m scripts.import_students_json data/kuchkarov_students.json --start "2026-12-02 09:00" --dry-run
# ko'rib chiqib, --dry-run siz qayta ishga tushiring. Qo'shimcha: --groups "BIKLr-26,MKr-26" --day-end 18:00 --interval 15
```
