# SHRINKR — Long links, made small.

A calm, developer-grade URL shortener web app built from the **Stitch** design system and assets, powered by a lightweight **Node.js + SQLite** backend with real redirect tracking and an interactive **3D Link Pulse** analytics dashboard.

---

## Features

- **Dynamic Animated Home** — Ambient grid, cursor-tracking spotlight, floating particle canvas, 3D tilt/float studio render, typewriter subtitle, live compression telemetry bar, and quick-try sample URL chips.
- **Strict URL Validation (Frontend + Backend)** — Auto-prepends `https://`, rejects empty input, spaces, `javascript:` / `data:` / `file:` schemes, missing domain endings, `localhost`, private network IPs, SHRINKR's own short links, and unresolvable fake domains via server-side DNS lookup. Preserves typed text on error with clear red inline feedback.
- **Instant Result State** — Shows the generated short URL, character reduction percentage, one-click clipboard copy confirmation, and direct redirect test link.
- **My Links Dashboard** — Scoped privately to each browser via a signed `HttpOnly` anonymous cookie (`shrinkr_uid`), while short links work publicly for everyone. Supports search, Date / Clicks sorting, copy, open, delete, and real empty/loading/error states.
- **Link Pulse (Wave Analytics)** — Smooth 60fps HiDPI Canvas layered area wave chart of real clicks over time for the top 5 locations + `Other` (`24h`, `7d`, `30d` filters + removable selected-link chip). Gently ripples in place like slow water, pauses on hover/tap or when off-screen, and respects `prefers-reduced-motion`. Includes 3 stat cards (**Short links created**, **Human clicks**, **Total clicks** with previous-period change) and an animated **Clicks by device** donut chart (`Desktop`, `Mobile`, `Tablet`).
- **Privacy-First Persistence** — Stores links and click events in SQLite (`node:sqlite`, WAL mode). Resolves city/country on the server at click time (via proxy geo headers or best-effort lookup) and immediately discards the IP address; falls back to `Unknown`. Marks known bots so **Human clicks** stay clean.
- **Production Controls** — Collision-safe short code generation, sliding-window rate limiting (`429 Retry-After`), security headers, friendly branded 404 page, and environment variable configuration.

---

## Screenshots & Section Previews

> Replace each placeholder path below with your screenshot image (e.g., inside `docs/screenshots/`).

### 1. Home

