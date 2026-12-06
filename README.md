# Handz

**Handz** is accessible contract bridge for the modern web—built around a 10-level progressive bridge curriculum, instant solo play against a fair-information bot, live multiplayer tables with friends or open public rooms, on-command Rules & Solo Advice overlays, BBO/LIN/PBN teaching hand import, and hands-on interactive lessons.

## Features

- **Play Solo (Instant)**: Jump straight into a deal locally against the shared `@handz/shared` game engine and smart fair-information bot—zero login wall, zero latency. Includes **On-Command Help** (Dark Green **Rules** everywhere + Light Green deterministic **Advice** in Solo), **Lesson Hands & BBO Import** (curated hands + BBO Handviewer URL / LIN / PBN import and shareable `/play?deal=...` links), **Deal Inspector** (full 4-hand & trick-by-trick post-hand review), **Auction History**, **Replay from Trick**, **Claim Remaining Tricks**, **Session Score**, and **Hand History**.
- **10-Level Progressive Bridge Curriculum**: Choose any level freely in Solo or Multiplayer to ramp smoothly from live trick-taking basics to full Contract Bridge:

| Level | Title | Key Mechanics |
| :---: | :--- | :--- |
| **1** | Trick Play & Live Counts | Play right away (auto-contract) with large, live-decrementing suit counts (vertical side cards on desktop) |
| **2** | Suit Counts & Bidding | Open starting suit lengths, `1`–`7` level-only auction + strain pick, flat 30/trick + 50 making scoring |
| **3** | HCP & Game Bonus | Full open Fact Sheets (starting suit lengths + HCP) and `+250` Game bonus at level 4+ |
| **4** | Strains & Slams | Minor (20), Major (30), and NT (+10) scoring with 3NT / 4M / 5m games and Small/Grand Slam bonuses |
| **5** | Level & Strain | Direct `1♣`–`7NT` strain bidding in bridge rank order (`♣ < ♦ < ♥ < ♠ < NT`) |
| **6** | Doubles & Redoubles | Challenge opponents with Double (`X`) and Redouble (`XX`) with doubled trick scores, bonuses, and penalties |
| **7** | Vulnerability | Standard 16-board duplicate vulnerability rotation and complete duplicate bridge scoring |
| **8** | Memory Flip | Fact Sheets start open for bidding and Trick 1, then flip hidden after Trick 1 to train card counting |
| **9** | Pass, Bid, Reveal | Fact Sheets start hidden; players may Reveal (`R`) once during the auction, and the first bidder of the final strain declares |
| **10** | Bridge Graduation | Full Contract Bridge with no Fact Sheets, standard declarer rules, and an optional Bidding Guide |

- **Quick Play**: Automatically assigns a balanced contract (`assignAutoContract`) so experienced players can skip the auction and Fact Sheets and jump straight into trick play.
- **Live Multiplayer & Public Open Tables**:
  - **Public Open Tables**: Browse live open rooms with mode, Handz level (`Lvl 1–10`), and seat counts, filter tables, and join in one click.
  - **Private Rooms**: Create unlisted invite-only rooms with shareable 6-character codes (`/room/CODE`), 4-seat compass selection, host **Level / Mode / Kick / Lock / Bot / Return to Lobby** controls, mid-game bot-seat takeover, cumulative **Session Score**, **Claim Remaining Tricks**, safe quick-phrase & optional free chat, and automatic reconnect recovery.
- **Interactive Playable Tutorial**: Guided playable lessons directly on the live table UI covering following suit, trump ("supersuits"), controlling Dummy, Fact Sheets & HCP, level+strain & Doubles, and Pass/Bid/Reveal.

## Monorepo Layout

```text
handz/
├── shared/          # @handz/shared — Pure TypeScript engine (deck, 9-level rules, auction, claim verifier, scoring, sanitization), fair-information bot & Zod WS protocol
├── server/          # @handz/server — Node 22 + Fastify + ws real-time room server, health/lobby API & static SPA host
├── client/          # @handz/client — React 19 + Vite + Tailwind CSS v4 + Framer Motion + Zustand frontend
├── Dockerfile       # Multi-stage Node 22 Alpine single-container production build
├── deploy.sh        # One-command Google Cloud Run deployment script
└── package.json     # npm workspaces root scripts
```

Both Solo mode and Multiplayer mode run the exact same `@handz/shared` game engine. In multiplayer rooms, the server enforces anti-cheat by sanitizing every outgoing `GAME_VIEW` per seat (`sanitizeViewForSeat`) so hidden hands and hidden/flipped Fact Sheets are never leaked.

## Local Development

### Prerequisites

- **Node.js 22+** and **npm 10+**

### Setup & Commands

```bash
# Install dependencies across all workspaces
npm install

# Start shared compiler (watch), Fastify/WS server (:8080), and Vite dev server
npm run dev

# Run unit, bot simulation, and server WebSocket tests
npm test

# Typecheck all workspaces
npm run typecheck

# Build shared, server, and client for production
npm run build
```

In development, the Vite client proxies `/api` and `/ws` requests directly to the local server on `http://localhost:8080`.

## Docker (Local Production Run)

Handz packages the compiled client SPA and Node WebSocket server into a single lightweight container listening on port `8080`:

```bash
# Build the production image
docker build -t handz .

# Run locally on port 8080
docker run --rm -p 8080:8080 handz
```

Once running:
- App: `http://localhost:8080`
- Healthcheck: `http://localhost:8080/api/health`

## Deploy to Google Cloud Run

Deploy directly from source using [`deploy.sh`](./deploy.sh) (requires the [Google Cloud CLI](https://cloud.google.com/sdk/docs/install) authenticated to your GCP project):

```bash
./deploy.sh
```

Override defaults with environment variables as needed:

```bash
SERVICE_NAME=handz REGION=us-west1 PROJECT_ID=handz-bridge-261130 ./deploy.sh
```

You can also pass an optional `ALLOWED_ORIGIN` environment variable (comma-separated list of allowed origins, e.g., `ALLOWED_ORIGIN=https://handz.example.com`) to restrict HTTP CORS and WebSocket `/ws` origins in production. When `ALLOWED_ORIGIN` is unset in production (`NODE_ENV=production`), WebSocket `/ws` upgrades with a cross-origin `Origin` header whose host does not match the request `Host` are rejected with HTTP 403.

`deploy.sh` configures Cloud Run with `--session-affinity`, `--max-instances 1`, `--timeout 3600`, `--memory 512Mi`, and `--port 8080` so in-memory multiplayer WebSocket rooms remain persistent and low-latency with zero external database dependencies.
