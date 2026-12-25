/*
 * import-to-db.js — one-time migration of the file-based library into MariaDB.
 *
 * Reads docs/presets/manifest.json + the .emblem files and any data/submissions,
 * and inserts them through the SAME data layer the server uses (so it respects
 * whatever DB_* you set). Run on the VPS after configuring .env for MariaDB:
 *
 *   DB_DRIVER=mariadb DB_HOST=127.0.0.1 DB_USER=emblem_app DB_PASSWORD=... DB_NAME=emblems \
 *     node scripts/import-to-db.js
 *
 * (or just `npm run import` once those are in .env)
 */
"use strict";

const fs = require("fs");
const path = require("path");
const DB = require("../db");

// Load .env the same way server.js does.
function loadEnv() {
	const out = {};
	const f = path.join(__dirname, "..", ".env");
	if (!fs.existsSync(f)) return out;
	for (const line of fs.readFileSync(f, "utf8").split(/\r?\n/)) {
		const t = line.trim();
		if (!t || t.startsWith("#")) continue;
		const i = t.indexOf("=");
		if (i > 0) out[t.slice(0, i).trim()] = t.slice(i + 1).trim().replace(/^["']|["']$/g, "");
	}
	return out;
}

(async () => {
	const ROOT = path.join(__dirname, "..");
	const ENV = Object.assign({}, loadEnv(), process.env);
	if ((ENV.DB_DRIVER || (ENV.DB_HOST ? "mariadb" : "fs")) !== "mariadb") {
		console.error("Refusing to import: DB_DRIVER is not 'mariadb'. Set your MariaDB env first.");
		process.exit(1);
	}
	const db = DB.create(ENV, { presetsDir: path.join(ROOT, "docs", "presets"), dataDir: path.join(ROOT, "data") });
	await db.init();

	// Presets from manifest.json
	const MANIFEST = path.join(ROOT, "docs", "presets", "manifest.json");
	let presets = [];
	try { presets = JSON.parse(fs.readFileSync(MANIFEST, "utf8")).presets || []; } catch {}
	let okP = 0;
	for (const p of presets) {
		const file = path.join(ROOT, "docs", "presets", p.file);
		if (!fs.existsSync(file)) { console.warn("skip (missing file):", p.file); continue; }
		await db.upsertPreset({ file: p.file, name: p.name || "", author: p.author || "" }, fs.readFileSync(file));
		okP++;
	}

	// Pending submissions from data/
	const SUBS_JSON = path.join(ROOT, "data", "submissions.json");
	let subs = [];
	try { subs = JSON.parse(fs.readFileSync(SUBS_JSON, "utf8")) || []; } catch {}
	let okS = 0;
	for (const s of subs) {
		const file = path.join(ROOT, "data", "submissions", s.id + ".emblem");
		if (!fs.existsSync(file)) { console.warn("skip submission (missing file):", s.id); continue; }
		await db.addSubmission(s, fs.readFileSync(file));
		okS++;
	}

	console.log(`Imported ${okP} preset(s) and ${okS} submission(s) into MariaDB.`);
	process.exit(0);
})().catch(err => { console.error("Import failed:", err.message); process.exit(1); });
