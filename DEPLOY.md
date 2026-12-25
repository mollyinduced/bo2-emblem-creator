# Deploying the BO2 Emblem Editor

**Architecture:** the frontend (static files in `docs/`) goes on **Cloudflare Pages**; the
**API** (`server.js`) runs on your **VPS** bound to `127.0.0.1` and is exposed as
`api.yourdomain.com` through a **Cloudflare Tunnel**. The API talks to **MariaDB** locally.

```
  Browser ──► Cloudflare Pages (static: editor, library, panel)
      │
      └─fetch─► api.yourdomain.com ──(Cloudflare Tunnel)──► VPS 127.0.0.1:<port> (server.js) ──► MariaDB
```

Why this shape: Cloudflare Workers/Pages Functions can't open a raw TCP socket to a
self-hosted MariaDB, so a normal Node process on the VPS must be the thing that connects.
The tunnel means the API port is never exposed to the public internet — only Cloudflare
can reach it, and only over HTTPS.

> The **Plutonium folder** buttons only work when the app is run locally on a Windows machine
> (they open *your* game folder). In the cloud they auto-hide — nothing to configure.

---

## 1. MariaDB (on the VPS)

```sql
sudo mysql
CREATE DATABASE emblems CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE USER 'emblem_app'@'127.0.0.1' IDENTIFIED BY 'a-strong-password';
GRANT SELECT, INSERT, UPDATE, DELETE ON emblems.* TO 'emblem_app'@'127.0.0.1';
FLUSH PRIVILEGES;
```
The API creates the `presets` and `submissions` tables automatically on first start
(`schema.sql` has them for reference).

## 2. API (on the VPS)

```bash
git clone <your repo> emblem-editor && cd emblem-editor
npm install                      # pulls mysql2
cp .env.example .env
```

Edit `.env`:
```ini
ADMIN_ID=you
ADMIN_PIN=a-real-pin
HOST=127.0.0.1                   # localhost only — the tunnel reaches it
PORT=49215                       # any free high port you like

DB_DRIVER=mariadb
DB_HOST=127.0.0.1
DB_USER=emblem_app
DB_PASSWORD=a-strong-password
DB_NAME=emblems

# your Pages URLs (both the custom domain and the *.pages.dev preview):
CORS_ORIGIN=https://emblems.yourdomain.com,https://emblem-editor.pages.dev
COOKIE_SAMESITE=None             # frontend + API are different hosts
COOKIE_SECURE=1
COOKIE_DOMAIN=.yourdomain.com    # so app + api subdomains share the cookie
```

Migrate the 8 existing presets into MariaDB (optional, one-time):
```bash
npm run import
```

Run it under a supervisor so it restarts on reboot/crash:
```bash
npm install -g pm2
pm2 start server.js --name emblem-api
pm2 save && pm2 startup
```

## 3. Cloudflare Tunnel (exposes the API without opening a port)

```bash
# install cloudflared, then:
cloudflared tunnel login
cloudflared tunnel create emblem-api
```
Create `~/.cloudflared/config.yml`:
```yaml
tunnel: emblem-api
credentials-file: /root/.cloudflared/<tunnel-id>.json
ingress:
  - hostname: api.yourdomain.com
    service: http://127.0.0.1:49215     # matches PORT in .env
  - service: http_status:404
```
```bash
cloudflared tunnel route dns emblem-api api.yourdomain.com
cloudflared tunnel run emblem-api        # or install as a service:
cloudflared service install
```
Now `https://api.yourdomain.com` reaches your API, proxied by Cloudflare, no firewall port open.

## 4. Frontend → Cloudflare Pages

1. In `docs/shared/config.js` set the API origin:
   ```js
   var API_ORIGIN = "https://api.yourdomain.com";
   ```
2. Push to your repo. In the Cloudflare dashboard → **Workers & Pages → Create → Pages →
   Connect to Git**:
   - **Build command:** *(none)*
   - **Build output directory:** `docs`
3. After the first deploy, add a **custom domain** (e.g. `emblems.yourdomain.com`) under the
   Pages project → Custom domains. Make sure that exact URL (and the `*.pages.dev` one) are in
   `CORS_ORIGIN` on the VPS.

That's it. The editor is at `/`, the library at `/library`, the panel at `/panel`.
Submissions post to the API → MariaDB; approve them in the panel and they appear in the library.

---

## Local development (unchanged)

No database needed. Leave `DB_DRIVER` blank (file-based storage) and just:
```bash
node server.js      # http://localhost:8777
```
`config.js` auto-detects localhost and talks to the same origin, so nothing else changes.

## Notes / hardening

- **Sessions** are in-memory, so a `pm2 restart` logs the admin out. Fine for a single admin;
  if you want them to survive restarts, move `sessions` to a MariaDB table later.
- **Captcha:** set `CAPTCHA_PROVIDER=turnstile` + `CAPTCHA_SECRET` in `.env` and add the
  Turnstile widget to `#subcaptcha` (the client already sends `captchaToken`).
- Keep `.env` and `data/` out of git (already in `.gitignore`).
