/* library.js — browsable preset library at /library */
(function () {
	"use strict";

	function $(id) { return document.getElementById(id); }
	function fileFor(id) { var f = Shapes.file(id); return f ? encodeURI("/" + f) : ""; }
	function toast(msg) {
		var t = $("toast"); t.textContent = msg; t.hidden = false;
		clearTimeout(toast._t); toast._t = setTimeout(function () { t.hidden = true; }, 2200);
	}

	var all = [];

	/* ---- Plutonium folder (shown only when the folder actually exists) ---- */
	function usePluto() { var c = $("usepluto"); return c && c.checked; }
	function openPlutoFolder() {
		EmblemAPI.fetch("/api/plutonium/open", { method: "POST" })
			.then(function (r) { return r.json(); })
			.then(function (j) { if (!j.ok) toast(j.error || "Could not open the folder"); })
			.catch(function () {});
	}
	EmblemAPI.fetch("/api/plutonium").then(function (r) { return r.json(); }).then(function (d) {
		if (!d.available) return;                       // hide the option entirely
		$("plutowrap").hidden = false;
		$("plutowrap").title = "After downloading, opens " + d.dir;
		try { $("usepluto").checked = localStorage.getItem("usePluto") === "1"; } catch (e) {}
		$("usepluto").addEventListener("change", function () {
			try { localStorage.setItem("usePluto", this.checked ? "1" : "0"); } catch (e) {}
		});
	}).catch(function () {});

	function renderCard(p) {
		var card = document.createElement("article");
		card.className = "libcard";
		card.innerHTML =
			'<div class="libthumb"><canvas width="256" height="256"></canvas></div>' +
			'<div class="libmeta">' +
			'  <div class="libname"></div>' +
			'  <div class="libauthor"></div>' +
			'</div>' +
			'<div class="libactions">' +
			'  <a class="btn sm" href="/?preset=' + encodeURIComponent(p.file) + '">Edit</a>' +
			'  <a class="btn sm primary btn-dl" href="' + EmblemAPI.presetUrl(p.file) + '" download>' +
			'    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">' +
			'      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>' +
			'    </svg>Download</a>' +
			'</div>';
		card.querySelector(".libname").textContent = p.name || p.file;
		card.querySelector(".libauthor").textContent = p.author ? "by " + p.author : "";
		// If the Plutonium option is on, open the players folder after downloading.
		card.querySelector(".btn-dl").addEventListener("click", function () { if (usePluto()) openPlutoFolder(); });
		var c = card.querySelector("canvas");

		fetch(EmblemAPI.presetUrl(p.file))
			.then(function (r) { return r.arrayBuffer(); })
			.then(function (buf) {
				var e = Emblem.parse(new Uint8Array(buf));
				var slots = []; for (var i = 0; i < 32; i++) slots.push(i < e.layers.length ? e.layers[i] : null);
				var cx = c.getContext("2d");
				var drawIt = function () { Render.render(cx, slots, fileFor, function () {}); };
				drawIt();
				[150, 400, 800, 1400].forEach(function (t) { setTimeout(drawIt, t); });
				card.querySelector(".libmeta").insertAdjacentHTML("beforeend",
					'<div class="liblayers">' + e.layers.filter(Boolean).length + ' layers</div>');
			})
			.catch(function () { card.classList.add("broken"); });

		return card;
	}

	function draw(list) {
		var g = $("grid");
		g.innerHTML = "";
		list.forEach(function (p) { g.appendChild(renderCard(p)); });
		$("empty").hidden = list.length > 0;
		$("count").textContent = list.length + (list.length === 1 ? " emblem" : " emblems");
	}

	function load() {
		EmblemAPI.fetch("/api/presets").then(function (r) { return r.json(); }).then(function (d) {
			all = (d && d.presets) || [];
			draw(all);
		}).catch(function () { toast("Could not load the library"); });
	}

	$("search").addEventListener("input", function () {
		var q = this.value.trim().toLowerCase();
		draw(!q ? all : all.filter(function (p) {
			return (p.name || "").toLowerCase().indexOf(q) >= 0 || (p.author || "").toLowerCase().indexOf(q) >= 0;
		}));
	});

	// Preload shape art so thumbnails fill in fast.
	(function preload() {
		var ids = Shapes.LIST.map(function (s) { return s.id; }), i = 0;
		(function chunk() {
			var end = Math.min(i + 24, ids.length);
			Render.preload(ids.slice(i, end), fileFor, function () {});
			i = end;
			if (i < ids.length) setTimeout(chunk, 60);
		})();
	})();

	load();
})();
