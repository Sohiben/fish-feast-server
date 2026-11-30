# Fish Feast — Multiplayer Server

Authoritative WebSocket server. It runs the real game loop (movement, eating, bots that
fill empty slots) and broadcasts world state to all connected players. Everyone joins
**one shared arena**.

## Run locally
```bash
cd server
npm install
npm start           # listens on ws://localhost:8080
```
Then open the game with `?server=ws://localhost:8080` (e.g.
`http://localhost:8777/index.html?server=ws://localhost:8080`).

## Deploy (pick one host — all have a free tier)

The client is served from itch.io over **HTTPS**, so the public server URL must be
**wss://** (secure). The hosts below give you that automatically.

### Option A — Render (recommended, simplest)
1. Put this `server/` folder in a GitHub repo.
2. render.com -> **New + > Web Service** -> connect the repo.
3. Runtime **Node**, Build `npm install`, Start `node server.js`. Free plan.
4. Deploy. Your URL is like `https://fish-feast-server.onrender.com` ->
   use **`wss://fish-feast-server.onrender.com`** as the game's server URL.
   (Free Render services sleep after ~15 min idle; first connection wakes it in a few seconds.
   The game falls back to offline AI mode while it wakes.)

### Option B — Fly.io
```bash
fly launch --no-deploy     # uses the Dockerfile
fly deploy
```
URL: `wss://<app>.fly.dev`

### Option C — Your own VPS
```bash
npm install && node server.js
```
Put it behind a TLS reverse proxy (Caddy/Nginx) so it's reachable as `wss://your.domain`.

## Wire it into the game
Set `DEFAULT_SERVER` near the top of `../index.html` to your `wss://` URL, re-zip, and
re-upload to itch.io. Players can also override with `?server=wss://...`.
