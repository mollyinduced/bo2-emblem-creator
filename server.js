/*
 * server.js — BO2 Emblem Editor
 *
 * Zero-dependency Node server.
 *   /          -> the emblem editor
 *   /library   -> browsable preset library
 *   /panel     -> library management (gated by ID/PIN from .env)
 *   /api/*     -> auth + preset management
 *
 * Run:  node server.js        (PORT env var optional, default 8777)
 */
"use strict";

const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const DB = require("./db");

const ROOT = __dirname;
const WEB = path.join(ROOT, "docs");
const PRESETS_DIR = path.join(WEB, "presets");
// Submissions live OUTSIDE the web root so pending uploads are never publicly served.
const DATA_DIR = path.join(ROOT, "data");

/* ---------------- .env ---------------- */
function loadEnv() {
	const out = {};
	const f = path.join(ROOT, ".env");
	if (!fs.existsSync(f)) return out;
	for (const line of fs.readFileSync(f, "utf8").split(/\r?\n/)) {
		const t = line.trim();
		if (!t || t.startsWith("#")) continue;
		const i = t.indexOf("=");
		if (i < 0) continue;
		out[t.slice(0, i).trim()] = t.slice(i + 1).trim().replace(/^["']|["']$/g, "");
	}
	return out;
}
const ENV = Object.assign({}, loadEnv(), process.env);   // real env wins over .env
const ADMIN_ID = ENV.ADMIN_ID || "admin";
const ADMIN_PIN = ENV.ADMIN_PIN || "1234";
const PORT = parseInt(ENV.PORT || "8777", 10);
const HOST = ENV.HOST || "0.0.0.0";                      // bind 127.0.0.1 on the VPS behind a tunnel

/* ---------------- data layer (fs local / MariaDB in prod) ---------------- */
const db = DB.create(ENV, { presetsDir: PRESETS_DIR, dataDir: DATA_DIR });

/* ---------------- CORS + cookies (cross-origin when the frontend is on Cloudflare Pages) ---------------- */
// Comma-separated allowed origins, e.g. "https://emblems.example.com,https://emblems.pages.dev".
const CORS_ORIGINS = (ENV.CORS_ORIGIN || "").split(",").map(s => s.trim()).filter(Boolean);
const COOKIE_SAMESITE = ENV.COOKIE_SAMESITE || "Strict";  // set "None" for cross-site Pages→API
const COOKIE_SECURE = ENV.COOKIE_SECURE === "1" || COOKIE_SAMESITE.toLowerCase() === "none";
const COOKIE_DOMAIN = ENV.COOKIE_DOMAIN || "";            // e.g. ".example.com"
function corsHeaders(req) {
	const origin = req.headers.origin || "";
	const h = { "Vary": "Origin" };
	if (CORS_ORIGINS.length && CORS_ORIGINS.includes(origin)) {
		h["Access-Control-Allow-Origin"] = origin;
		h["Access-Control-Allow-Credentials"] = "true";
		h["Access-Control-Allow-Methods"] = "GET, POST, PATCH, DELETE, OPTIONS";
		h["Access-Control-Allow-Headers"] = "Content-Type";
		h["Access-Control-Max-Age"] = "86400";
	}
	return h;
}
function sessionCookie(token, clearing) {
	let c = `sid=${clearing ? "" : token}; HttpOnly; Path=/; SameSite=${COOKIE_SAMESITE}`;
	if (COOKIE_SECURE) c += "; Secure";
	if (COOKIE_DOMAIN) c += `; Domain=${COOKIE_DOMAIN}`;
	if (clearing) c += "; Max-Age=0";
	return c;
}

/* ---------------- sessions ---------------- */
const sessions = new Set();           // in-memory tokens (cleared on restart)
function newSession() { const t = crypto.randomBytes(24).toString("hex"); sessions.add(t); return t; }
function cookies(req) {
	const out = {};
	(req.headers.cookie || "").split(";").forEach(c => {
		const i = c.indexOf("=");
		if (i > 0) out[c.slice(0, i).trim()] = decodeURIComponent(c.slice(i + 1).trim());
	});
	return out;
}
function isAuthed(req) { return sessions.has(cookies(req).sid || ""); }

/* ---------------- helpers ---------------- */
const MIME = {
	".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8",
	".png": "image/png", ".jpg": "image/jpeg", ".svg": "image/svg+xml",
	".ico": "image/x-icon", ".emblem": "application/octet-stream"
};
function send(res, code, body, headers) {
	res.writeHead(code, Object.assign({ "Cache-Control": "no-cache" }, res._cors || {}, headers || {}));
	res.end(body);
}
function json(res, code, obj, headers) {
	send(res, code, JSON.stringify(obj), Object.assign({ "Content-Type": MIME[".json"] }, headers || {}));
}
function serveFile(res, file) {
	fs.readFile(file, (err, buf) => {
		if (err) return send(res, 404, "Not found", { "Content-Type": "text/plain" });
		send(res, 200, buf, { "Content-Type": MIME[path.extname(file).toLowerCase()] || "application/octet-stream" });
	});
}
function readBody(req, limit = 8 * 1024 * 1024) {
	return new Promise((resolve, reject) => {
		let len = 0; const chunks = [];
		req.on("data", c => { len += c.length; if (len > limit) { reject(new Error("too large")); req.destroy(); } chunks.push(c); });
		req.on("end", () => resolve(Buffer.concat(chunks)));
		req.on("error", reject);
	});
}
// Only allow simple emblem filenames — blocks path traversal. ('#' is allowed because
// Plutonium names its slot files like "4#emblem.emblem".)
function safePresetName(name) {
	if (typeof name !== "string") return null;
	const base = path.basename(name);
	if (!/^[A-Za-z0-9 #._-]{1,64}\.emblem$/i.test(base)) return null;
	if (base.includes("..")) return null;
	return base;
}

/* ---------------- Plutonium players folder ---------------- */
const PLUTO_DIR = process.env.LOCALAPPDATA
	? path.join(process.env.LOCALAPPDATA, "Plutonium", "storage", "t6", "players")
	: null;
function plutoAvailable() { try { return !!PLUTO_DIR && fs.statSync(PLUTO_DIR).isDirectory(); } catch { return false; } }
let lastPlutoOpen = 0;   // short debounce against rapid double-fires

/*
 * Open the players folder WITHOUT stacking duplicate windows.
 * `explorer.exe <path>` always spawns a new window, so exporting twice leaves two
 * (or more) open. We ask the shell whether a window is already showing that folder
 * and only spawn when there isn't one. Falls back to a plain spawn if PowerShell fails.
 */
let lastPlutoSpawn = 0;
const DEBUG_PLUTO = process.env.DEBUG_PLUTO === "1" || ENV.DEBUG_PLUTO === "1";
/*
 * How long after spawning we assume a window is already open.
 * This is the guard that actually prevents duplicates: the Shell COM lookup below is
 * best-effort (it can't always see windows spawned from a service/background process),
 * so we must not depend on it alone. 60s means a burst of exports yields ONE window,
 * while still letting you re-open the folder later if you closed it.
 */
const SPAWN_SETTLE_MS = 60000;

// Ask the shell whether a window is already showing `dir`.
function folderWindowExists(dir) {
	return new Promise(resolve => {
		const psScript = [
			"$p = $env:TARGET_DIR",
			"$found = $false",
			"try {",
			"  $sh = New-Object -ComObject Shell.Application",
			"  foreach ($w in @($sh.Windows())) {",
			"    try { if ($w.Document.Folder.Self.Path -eq $p) { $w.Visible = $true; $found = $true; break } } catch {}",
			"  }",
			"} catch {}",
			"if ($found) { 'YES' } else { 'NO' }"
		].join("\n");

		let done = false;
		const finish = v => { if (!done) { done = true; resolve(v); } };
		try {
			const ps = require("child_process").spawn(
				"powershell.exe",
				["-NoProfile", "-NonInteractive", "-Command", psScript],
				{ env: Object.assign({}, process.env, { TARGET_DIR: dir }), windowsHide: true }
			);
			let out = "";
			ps.stdout.on("data", d => { out += d.toString(); });
			ps.on("error", () => finish(false));
			ps.on("close", () => finish(/YES/.test(out)));
			setTimeout(() => finish(false), 4000);       // never hang the request
		} catch { finish(false); }
	});
}

async function openFolderOnce(dir) {
	const exists = await folderWindowExists(dir);
	const sinceSpawn = Date.now() - lastPlutoSpawn;
	if (DEBUG_PLUTO) console.log("[pluto] exists=%s sinceSpawn=%dms", exists, sinceSpawn);
	if (exists) return "reused";
	// No window found — but if we just spawned one it may still be materialising.
	if (sinceSpawn < SPAWN_SETTLE_MS) return "settling";
	lastPlutoSpawn = Date.now();
	try {
		require("child_process").spawn("explorer.exe", [dir], { detached: true, stdio: "ignore" }).unref();
	} catch (e) {
		if (DEBUG_PLUTO) console.log("[pluto] spawn failed:", e.message);
		return "failed";
	}
	return "opened";
}
function plutoList() {
	try {
		return fs.readdirSync(PLUTO_DIR)
			.filter(f => f.toLowerCase().endsWith(".emblem"))
			.map(f => {
				let size = 0, mtime = 0;
				try { const st = fs.statSync(path.join(PLUTO_DIR, f)); size = st.size; mtime = st.mtimeMs; } catch {}
				return { file: f, size, mtime };
			})
			.sort((a, b) => a.file.localeCompare(b.file, undefined, { numeric: true }));
	} catch { return []; }
}
/* ---------------- submissions ---------------- */
function clean(v, max) {
	var ctrl = new RegExp("[\u0000-\u001f\u007f]", "g");
	return String(v == null ? "" : v).replace(ctrl, "").trim().slice(0, max);
}

// Simple in-memory rate limit (per IP). Cloudflare + captcha will do the heavy lifting later.
const SUB_LIMIT = 10, SUB_WINDOW_MS = 60 * 60 * 1000;
const subHits = new Map();
function rateLimited(ip) {
	const now = Date.now();
	const hits = (subHits.get(ip) || []).filter(t => now - t < SUB_WINDOW_MS);
	if (hits.length >= SUB_LIMIT) { subHits.set(ip, hits); return true; }
	hits.push(now); subHits.set(ip, hits); return false;
}

/*
 * Captcha hook. Left permissive on purpose: no public domain/keys yet.
 * When deploying behind Cloudflare, set CAPTCHA_PROVIDER + CAPTCHA_SECRET in .env
 * and this will verify the token the client sends as `captchaToken`.
 */
async function captchaOK(token) {
	const provider = (ENV.CAPTCHA_PROVIDER || "").toLowerCase();
	const secret = ENV.CAPTCHA_SECRET || "";
	if (!provider || !secret) return true;                 // disabled locally
	const urls = {
		turnstile: "https://challenges.cloudflare.com/turnstile/v0/siteverify",
		hcaptcha: "https://hcaptcha.com/siteverify",
		recaptcha: "https://www.google.com/recaptcha/api/siteverify"
	};
	const url = urls[provider];
	if (!url) return false;
	try {
		const r = await fetch(url, {
			method: "POST",
			headers: { "Content-Type": "application/x-www-form-urlencoded" },
			body: new URLSearchParams({ secret, response: String(token || "") })
		});
		const j = await r.json();
		return !!j.success;
	} catch { return false; }
}

/* ---------------- routes ---------------- */
const PAGES = {
	"/": path.join(WEB, "app", "index.html"),
	"/library": path.join(WEB, "library", "index.html"),
	"/panel": path.join(WEB, "panel", "index.html")
};

const server = http.createServer(async (req, res) => {
	const url = new URL(req.url, "http://localhost");
	let pathname = decodeURIComponent(url.pathname);
	if (pathname.length > 1 && pathname.endsWith("/")) pathname = pathname.slice(0, -1);

	// CORS: attach headers to every response, answer preflight immediately.
	res._cors = corsHeaders(req);
	if (req.method === "OPTIONS") return send(res, 204, "");

	/* ---- API ---- */
	if (pathname === "/api/session") return json(res, 200, { authed: isAuthed(req) });

	// Plutonium players folder: list / read / write emblems directly.
	if (pathname === "/api/plutonium") {
		if (req.method === "GET") {
			return json(res, 200, { available: plutoAvailable(), dir: PLUTO_DIR || "", files: plutoAvailable() ? plutoList() : [] });
		}
		return json(res, 405, { error: "method not allowed" });
	}
	/* ---- submissions ---- */
	if (pathname === "/api/submissions") {
		// PUBLIC: submit an emblem for review.
		if (req.method === "POST") {
			const ip = (req.headers["cf-connecting-ip"] || req.socket.remoteAddress || "?").toString();
			if (rateLimited(ip)) return json(res, 429, { error: "Too many submissions — try again later." });
			let body;
			try { body = JSON.parse((await readBody(req, 1024 * 1024)).toString("utf8") || "{}"); }
			catch { return json(res, 400, { error: "bad request" }); }

			if (!(await captchaOK(body.captchaToken))) return json(res, 400, { error: "Captcha failed" });

			const username = clean(body.username, 32);
			const title = clean(body.title, 64);
			const description = clean(body.description, 500);
			if (!username) return json(res, 400, { error: "Username is required" });
			if (!title) return json(res, 400, { error: "Title is required" });
			if (typeof body.dataBase64 !== "string") return json(res, 400, { error: "Missing emblem data" });
			const buf = Buffer.from(body.dataBase64, "base64");
			if (buf.length < 1408 || buf.length > 64 * 1024) return json(res, 400, { error: "Not a valid .emblem file" });

			const id = crypto.randomBytes(8).toString("hex");
			await db.addSubmission({ id, username, title, description, size: buf.length, submittedAt: new Date().toISOString() }, buf);
			return json(res, 200, { ok: true, id });
		}

		// ADMIN: list pending submissions.
		if (req.method === "GET") {
			if (!isAuthed(req)) return json(res, 401, { error: "Not signed in" });
			return json(res, 200, { submissions: await db.listSubmissions() });
		}
		return json(res, 405, { error: "method not allowed" });
	}

	// ADMIN: preview a submitted emblem's bytes.
	if (pathname === "/api/submissions/file" && req.method === "GET") {
		if (!isAuthed(req)) return json(res, 401, { error: "Not signed in" });
		const id = String(url.searchParams.get("id") || "");
		if (!/^[a-f0-9]{16}$/.test(id)) return json(res, 400, { error: "bad id" });
		const buf = await db.getSubmissionFile(id);
		if (!buf) return json(res, 404, { error: "not found" });
		return send(res, 200, buf, { "Content-Type": MIME[".emblem"] });
	}

	// ADMIN: approve (move into the library) or reject (discard).
	if ((pathname === "/api/submissions/approve" || pathname === "/api/submissions/reject") && req.method === "POST") {
		if (!isAuthed(req)) return json(res, 401, { error: "Not signed in" });
		let body;
		try { body = JSON.parse((await readBody(req)).toString("utf8") || "{}"); }
		catch { return json(res, 400, { error: "bad request" }); }
		const id = String(body.id || "");
		if (!/^[a-f0-9]{16}$/.test(id)) return json(res, 400, { error: "bad id" });
		const sub = await db.getSubmission(id);
		if (!sub) return json(res, 404, { error: "Submission not found" });

		if (pathname === "/api/submissions/approve") {
			const file = safePresetName(body.file || (sub.title.replace(/[^A-Za-z0-9._-]/g, "") || id) + ".emblem");
			if (!file) return json(res, 400, { error: "Bad target filename" });
			const data = await db.getSubmissionFile(id);
			if (!data) return json(res, 404, { error: "Submission data missing" });
			const entry = { name: clean(body.name, 64) || sub.title, file, author: clean(body.author, 32) || sub.username };
			try { await db.upsertPreset(entry, data); }
			catch (e) { return json(res, 500, { error: "Could not publish: " + e.message }); }
		}

		await db.removeSubmission(id);
		return json(res, 200, { ok: true });
	}

	// Open the players folder in Explorer. We deliberately never write into it —
	// the game owns those files, so the user drops the download in themselves.
	if (pathname === "/api/plutonium/open" && req.method === "POST") {
		// Re-check the folder exists right now — never spawn Explorer blindly.
		if (!plutoAvailable()) {
			return json(res, 404, { error: "Plutonium players folder not found", dir: PLUTO_DIR || "" });
		}
		// First guard: rapid repeat calls.
		const now = Date.now();
		if (now - lastPlutoOpen < 1500) return json(res, 200, { ok: true, dir: PLUTO_DIR, result: "debounced" });
		lastPlutoOpen = now;
		// Second guard: reuse an Explorer window that's already on this folder.
		const result = await openFolderOnce(PLUTO_DIR);
		return json(res, 200, { ok: true, dir: PLUTO_DIR, result: result });
	}
	if (pathname === "/api/plutonium/file" && req.method === "GET") {
		if (!plutoAvailable()) return json(res, 404, { error: "Plutonium players folder not found" });
		const file = safePresetName(url.searchParams.get("name") || "");
		if (!file) return json(res, 400, { error: "Bad filename" });
		const full = path.join(PLUTO_DIR, file);
		if (!full.startsWith(PLUTO_DIR)) return json(res, 403, { error: "forbidden" });
		return serveFile(res, full);
	}

	if (pathname === "/api/login" && req.method === "POST") {
		let body;
		try { body = JSON.parse((await readBody(req)).toString("utf8") || "{}"); }
		catch { return json(res, 400, { error: "bad request" }); }
		const okId = String(body.id || "");
		const okPin = String(body.pin || "");
		// constant-time-ish compare
		const good = okId.length === ADMIN_ID.length && okPin.length === ADMIN_PIN.length &&
			crypto.timingSafeEqual(Buffer.from(okId), Buffer.from(ADMIN_ID)) &&
			crypto.timingSafeEqual(Buffer.from(okPin), Buffer.from(ADMIN_PIN));
		if (!good) return json(res, 401, { error: "Invalid ID or PIN" });
		const t = newSession();
		return json(res, 200, { ok: true }, { "Set-Cookie": sessionCookie(t, false) });
	}

	if (pathname === "/api/logout" && req.method === "POST") {
		sessions.delete(cookies(req).sid || "");
		return json(res, 200, { ok: true }, { "Set-Cookie": sessionCookie("", true) });
	}

	// Serve a preset's bytes (the frontend loads presets through the API so it works
	// whether the static site is same-origin or hosted on Cloudflare Pages).
	if (pathname === "/api/presets/file" && req.method === "GET") {
		const file = safePresetName(url.searchParams.get("file") || "");
		if (!file) return json(res, 400, { error: "bad filename" });
		const buf = await db.getPresetFile(file);
		if (!buf) return json(res, 404, { error: "not found" });
		return send(res, 200, buf, { "Content-Type": MIME[".emblem"], "Content-Disposition": `attachment; filename="${file}"` });
	}

	if (pathname === "/api/presets") {
		if (req.method === "GET") return json(res, 200, { presets: await db.listPresets() });

		if (!isAuthed(req)) return json(res, 401, { error: "Not signed in" });

		if (req.method === "POST") {                       // add / replace a preset
			let body;
			try { body = JSON.parse((await readBody(req)).toString("utf8") || "{}"); }
			catch { return json(res, 400, { error: "bad request" }); }
			const file = safePresetName(body.file);
			if (!file) return json(res, 400, { error: "Filename must be like name.emblem" });
			if (typeof body.dataBase64 !== "string") return json(res, 400, { error: "Missing file data" });
			const buf = Buffer.from(body.dataBase64, "base64");
			if (buf.length < 1408) return json(res, 400, { error: "Not a valid .emblem (too small)" });
			const entry = { name: String(body.name || file.replace(/\.emblem$/i, "")), file, author: String(body.author || "") };
			await db.upsertPreset(entry, buf);
			return json(res, 200, { ok: true, preset: entry });
		}

		if (req.method === "PATCH") {                      // edit metadata / reorder
			let body;
			try { body = JSON.parse((await readBody(req)).toString("utf8") || "{}"); }
			catch { return json(res, 400, { error: "bad request" }); }
			if (Array.isArray(body.order)) {
				await db.reorderPresets(body.order.map(safePresetName).filter(Boolean));
			} else {
				const file = safePresetName(body.file);
				if (!file) return json(res, 400, { error: "bad filename" });
				const ok = await db.updatePresetMeta(file, {
					name: body.name != null ? String(body.name) : null,
					author: body.author != null ? String(body.author) : null
				});
				if (!ok) return json(res, 404, { error: "Preset not found" });
			}
			return json(res, 200, { ok: true });
		}

		if (req.method === "DELETE") {
			let body;
			try { body = JSON.parse((await readBody(req)).toString("utf8") || "{}"); }
			catch { return json(res, 400, { error: "bad request" }); }
			const file = safePresetName(body.file);
			if (!file) return json(res, 400, { error: "bad filename" });
			await db.removePreset(file);
			return json(res, 200, { ok: true });
		}
		return json(res, 405, { error: "method not allowed" });
	}

	/* ---- pages ---- */
	if (PAGES[pathname]) return serveFile(res, PAGES[pathname]);

	/* ---- static ---- */
	const rel = pathname.replace(/^\/+/, "");
	const file = path.join(WEB, rel);
	if (!file.startsWith(WEB)) return send(res, 403, "Forbidden", { "Content-Type": "text/plain" });
	fs.stat(file, (err, st) => {
		if (err || !st.isFile()) return send(res, 404, "Not found", { "Content-Type": "text/plain" });
		serveFile(res, file);
	});
});

db.init().then(() => {
	server.listen(PORT, HOST, () => {
		console.log(`BO2 Emblem Editor running (db: ${db.driver}, bind ${HOST}:${PORT}):
  Editor   http://localhost:${PORT}/
  Library  http://localhost:${PORT}/library
  Panel    http://localhost:${PORT}/panel   (ID/PIN from .env)`);
	});
}).catch(err => {
	console.error("Failed to initialise data layer:", err.message);
	process.exit(1);
});
