# MSPK — Local Testing & Production Deployment Guide

---

## Prerequisites — install once

| Tool | Version | Check |
|---|---|---|
| Docker Desktop | latest | `docker --version` |
| Node.js | 20+ | `node --version` |
| Go | 1.22+ | `go version` |
| Python | 3.11+ | `python --version` |
| Android device or emulator | — | USB debugging ON |

**Download MediaMTX** from https://github.com/bluenviron/mediamtx/releases  
Pick `mediamtx_vX.X.X_windows_amd64.zip` and extract it into `Connector/`.

---

# Part 1 — Local Testing (No Domain)

### Step 1 — Configure CloudBackend `.env`

Open `CloudBackend/.env` and set:

```env
PORT=3000
HOST=0.0.0.0
NODE_ENV=development

CLOUD_URL=http://192.168.10.2:3000

ALLOWED_ORIGINS=*

JWT_SECRET=<generate below>

DATABASE_URL=postgresql://postgres:Pranesh82@localhost:5432/aicctv
POSTGRES_USER=postgres
POSTGRES_PASSWORD=Pranesh82
POSTGRES_DB=aicctv

REDIS_URL=redis://localhost:6379
```

Generate `JWT_SECRET` — run this once and paste the output:

```bash
node -e "console.log(require('crypto').randomBytes(64).toString('hex'))"
```

---

### Step 2 — Configure Mobile App `.env`

Open `SpeechToText/.env` and set:

```env
API_URL=http://192.168.10.2:8000
CCTV_USER=viewer
CCTV_PASSWORD=SmartCCTVmspk

CLOUD_API_URL=http://192.168.10.2:3000
CLOUD_WS_URL=ws://192.168.10.2:3000
```

> Replace `192.168.10.2` with your PC's actual LAN IP if different.  
> Find it with: `ipconfig` (Windows) — look for **IPv4 Address**.

---

### Step 3 — Start Databases (Terminal 1)

```bash
cd CloudBackend
docker compose -f docker-compose.dev.yml up
```

Wait for: `database system is ready to accept connections`

---

### Step 4 — Start Cloud Backend (Terminal 2)

```bash
cd CloudBackend
npm install
npm run dev
```

Wait for: `Server listening at http://0.0.0.0:3000`

Verify:

```bash
curl http://localhost:3000/health
# Expected: {"status":"ok","db":"connected","redis":"ready"}
```

---

### Step 5 — Start Whisper Backend (Terminal 3)

```bash
cd Backend
pip install -r requirements.txt
python server.py
```

First run downloads the Whisper model (~3 GB) — takes a few minutes.

Verify:

```bash
curl http://localhost:8000/health
# Expected: {"status":"healthy","model":"large-v3","ready":true,...}
```

---

### Step 6 — Start MediaMTX + Connector (Terminal 4)

```bash
cd Connector

# Start MediaMTX (leave this running, open a 2nd tab for the connector)
.\mediamtx.exe
```

In a new tab in the same terminal:

```bash
cd Connector
go build -o connector.exe .
```

**First time only — pair the device:**

```bash
.\connector.exe --pair
# Enter cloud backend URL: http://192.168.10.2:3000
# Enter pairing token:     <paste token from mobile app — see Step 7>
```

**After pairing — normal run:**

```bash
.\connector.exe
```

Expected output:

```
[main] Scanning LAN for DVRs via ONVIF...
[main] Discovered DVR at 192.168.x.x  (model=DS-xxxx  channels=4)
[main] channel 1 OK: rtsp://...
[main] MediaMTX API reachable
[tunnel] connected to ws://192.168.10.2:3000/connector/<device_id>
```

---

### Step 7 — Run Mobile App (Terminal 5)

```bash
cd SpeechToText
npm install
npx react-native run-android
```

**In-app pairing flow:**

1. Open the app → tap **Register** → create an account
2. After login, tap **+** (bottom right) → **Add Device**
3. A pairing token is shown — copy it
4. Paste it into the connector terminal (`--pair` prompt in Step 6)
5. The device appears in the list with a green dot

**Voice command test:**

1. Tap a channel button on the device card
2. On the Speech screen, tap **Start Recording**
3. Say: *"Show me camera 1 from 10am to 11am"*
4. App navigates to the CCTV player and loads the stream

---

# Part 2 — Production with Domain

### Requirements

- Ubuntu 22.04 VPS, minimum 2 CPU / 4 GB RAM
- Ports `80` and `443` open
- A domain pointed at the VPS IP — e.g. `api.yourdomain.com`

---

### Step 1 — Install Dependencies on VPS

```bash
# Docker
curl -fsSL https://get.docker.com | sh
sudo usermod -aG docker $USER
newgrp docker

# Nginx + Certbot
sudo apt install nginx certbot python3-certbot-nginx -y
```

---

### Step 2 — Upload Code to VPS

From your Windows PC:

```bash
scp -r "i:\Code Languages\AI\Speech\CloudBackend" user@yourserver:/opt/mspk/cloud
scp -r "i:\Code Languages\AI\Speech\Backend"      user@yourserver:/opt/mspk/whisper
```

Or clone from your Git repo if you have one.

---

### Step 3 — Configure CloudBackend Production `.env`

On the VPS:

```bash
cd /opt/mspk/cloud
cp .env.example .env
nano .env
```

Set:

