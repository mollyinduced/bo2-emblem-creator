/*
 * config.js — one place that decides WHERE the API lives.
 *
 * Local dev / all-on-one-VPS:  API is same-origin  → API_BASE = ""
 * Cloudflare Pages deployment:  the static site and the API are different origins,
 *   so set API_ORIGIN below to your API host (the VPS behind a Cloudflare Tunnel).
 *
 * Everything else in the app calls EmblemAPI.api(path) / EmblemAPI.fetch(path) /
 * EmblemAPI.presetUrl(file), so this is the ONLY line you edit when you deploy.
 * (Named EmblemAPI to avoid clashing with `Emblem` = the binary parser in emblem.js.)
 */
window.EmblemAPI = (function () {
	// ↓↓↓ SET THIS when you deploy the frontend to Cloudflare Pages ↓↓↓
	var API_ORIGIN = "";              // e.g. "https://api.youremblems.com"  (no trailing slash)

	var host = location.hostname;
	var isLocal = host === "localhost" || host === "127.0.0.1" || host === "";
	// Same-origin when local or when no override is set; otherwise talk to the API host.
	var API_BASE = (API_ORIGIN && !isLocal) ? API_ORIGIN.replace(/\/+$/, "") : "";

	function api(p) { return API_BASE + p; }
	function fetchApi(p, opts) {
		opts = opts || {};
		opts.credentials = "include";   // send the session cookie cross-origin
		return fetch(api(p), opts);
	}
	function presetUrl(file) { return API_BASE + "/api/presets/file?file=" + encodeURIComponent(file); }

	return { API_BASE: API_BASE, api: api, fetch: fetchApi, presetUrl: presetUrl };
})();
