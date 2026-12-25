/*
 * db.js — pluggable data layer for presets + submissions.
 *
 *   Local dev  (default): "fs" driver — presets in docs/presets + manifest.json,
 *                          submissions in data/ (exactly the old behaviour).
 *   Production (VPS)     : "mariadb" driver — everything in MariaDB via mysql2.
 *
 * Selected by env: set DB_DRIVER=mariadb (or provide DB_HOST) to use MariaDB.
 * The mysql2 package is only require()d when the mariadb driver is active, so
 * local dev stays zero-dependency.
 *
 * Every method is async and returns the same shapes regardless of driver, so
 * server.js never needs to know which backend is live.
 */
"use strict";

const fs = require("fs");
const path = require("path");

function makeFsDriver(opts) {
	const PRESETS_DIR = opts.presetsDir;
	const MANIFEST = path.join(PRESETS_DIR, "manifest.json");
	const DATA_DIR = opts.dataDir;
	const SUBS_DIR = path.join(DATA_DIR, "submissions");
	const SUBS_JSON = path.join(DATA_DIR, "submissions.json");

	function readManifest() {
		try { const m = JSON.parse(fs.readFileSync(MANIFEST, "utf8")); return Array.isArray(m.presets) ? m.presets : []; }
		catch { return []; }
	}
	function writeManifest(list) {
		fs.mkdirSync(PRESETS_DIR, { recursive: true });
		fs.writeFileSync(MANIFEST, JSON.stringify({ presets: list }, null, "\t") + "\n");
	}
	function readSubs() {
		try { const s = JSON.parse(fs.readFileSync(SUBS_JSON, "utf8")); return Array.isArray(s) ? s : []; }
		catch { return []; }
	}
	function writeSubs(list) {
		fs.mkdirSync(DATA_DIR, { recursive: true });
		fs.writeFileSync(SUBS_JSON, JSON.stringify(list, null, "\t") + "\n");
	}

	return {
		async init() { fs.mkdirSync(PRESETS_DIR, { recursive: true }); fs.mkdirSync(SUBS_DIR, { recursive: true }); },

		async listPresets() { return readManifest(); },
		async getPresetFile(file) {
			try { return fs.readFileSync(path.join(PRESETS_DIR, file)); } catch { return null; }
		},
		async upsertPreset(entry, data) {
			fs.mkdirSync(PRESETS_DIR, { recursive: true });
			fs.writeFileSync(path.join(PRESETS_DIR, entry.file), data);
			const list = readManifest();
			const i = list.findIndex(p => p.file === entry.file);
			if (i >= 0) list[i] = entry; else list.push(entry);
			writeManifest(list);
		},
		async updatePresetMeta(file, meta) {
			const list = readManifest();
			const p = list.find(x => x.file === file);
			if (!p) return false;
			if (meta.name != null) p.name = meta.name;
			if (meta.author != null) p.author = meta.author;
			writeManifest(list);
			return true;
		},
		async reorderPresets(order) {
			const list = readManifest();
			const byFile = new Map(list.map(p => [p.file, p]));
			const next = order.map(f => byFile.get(f)).filter(Boolean);
			list.forEach(p => { if (!next.includes(p)) next.push(p); });
			writeManifest(next);
		},
		async removePreset(file) {
			writeManifest(readManifest().filter(p => p.file !== file));
			try { fs.unlinkSync(path.join(PRESETS_DIR, file)); } catch {}
		},

		async listSubmissions() { return readSubs(); },
		async getSubmission(id) { return readSubs().find(s => s.id === id) || null; },
		async getSubmissionFile(id) {
			try { return fs.readFileSync(path.join(SUBS_DIR, id + ".emblem")); } catch { return null; }
		},
		async addSubmission(meta, data) {
			fs.mkdirSync(SUBS_DIR, { recursive: true });
			fs.writeFileSync(path.join(SUBS_DIR, meta.id + ".emblem"), data);
			const list = readSubs();
			list.unshift(meta);
			writeSubs(list);
		},
		async removeSubmission(id) {
			writeSubs(readSubs().filter(s => s.id !== id));
			try { fs.unlinkSync(path.join(SUBS_DIR, id + ".emblem")); } catch {}
		}
	};
}