```env
NODE_ENV=production
CLOUD_URL=https://api.yourdomain.com
ALLOWED_ORIGINS=*
JWT_SECRET=<same key from local, or generate a new one>
DATABASE_URL=postgresql://postgres:Pranesh82@postgres:5432/aicctv
POSTGRES_USER=postgres
POSTGRES_PASSWORD=Pranesh82
POSTGRES_DB=aicctv
REDIS_URL=redis://redis:6379
```

Start all services:

```bash
docker compose up -d
docker compose logs -f api
```

---

### Step 4 — Configure Whisper Backend Production `.env`

On the VPS:

```bash
cd /opt/mspk/whisper
cp .env.example .env
nano .env
```

Set:

```env
WHISPER_MODEL=large-v3
WHISPER_HOST=0.0.0.0
WHISPER_PORT=8000
CCTV_HOST=<your DVR IP>
CCTV_USER=viewer
CCTV_PASSWORD=SmartCCTVmspk
CCTV_VENDOR=hikvision
ALLOWED_ORIGINS=*
NLP_DATA_DIR=/app/data
```

> **No GPU on VPS?** Change `WHISPER_MODEL=medium` — runs on CPU.  
> For full Tamil accuracy keep `large-v3` and use a GPU-enabled VPS.

Start:

```bash
docker compose up -d
docker compose logs -f whisper-api
```

---

### Step 5 — Configure Nginx

```bash
sudo nano /etc/nginx/sites-available/mspk
```

Paste:

```nginx
server {
    listen 80;
    server_name api.yourdomain.com;

    location / {
        proxy_pass         http://localhost:3000;
        proxy_http_version 1.1;
        proxy_set_header   Upgrade $http_upgrade;
        proxy_set_header   Connection "upgrade";
        proxy_set_header   Host $host;
        proxy_set_header   X-Forwarded-Proto $scheme;
        proxy_set_header   X-Real-IP $remote_addr;
    }
}

server {
    listen 80;
    server_name whisper.yourdomain.com;

    location / {
        proxy_pass         http://localhost:8000;
        proxy_http_version 1.1;
        proxy_set_header   Host $host;
        proxy_set_header   X-Forwarded-Proto $scheme;
        proxy_set_header   X-Real-IP $remote_addr;
        client_max_body_size 50M;
    }
}
```

Enable and reload:

```bash
sudo ln -s /etc/nginx/sites-available/mspk /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
```

---

### Step 6 — Enable SSL (Let's Encrypt)

```bash
sudo certbot --nginx -d api.yourdomain.com -d whisper.yourdomain.com
```

Follow the prompts. Certbot auto-updates the Nginx config and renews every 90 days.

Verify:

```bash
curl https://api.yourdomain.com/health
curl https://whisper.yourdomain.com/health
```

---

### Step 7 — Update Mobile App `.env` for Production

Open `SpeechToText/.env` and change:

```env
API_URL=https://whisper.yourdomain.com
CLOUD_API_URL=https://api.yourdomain.com
CLOUD_WS_URL=wss://api.yourdomain.com
```

Rebuild:

```bash
cd SpeechToText
npx react-native run-android --mode=release
```

---

### Step 8 — Update Connector for Production

On Windows (or Pi), edit `Connector/connector.yaml`:

```yaml
cloud_url: https://api.yourdomain.com
device_id: <already set from local pairing>
device_secret: <already set from local pairing>
dvr_user: viewer
dvr_pass: SmartCCTVmspk
mediamtx_api_url: http://127.0.0.1:9997
```

Restart:

```bash
# Windows
.\connector.exe

# Pi / Orange Pi
sudo systemctl restart mspk-connector
```

---

# Quick Reference — What Runs Where

| Service | Local Testing | Production |
|---|---|---|
| Whisper STT | `python server.py` on PC | Docker on VPS |
| Cloud Backend | `npm run dev` on PC | Docker on VPS |
| PostgreSQL + Redis | `docker compose -f docker-compose.dev.yml up` | Docker on VPS |
| Go Connector | `connector.exe` on Windows | `mspk-connector` systemd service on Pi |
| MediaMTX | `mediamtx.exe` on Windows | `mediamtx` binary on Pi |
| Mobile App | `npx react-native run-android` | APK release build |

---

# Ports Reference

| Service | Port |
|---|---|
| Cloud Backend | 3000 |
| Whisper Backend | 8000 |
| PostgreSQL | 5432 |
| Redis | 6379 |
| MediaMTX HLS | 8888 |
| MediaMTX RTSP | 8554 |
| MediaMTX API | 9997 |

---

# Troubleshooting

**Connector can't find DVR via ONVIF**  
Add `dvr_ip: 192.168.x.x` to `connector.yaml` to skip discovery entirely.

**Mobile app can't reach local services**  
Windows firewall may be blocking. Allow the ports:
```bash
netsh advfirewall firewall add rule name="MSPK" dir=in action=allow protocol=TCP localport=3000,8000
```

**Whisper model download takes too long**  
The `large-v3` model is ~3 GB. First run always takes time. Watch progress:
```bash
docker compose logs -f whisper-api
```

**`npm run dev` fails — DB connection refused**  
Databases aren't running yet. Start them first:
```bash
docker compose -f docker-compose.dev.yml up
docker compose -f docker-compose.dev.yml ps   # verify both services are Up
```

**Connector shows `No DVRs found`**  
ONVIF uses UDP multicast — DVR and PC must be on the same subnet.  
Enable ONVIF on the DVR: **Configuration > Network > Advanced > Integration Protocol > ONVIF**.

**Pairing token not accepted**  
Tokens expire in 5 minutes. Generate a new one in the mobile app and retry immediately.
