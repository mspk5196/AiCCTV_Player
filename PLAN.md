Here’s the cleanest final roadmap for your product based on your current situation and goals.

# FINAL PRODUCT DIRECTION

Your system should become:

```text id="qvgs6m"
DVR → Local Connector → Your Cloud → Mobile/Web App
```

NOT:

```text id="exldep"
DVR → DDNS → Port Forward → User App
```

Because:

* users hate networking setup
* ISPs differ everywhere
* CGNAT causes issues
* support becomes impossible

---

# PHASE 1 — MVP (START NOW)

Goal:

```text id="9rlyhx"
Prove simple remote CCTV access works reliably
```

## Use:

* Hikvision only
* Windows connector app
* your VPS/server
* your existing React Native app

DO NOT:

* build hardware
* support all brands
* build AI analytics yet

---

# STEP 1 — Build Local Connector (MOST IMPORTANT)

## Technology

Use:

* Golang

Why:

* lightweight
* networking friendly
* easy Windows/Linux support later
* perfect for daemon/service apps

---

# STEP 2 — Connector Responsibilities

Connector should ONLY:

## A. Auto Discover DVR

Using:

* ONVIF discovery
* subnet scan

Find:

* DVR IP
* RTSP ports
* channels

---

## B. Verify RTSP

Test:

```text id="55j9j6"
rtsp://user:pass@DVR_IP/Streaming/Channels/101
```

---

## C. Connect To Your Cloud

Persistent outbound:

```text id="t3lc7p"
WSS → your server
```

NO:

* DDNS
* public IP
* port forwarding

required.

---

## D. Register Device

Connector sends:

* device ID
* channels
* status
* preview info

to your backend.

---

## E. Stream Relay

Initially:

```text id="v32l4q"
RTSP → MediaMTX → WebRTC/HLS
```

---

# STEP 3 — Streaming Server

Use:
[MediaMTX GitHub](https://github.com/bluenviron/mediamtx?utm_source=chatgpt.com)

This is your biggest shortcut.

It already handles:

* RTSP ingest
* WebRTC
* HLS
* low latency
* browser playback

This alone saves months.

---

# STEP 4 — Backend

Your server handles:

| Feature             | Needed |
| ------------------- | ------ |
| Authentication      | ✅      |
| Device registry     | ✅      |
| WebSocket signaling | ✅      |
| Session control     | ✅      |
| QR pairing          | ✅      |

Initially avoid:

* cloud recording
* transcoding
* AI processing

---

# STEP 5 — Mobile App Flow

User flow should be:

## Install Connector

↓

## Login

↓

## Auto Detect DVR

↓

## Enter DVR credentials

↓

## QR Pairing

↓

## Live View Works

DONE.

That simplicity is your real product.

---

# STEP 6 — FIRST TESTING TARGET

ONLY support:

| Feature           | Support  |
| ----------------- | -------- |
| Hikvision         | ✅        |
| Live view         | ✅        |
| Playback          | optional |
| Voice commands    | basic    |
| Windows connector | ✅        |

Ignore everything else initially.

---

# STEP 7 — AFTER MVP WORKS

Move connector to:

* Raspberry Pi
* Orange Pi
* Mini Linux device

because:

* always ON
* low power
* stable
* professional deployment

---

# LONG-TERM ARCHITECTURE

Eventually:

```text id="p6oql9"
MSPK Bridge Device
```

becomes your product.

User plugs:

* LAN
* power

Then scans QR.

Done.

---

# MOST IMPORTANT TECHNICAL RULE

ALWAYS use:

```text id="bl8sdp"
OUTBOUND connections only
```

Never depend on:

* DDNS
* public IP
* router configs

---

# YOUR REAL DIFFERENTIATOR

Not streaming.

Streaming already exists.

Your real value:

* zero-config onboarding
* voice playback commands
* smart search UX
* remote simplicity

That’s where users care.

---

# YOUR NEXT 7 DAYS PLAN

## Day 1–2

* Setup MediaMTX
* Test RTSP → WebRTC

---

## Day 3–4

* Build Go connector
* ONVIF scan
* RTSP test

---

## Day 5

* Persistent websocket tunnel

---

## Day 6

* React Native live playback

---

## Day 7

* QR/device pairing

At that point you’ll already have a real working MVP architecture.