function makeMariaDriver(env) {
	// Lazy require — only needed when this driver is chosen.
	let mysql;
	try { mysql = require("mysql2/promise"); }
	catch (e) { throw new Error("DB_DRIVER=mariadb but the 'mysql2' package isn't installed. Run: npm install mysql2"); }

	const pool = mysql.createPool({
		host: env.DB_HOST || "127.0.0.1",
		port: parseInt(env.DB_PORT || "3306", 10),
		user: env.DB_USER || "root",
		password: env.DB_PASSWORD || "",
		database: env.DB_NAME || "emblems",
		waitForConnections: true,
		connectionLimit: parseInt(env.DB_POOL || "8", 10),
		charset: "utf8mb4"
	});

	return {
		async init() {
			await pool.query(`CREATE TABLE IF NOT EXISTS presets (
				file        VARCHAR(80)  NOT NULL PRIMARY KEY,
				name        VARCHAR(120) NOT NULL DEFAULT '',
				author      VARCHAR(80)  NOT NULL DEFAULT '',
				sort_order  INT          NOT NULL DEFAULT 0,
				data        MEDIUMBLOB   NOT NULL,
				created_at  TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP
			) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
			await pool.query(`CREATE TABLE IF NOT EXISTS submissions (
				id           CHAR(16)     NOT NULL PRIMARY KEY,
				username     VARCHAR(64)  NOT NULL DEFAULT '',
				title        VARCHAR(120) NOT NULL DEFAULT '',
				description  VARCHAR(600) NOT NULL DEFAULT '',
				size         INT          NOT NULL DEFAULT 0,
				data         MEDIUMBLOB   NOT NULL,
				submitted_at TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP
			) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
		},

		async listPresets() {
			const [rows] = await pool.query("SELECT file, name, author FROM presets ORDER BY sort_order ASC, created_at ASC");
			return rows;
		},
		async getPresetFile(file) {
			const [rows] = await pool.query("SELECT data FROM presets WHERE file = ? LIMIT 1", [file]);
			return rows.length ? rows[0].data : null;
		},
		async upsertPreset(entry, data) {
			const [[{ mx }]] = await pool.query("SELECT COALESCE(MAX(sort_order), 0) AS mx FROM presets");
			await pool.query(
				`INSERT INTO presets (file, name, author, sort_order, data) VALUES (?, ?, ?, ?, ?)
				 ON DUPLICATE KEY UPDATE name = VALUES(name), author = VALUES(author), data = VALUES(data)`,
				[entry.file, entry.name || "", entry.author || "", (mx || 0) + 1, data]
			);
		},
		async updatePresetMeta(file, meta) {
			const [r] = await pool.query(
				"UPDATE presets SET name = COALESCE(?, name), author = COALESCE(?, author) WHERE file = ?",
				[meta.name != null ? meta.name : null, meta.author != null ? meta.author : null, file]
			);
			return r.affectedRows > 0;
		},
		async reorderPresets(order) {
			for (let i = 0; i < order.length; i++) {
				await pool.query("UPDATE presets SET sort_order = ? WHERE file = ?", [i, order[i]]);
			}
		},
		async removePreset(file) { await pool.query("DELETE FROM presets WHERE file = ?", [file]); },

		async listSubmissions() {
			const [rows] = await pool.query(
				"SELECT id, username, title, description, size, submitted_at AS submittedAt FROM submissions ORDER BY submitted_at DESC"
			);
			return rows;
		},
		async getSubmission(id) {
			const [rows] = await pool.query("SELECT id, username, title, description FROM submissions WHERE id = ? LIMIT 1", [id]);
			return rows.length ? rows[0] : null;
		},
		async getSubmissionFile(id) {
			const [rows] = await pool.query("SELECT data FROM submissions WHERE id = ? LIMIT 1", [id]);
			return rows.length ? rows[0].data : null;
		},
		async addSubmission(meta, data) {
			await pool.query(
				"INSERT INTO submissions (id, username, title, description, size, data) VALUES (?, ?, ?, ?, ?, ?)",
				[meta.id, meta.username, meta.title, meta.description, meta.size, data]
			);
		},
		async removeSubmission(id) { await pool.query("DELETE FROM submissions WHERE id = ?", [id]); }
	};
}

function create(env, opts) {
	const driver = ((env.DB_DRIVER || (env.DB_HOST ? "mariadb" : "fs")) || "fs").toLowerCase();
	const db = driver === "mariadb" ? makeMariaDriver(env) : makeFsDriver(opts);
	db.driver = driver;
	return db;
}

module.exports = { create };