<!-- Add your Home section screenshot below -->
![Home Screenshot](https://github.com/Ayush11042005/SHRINKR/blob/main/Screenshot%202027-01-01%20165259.png?raw=true)

*Hero section with dynamic animations, live URL compression bar, floating 3D aperture visual, recent links table, and 3-step workflow.*

---

### 2. Result State

<!-- Add your Result State section screenshot below -->
![[Result State Screenshot](https://github.com/Ayush11042005/SHRINKR/blob/main/Screenshot%202027-01-01%20165349.png?raw=true)

*Confirmation card showing the original URL, compressed short link, character reduction percentage, copy button, and redirect test action.*

---

### 3. My Links

<!-- Add your My Links section screenshot below -->
![My Links Screenshot](https://github.com/Ayush11042005/SHRINKR/blob/d22f8ff200920ca2991c18e774d5b194f15c9600/Screenshot%202027-01-01%20171725.png)

*Manageable links table scoped to your browser with live counters, search filter, Date/Clicks sorting, click-share bars, copy, open, and delete controls.*

---

### 4. Link Pulse

<!-- Add your Link Pulse section screenshot below -->
![Link Pulse Screenshot](https://github.com/Ayush11042005/SHRINKR/blob/main/Screenshot%202027-01-01%20165326.png?raw=true)

*Smooth layered wave area chart showing real clicks over time by location (top 5 + Other), with 24h / 7d / 30d filters, removable link chip, 3 stat cards with deltas, and an animated device donut chart.*

---

## Setup

**Requirements:** Node.js **22.5+** (uses built-in `node:sqlite`, zero external npm install required).

1. Copy the example environment file:
   ```bash
   cp .env.example .env
   ```
   *(On Windows PowerShell: `Copy-Item .env.example .env`)*
2. Set a strong random `COOKIE_SECRET` and your public `BASE_URL` in `.env`.
3. Start the server:
   ```bash
   npm start
   ```
   For auto-reload during development:
   ```bash
   npm run dev
   ```
4. Open **http://localhost:8000**.

---

## Environment Variables

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` | `8000` | HTTP server port |
| `BASE_URL` | `http://localhost:8000` | Public base URL used for generated short links & self-link blocking |
| `COOKIE_SECRET` | random per boot | HMAC secret for signing anonymous browser ID cookies (**must be set in production**) |
| `DB_PATH` | `./data/shrinkr.db` | Path to persistent SQLite database file |
| `RATE_LIMIT_MAX` | `20` | Max link creations allowed per rate-limit window per browser |
| `RATE_LIMIT_WINDOW_MS` | `60000` | Rate-limit window length in milliseconds |
| `ENABLE_DNS_CHECK` | `true` | Toggle server-side DNS lookup for fake/non-existent domains |

---

## Testing

Run the automated test suite:

```bash
npm test
```

Tests verify:
- Valid URL normalization & auto `https://` prefixing
- Rejection of empty input, spaces, `javascript:` / `data:` / `file:` / `ftp:` schemes, missing TLDs, `localhost`, private IP ranges, and self links
- DNS lookup failure handling (`"We couldn't find this website. Check the spelling."`)
- SQLite persistence across database close/reopen and short-code collision retries
- Privacy verification (no IP or user-agent columns stored in `clicks`)
- Anonymous browser ID isolation across users
- Public redirects (`302`) and real click recording (`24h`, `7d`, `30d` analytics)
- Rate limiting (`429` with `Retry-After`)
- Branded `404` responses for unknown short codes

---

## Deployment

1. Provision a Node.js **22.5+** host with a persistent volume for `data/shrinkr.db` (e.g., Railway, Fly.io, Render, or a VPS with systemd/PM2).
2. Set production environment variables:
   - `NODE_ENV=production`
   - `PORT=8000` (or the platform's assigned port)
   - `BASE_URL=https://your-domain.com`
   - `COOKIE_SECRET=<long-random-secret>`
   - `DB_PATH=/data/shrinkr.db`
3. Put HTTPS/TLS termination in front of Node (Cloudflare, Caddy, Nginx, or platform proxy) so signed cookies get the `Secure` flag automatically via `BASE_URL=https://...`.
4. Health check endpoint: `GET /health` returns `{ "status": "ok" }`.

---

## Project Structure

```text
.
├── server.js                           # HTTP server, API routes, public redirects & static serving
├── lib/
│   ├── db.js                           # Persistent SQLite store (links & clicks) + analytics aggregation
│   ├── validate.js                     # Shared URL validation & DNS lookup (SSRF-safe)
│   ├── security.js                     # Signed anonymous cookies, rate limiter, referrer/device helpers
│   └── env.js                          # Minimal .env loader
├── index.html                          # Responsive SPA (Home, Result, My Links, Link Pulse, 404)
├── styles.css                          # Design tokens, animations & validation styling
├── app.js                              # Frontend routing, validation, API integration & animations
├── link-pulse.js                       # Smooth 60fps Canvas wave chart + animated device donut chart
├── assets/
│   ├── hero-illustration.png           # Extracted 3D aperture render
│   ├── empty-state-illustration.png    # Extracted matte navy link ring
│   └── not-found-illustration.png      # Extracted disconnected prism
├── tests/
│   └── shrinkr.test.js                 # Automated Node test suite
├── .env.example                        # Environment variable template
├── package.json
└── README.md
```

---

## Design System

| Token | Value | Usage |
| --- | --- | --- |
| Background | `#0A0F1C` | App canvas |
| Surface | `#121A2B` | Panels, cards, tables |
| Surface Elevated | `#182338` | Hover rows & active controls |
| Border | `#24304A` | Structural 1px dividers |
| Primary | `#7FB2F0` | Primary actions & active states |
| Success | `#4ADE80` | Copy confirmation & positive feedback |
| Error | `#F87171` | Validation errors & 404 indicators |

Typography uses **Space Grotesk** (headings), **Inter** (UI labels & body), **JetBrains Mono** (URLs & metrics), and **Material Symbols Outlined** (icons).

---

## License

Built for the **SHRINKR** project using Stitch-generated assets.
