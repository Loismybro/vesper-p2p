# Vesper — P2P Chat & Watch Party

Vesper is a sleek, **zero sign-in/login** peer-to-peer texting, voice message sharing, audio-only live voice chat (VC) — zero video calling — file-transfer, and **iPad/VLC watch-together cinema** application built with WebRTC, React, TypeScript, and a lightweight Node.js WebSocket signaling server.

## Features

- **Zero Sign-In / No Accounts**: Join instantly with just a local nickname and a 6-character room code or invite link. Zero authentication or server-side message database.
- **Reliable Local-First Message Sync**: Chat history is saved accurately on-device across reloads and reconciled automatically across reconnects using Lamport clocks (`chat-sync-hello` / `chat-sync-batch`).
- **Rich P2P Chat & Voice Messaging**: Text messages, inline image & file chunked transfers, voice notes with waveform preview, typing indicators, delivery/read receipts, emoji reactions, edits, deletes, and replies.
- **Audio-Only Live Voice Chat (VC)**: Low-latency WebRTC voice chat with mute, deafen, Spacebar push-to-talk, independent Friend VC volume control, and live speaking indicators — zero video calling.
- **iPad/VLC Watch-Together Cinema**: Synchronized playback across multiple source types:
  - `screen`: Live screen/tab/window capture stream
  - `local-file`: Direct P2P file streaming (plus optional lazy FFmpeg WASM MKV-to-MP4 rescue in browser)
  - `url`: Direct HTTP/HTTPS MP4/WebM stream URLs
  - `youtube`: Synchronized YouTube embed playback
  - `hls`: Adaptive `.m3u8` HLS streams via `hls.js` / native Safari HLS
  - `dual-sync`: Dual local-file synchronized playback (both peers load the same local file and sync play/pause/seek/rate without uploading video bytes)
  - WebVTT / SRT subtitle cue syncing across peers.

---

## Project Structure

```text
vesper-p2p/
├── client/          # Vite + React + TypeScript + Tailwind CSS v4 + React Bits UI
├── server/          # Express + ws signaling server (serves client/dist in production)
├── shared/          # Shared TypeScript signaling & DataChannel protocol contracts
├── render.yaml      # Render Blueprint for 1-click deployment
└── package.json     # Monorepo orchestration scripts
```

---

## Local Development

```bash
# Install root, server, and client dependencies
npm install
npm --prefix server install
npm --prefix client install

# Run server + client concurrently (Vite proxies /api and /ws -> localhost:3000)
npm run dev

# Typecheck both client and server
npm run typecheck

# Production build & start
npm run build
npm start
```

---

## 1-Click Render Deployment

This repository includes a [`render.yaml`](./render.yaml) Render Blueprint configured for a **Free** Node Web Service:

1. Push this repository to GitHub (`Loismybro/vesper-p2p`).
2. Open [Render Dashboard → Blueprints](https://dashboard.render.com/blueprints) and click **New Blueprint Instance** (or visit `https://render.com/deploy?repo=https://github.com/Loismybro/vesper-p2p`).
3. Select the `vesper-p2p` repository and click **Apply**.
4. Render automatically runs:
   - **Build Command**: `npm run build:render`
   - **Start Command**: `npm start`
   - **Health Check Path**: `/api/health`
   - **Env**: `NODE_ENV=production`, `NODE_OPTIONS=--max-old-space-size=384`

> **Note on Render Free Tier**: Free web services spin down after 15 minutes of inactivity and take ~30–50 seconds to wake on the first request. Once WebRTC peers connect, direct P2P data and media continue flowing even while signaling is idle.

---

## Optional TURN Environment Variables

By default, WebRTC uses public STUN servers. If either peer is behind a symmetric NAT, strict corporate firewall, or cellular CGNAT, configure a TURN relay (e.g., Metered, Twilio, or self-hosted `coturn`) in Render's Environment tab or `.env`:

| Variable | Description | Example |
| --- | --- | --- |
| `PORT` | Server port (Render injects automatically) | `3000` |
| `TURN_URL` | Comma-separated `turn:` / `turns:` server URLs | `turn:relay.example.com:3478,turns:relay.example.com:5349` |
| `TURN_USERNAME` | TURN credential username | `vesper-user` |
| `TURN_CREDENTIAL` | TURN credential password / secret | `super-secret-token` |
| `ICE_SERVERS_JSON` | Optional full JSON array of `RTCIceServer` objects (overrides individual TURN vars) | `[{"urls":"turns:relay.example.com:5349","username":"u","credential":"p"}]` |

The server exposes configured ICE servers to connected clients via `/api/ice-servers` (or room welcome signaling) without exposing server secrets in client builds.

---

## iPad / Safari / VLC Streaming Guide

iPadOS Safari enforces strict autoplay, codec, and viewport rules. Follow these best practices for smooth Watch Party sessions on iPad:

### 1. Best Source Modes for iPad
- **Best overall (`dual-sync`)**: If both peers already have the movie file locally (e.g., via Files app or iCloud Drive), choose **Dual-Sync**. Both devices load their own local file and Vesper syncs only timestamps, play/pause, and playback rate—zero upload bandwidth and buttery 4K/HDR hardware decoding.
- **Direct HLS (`.m3u8`) or MP4 (`H.264` + `AAC`)**: Safari supports `.m3u8` natively and plays H.264/AAC `.mp4` hardware-accelerated.
- **MKV files on iPad/Safari**: Safari does **not** natively decode Matroska (`.mkv`) containers or AC3/DTS audio. Use Vesper's built-in lazy **FFmpeg MKV → MP4 transmux** rescue (for H.264/AAC tracks inside MKV) or stream via VLC.

### 2. Streaming via VLC (Desktop / iPad Local Server or Network Stream)
If you have an `.mkv` with unsupported codecs (HEVC 10-bit/AC3/EAC3) or want VLC to transcode/serve an HLS/HTTP stream on your LAN or tunnel:
1. **Desktop VLC → HTTP / HLS Stream**:
   - In VLC on desktop: **Media → Stream** (`Cmd+Shift+S` / `Ctrl+S`).
   - Add your video file → **Stream** → Destination: **HTTP** (e.g. port `8080`, path `/stream.mp4`) or HLS.
   - Choose profile **Video - H.264 + MP3/AAC (MP4)** if the source isn't already H.264/AAC.
   - Paste the reachable HTTPS/HTTP stream URL into Vesper's **URL / HLS** Watch Party mode.
2. **iPad VLC App**:
   - Open **VLC for Mobile** on iPad → **Network → Open Network Stream** to test or play direct HTTP/RTSP/HLS streams, or use **Sharing via Wi-Fi** in VLC to serve files to Safari at `http://<ipad-ip>/...` for **Dual-Sync** or **URL** mode.
3. **iPadOS Tips**:
   - Tap **Join / Enable Audio** once inside the Watch Party so iPad Safari unlocks media audio (`playsInline` is enabled by default).
   - Add Vesper to your iPad Home Screen (**Share → Add to Home Screen**) for full-screen `viewport-fit=cover` experience without Safari chrome.
