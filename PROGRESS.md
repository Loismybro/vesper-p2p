# Vesper P2P — Build & Verification Progress

**Repository:** `Loismybro/vesper-p2p` (`main`)
**Render Blueprint:** [`render.yaml`](./render.yaml)

## Completed & Verified

1. **Monorepo Scaffold & Design System**
   - Vite + React 19 + TypeScript + Tailwind CSS v4 client (`client/`) and Express + `ws` server (`server/`) with shared protocol types (`shared/protocol.ts`, `client/src/types/protocol.ts`, `server/src/protocol.ts`).
   - Full React Bits UI library under `client/src/components/reactbits/` (`SoftAurora`, `Particles`, `GlassSurface`, `BorderGlow`, `SpotlightCard`, `SpecularButton`, `ClickSpark`, `RubberSegment`, `CodeSlots`, `VoicePill`, `ElasticSlider`, `SwipeToast`, `AnimatedList`, `SplitText`, `GradientText`, `BlurText`, `ShinyText`).
   - Updated [`package.json`](./package.json) and [`README.md`](./README.md) with zero sign-in/login, audio-only VC (zero video calling), and iPad/VLC watch-together cinema documentation.

2. **Backend Signaling, ICE Config & SSRF-Safe Stream Proxy (`server/src/`)**
   - `server/src/signaling.ts`: `/ws` room lifecycle (`room:create`, `room:join`, `room:leave`, `room:lock`, `room:ping`/`room:pong`), WebRTC relay (`signal:offer`, `signal:answer`, `signal:ice`, `signal:relay`), same-`peerId` socket replacement (`4001`), and host reassignment + room grace expiry.
   - `server/src/iceConfig.ts` & `server/src/index.ts`: `/api/health`, `/api/ice-servers` (public STUN defaults + optional `TURN_URL` / `TURN_USERNAME` / `TURN_CREDENTIAL` / `ICE_SERVERS_JSON`), static serving of `client/dist/`, and SPA fallback.
   - `server/src/streamProxy.ts`: `/api/proxy-stream` CORS media & HLS manifest proxy (`rewriteHlsManifest`) with private/loopback/link-local IP blocking (`isBlockedIp`).

3. **WebRTC, Persistence, Voice & iPad/VLC Streaming Engine (`client/src/lib/`, `client/src/hooks/`, `client/src/types/vesper.ts`)**
   - `client/src/lib/chatStorage.ts`: IndexedDB (`vesper-db` with in-memory fallback) for local profile, room summaries, messages, outbox queue, media blobs, JSON backup export/import, and immutable-Lamport message ordering across reactions/edits/deletes.
   - `client/src/lib/signalingClient.ts`: `/ws` client with cold-start `waking` status, reconnect backoff, and `signal:relay` fallback.
   - `client/src/lib/voiceRecorder.ts`: Audio-only (`video: false`) recorder with MIME selection + WAV fallback and 32-bar waveform sampling.
   - `client/src/lib/streamCapture.ts`: `getDisplayMedia` screen capture helper, iPad Safari hidden `<canvas>` + Web Audio splitter bridge (`createVideoElementBridge`), lazy `@ffmpeg/ffmpeg` lossless MP4 remuxing, `.srt`/`.vtt` parser, and YouTube/HLS/direct URL classifier.
   - `client/src/lib/webrtcManager.ts` & `client/src/hooks/useVesperRoom.ts`: Perfect Negotiation, 4 DataChannels (`vesper-chat`, `vesper-control`, `vesper-transfer`, `vesper-subtitles`) + WS relay fallback, 16 KB binary chunking, `vesper:track-role` audio-only VC vs theater separation, StrictMode-safe signaling re-attachment, and seamless `?room=` + `sessionStorage` reload rejoin.

4. **UI & Adaptive Room Integration (`client/src/components/`, `client/src/App.tsx`, `client/src/main.tsx`)**
   - `LobbyView.tsx`: Zero sign-in/login nickname + avatar accent, Create/Join 6-digit `CodeSlots`, Recent Rooms `AnimatedList`, JSON backup restore.
   - `ChatPanel.tsx`, `MessageBubble.tsx`, `ImageLightbox.tsx`, `VcBar.tsx`: Markdown-lite messages, replies, reactions, edits/deletes, chunked image/file transfers, 32-bar voice note preview/playback, and audio-only VC bar (mute, deafen, Spacebar push-to-talk, Friend VC volume slider).
   - `StreamStudioModal.tsx`, `TheaterPlayer.tsx`, `SubtitleOverlay.tsx`: 4-mode Stream Studio (`VLC / File` with format rescue, `Screen Share`, `URL / YouTube`, `Dual Sync`), `hls.js` + `/api/proxy-stream` fallback, YouTube IFrame sync, iPad Tap-to-Unmute overlay, `.srt`/`.vtt` overlay, and persistent-DOM mini-player.
   - `RoomShell.tsx` & `App.tsx`: Chat-first centered layout expanding to `62%/38%` cinema split on desktop/iPad landscape (`lg:`) and `Theater | Chat` tabs + persistent mini-player on mobile/iPad portrait (`< lg`), `SwipeToast` stack, unread tab title badge, and optional background WebAudio chime.

5. **Checks Passed**
   - `npm --prefix /content/vesper-p2p run typecheck`: exit `0` (0 TypeScript errors across `client` and `server`).
   - `npm --prefix /content/vesper-p2p run build`: exit `0` (`vite build` + `server` `tsc` cleanly emitted `client/dist/` and `server/dist/`).
   - Production server integration & QA verification: verified HTTP routes (`/`, `/room/123456` SPA fallback, `/api/health`, `/api/ice-servers`), SSRF blocking on `/api/proxy-stream`, dual `/ws` signaling & `signal:relay` exchange, `chatStorage` Lamport/persistence checks, `react-dom/server` component renders, and ESM bundle evaluation.

## Remaining (Manual Deployment & Real-Device Testing)

1. **Deploy to Render**: Create/apply the Blueprint from [`render.yaml`](./render.yaml) on Render (`Loismybro/vesper-p2p`, `main` branch, health check `/api/health`).
2. **Optional TURN Configuration**: If peers connect across strict symmetric NAT or cellular CGNAT, set `TURN_URL`, `TURN_USERNAME`, and `TURN_CREDENTIAL` (or `ICE_SERVERS_JSON`) in Render environment variables.
3. **Two-Device Live Browser / iPadOS Safari & VLC Testing**: No headless browser binary (`chromium`/`google-chrome`/`playwright`) was installed in the build container, so interactive two-peer WebRTC media streaming, real iPadOS Safari audio unlock / `On My iPad -> VLC` file picking, and Dual-File Sync should be manually verified across two live devices after deployment.
