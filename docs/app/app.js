/* app.js — BO2 Emblem Editor controller */
(function () {
	"use strict";

	// Shape PNGs live one level up in ../emblems/. Encode for spaces/quotes.
	function fileFor(id) {
		var f = Shapes.file(id);
		return f ? encodeURI("/" + f) : "";
	}

	var MAX = Emblem.MAX_LAYERS;
	var DEFAULT_SHAPE = 0; // provisional; first catalogue entry

	// State: stack[0] = back layer, last = front. (Matches how the game packs slots.)
	var state = { stack: [], sel: -1, name: "Emblem_1" };

	var canvas = document.getElementById("canvas");
	var ctx = canvas.getContext("2d");

	function $(id) { return document.getElementById(id); }
	function toast(msg) {
		var t = $("toast"); t.textContent = msg; t.hidden = false;
		clearTimeout(toast._t); toast._t = setTimeout(function () { t.hidden = true; }, 2200);
	}

	/* ---- Model <-> slots ---- */
	function toSlots() {
		var slots = [];
		for (var i = 0; i < MAX; i++) slots.push(i < state.stack.length ? state.stack[i] : null);
		return slots;
	}
	function fromSlots(layers) {
		state.stack = layers.filter(function (l) { return l; });
	}

	/* ---- Rendering ---- */
	var redrawQueued = false;
	function draw() {
		Render.render(ctx, toSlots(), fileFor, scheduleRedraw);
	}
	function scheduleRedraw() {
		if (redrawQueued) return;
		redrawQueued = true;
		requestAnimationFrame(function () { redrawQueued = false; draw(); refreshThumbs(); });
	}

	function refreshThumbs() {
		var items = $("layers").children;
		for (var i = 0; i < items.length; i++) {
			var idx = +items[i].dataset.idx;
			var c = items[i].querySelector("canvas");
			if (c && !c._done) {
				Render.renderThumb(c.getContext("2d"), state.stack[idx], fileFor, scheduleRedraw);
			}
		}
	}

	/* ---- Layer list UI ---- */
	function refreshLayers() {
		var ul = $("layers");
		ul.innerHTML = "";
		// front (last) at top
		for (var i = state.stack.length - 1; i >= 0; i--) {
			(function (i) {
				var L = state.stack[i];
				var li = document.createElement("li");
				li.className = "layer" + (i === state.sel ? " selected" : "");
				li.dataset.idx = i;
				var c = document.createElement("canvas"); c.width = c.height = 34;
				var nm = document.createElement("span"); nm.className = "lname";
				// "Layer N" matches the game's numbering (slot 0 = Layer 1 = bottom).
				nm.innerHTML = '<b class="lnum">' + (i + 1) + '</b> ' + Shapes.name(L.id) +
					' <span class="lid">#' + L.id + '</span>';
				var mv = document.createElement("div"); mv.className = "lmove";
				var up = document.createElement("button"); up.innerHTML = "&#9650;"; up.title = "Bring forward";
				var dn = document.createElement("button"); dn.innerHTML = "&#9660;"; dn.title = "Send back";
				up.onclick = function (e) { e.stopPropagation(); move(i, +1); };
				dn.onclick = function (e) { e.stopPropagation(); move(i, -1); };
				mv.appendChild(up); mv.appendChild(dn);
				li.appendChild(c); li.appendChild(nm); li.appendChild(mv);
				li.onclick = function () { select(i); };
				ul.appendChild(li);
				Render.renderThumb(c.getContext("2d"), L, fileFor, scheduleRedraw);
			})(i);
		}
		$("layercount").textContent = state.stack.length + " / " + MAX + " layers";
	}

	function select(i) {
		state.sel = i;
		refreshLayers();
		updateProps();
	}

	function move(i, dir) {
		var j = i + dir;
		if (j < 0 || j >= state.stack.length) return;
		var t = state.stack[i]; state.stack[i] = state.stack[j]; state.stack[j] = t;
		if (state.sel === i) state.sel = j; else if (state.sel === j) state.sel = i;
		refreshLayers(); draw();
	}

	/* ---- Props panel ---- */
	function cur() { return state.sel >= 0 ? state.stack[state.sel] : null; }

	function hex2(n) { n = Math.round(n * 255); return (n < 16 ? "0" : "") + n.toString(16).toUpperCase(); }
	function updateProps() {
		var L = cur();
		$("props").hidden = !L;
		if (!L) return;
		Render.renderThumb($("shape-thumb").getContext("2d"), L, fileFor, scheduleRedraw);
		$("shape-name").textContent = Shapes.name(L.id);
		$("color").value = "#" + hex2(L.r) + hex2(L.g) + hex2(L.b);
		$("hex").value = "#" + hex2(L.r) + hex2(L.g) + hex2(L.b) + hex2(L.a);
		set("alpha", L.a); $("v-alpha").textContent = Math.round(L.a * 100) + "%";
		set("x", L.x); $("v-x").textContent = L.x.toFixed(2);
		set("y", L.y); $("v-y").textContent = L.y.toFixed(2);
		set("sx", L.scaleX); $("v-sx").textContent = Math.pow(2, L.scaleX).toFixed(2) + "×";
		set("sy", L.scaleY); $("v-sy").textContent = Math.pow(2, L.scaleY).toFixed(2) + "×";
		set("rot", L.rotation); $("v-rot").textContent = Math.round(L.rotation) + "°";
		$("outlined").checked = L.outlined;
		$("flipped").checked = L.flipped;
	}
	function set(id, v) { $(id).value = v; }

	/* ---- Add / delete / duplicate ---- */
	function addLayer(id) {
		if (state.stack.length >= MAX) { toast("Layer limit reached (32)"); return; }
		var L = Emblem.newLayer(id != null ? id : DEFAULT_SHAPE);
		state.stack.push(L);
		select(state.stack.length - 1);
		draw();
	}
	function del() {
		if (state.sel < 0) return;
		state.stack.splice(state.sel, 1);
		state.sel = Math.min(state.sel, state.stack.length - 1);
		refreshLayers(); updateProps(); draw();
	}
	function duplicate() {
		var L = cur(); if (!L) return;
		if (state.stack.length >= MAX) { toast("Layer limit reached (32)"); return; }
		var copy = JSON.parse(JSON.stringify(L));
		state.stack.splice(state.sel + 1, 0, copy);
		select(state.sel + 1);
		draw();
	}

	/* ---- Import / export ---- */
	function download(bytes, filename) {
		var blob = new Blob([bytes], { type: "application/octet-stream" });
		var a = document.createElement("a");
		a.href = URL.createObjectURL(blob); a.download = filename;
		document.body.appendChild(a); a.click();
		setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
	}
	function loadEmblemBytes(bytes, name) {
		try {
			var e = Emblem.parse(bytes);
			fromSlots(e.layers);
			// Derive the slot number from the emblem name (Emblem_N) or header index.
			var m = /(\d+)/.exec(name || e.name || "");
			if (m) $("slot").value = Math.max(1, parseInt(m[1], 10) || 1);
			state.sel = state.stack.length ? state.stack.length - 1 : -1;
			refreshLayers(); updateProps(); draw();
			toast("Loaded " + state.stack.length + " layer(s)");
		} catch (err) { toast("Load failed: " + err.message); }
	}
	function importFile(file) {
		var fr = new FileReader();
		fr.onload = function () { loadEmblemBytes(new Uint8Array(fr.result), null); };
		fr.readAsArrayBuffer(file);
	}

	/* ---- Library ---- */
	function buildLibrary() {
		var list = $("library-list");
		EmblemAPI.fetch("/api/presets").then(function (r) { return r.json(); }).then(function (data) {
			var presets = (data && data.presets) || [];
			if (!presets.length) { list.innerHTML = '<div class="library-empty">No presets yet</div>'; return; }
			list.innerHTML = "";
			presets.forEach(function (p) {
				var card = document.createElement("div"); card.className = "preset"; card.title = p.name;
				var c = document.createElement("canvas"); c.width = c.height = 180;
				var nm = document.createElement("span"); nm.className = "pn"; nm.textContent = p.name;
				card.appendChild(c); card.appendChild(nm);
				if (p.author) { var a = document.createElement("span"); a.className = "pa"; a.textContent = "by " + p.author; card.appendChild(a); }
				list.appendChild(card);
				fetch(EmblemAPI.presetUrl(p.file)).then(function (r) { return r.arrayBuffer(); }).then(function (buf) {
					var e = Emblem.parse(new Uint8Array(buf));
					var slots = []; for (var i = 0; i < 32; i++) slots.push(i < e.layers.length ? e.layers[i] : null);
					var cx = c.getContext("2d");
					function renderThumb() { Render.render(cx, slots, fileFor, function () {}); }
					renderThumb();
					// re-render a few times as shape images finish loading (no perpetual loop)
					[120, 350, 700, 1200, 2000].forEach(function (t) { setTimeout(renderThumb, t); });
					card.onclick = function () { loadEmblemBytes(new Uint8Array(buf), p.name); };
				}).catch(function () {});
			});
		}).catch(function () { list.innerHTML = '<div class="library-empty">Library unavailable</div>'; });
	}
	function initLibrary() {
		var lib = $("library"), btn = $("lib-toggle");
		try { if (localStorage.getItem("libCollapsed") === "1") lib.classList.add("collapsed"); } catch (e) {}
		btn.innerHTML = lib.classList.contains("collapsed") ? "&raquo;" : "&laquo;";
		btn.onclick = function () {
			lib.classList.toggle("collapsed");
			var col = lib.classList.contains("collapsed");
			btn.innerHTML = col ? "&raquo;" : "&laquo;";
			btn.title = col ? "Expand library" : "Collapse library";
			try { localStorage.setItem("libCollapsed", col ? "1" : "0"); } catch (e) {}
		};
		buildLibrary();
	}
	function currentSlot() { return Math.max(1, Math.min(99, parseInt($("slot").value, 10) || 1)); }
	function usePluto() { return $("usepluto") && $("usepluto").checked; }
	function bytesToB64(bytes) {
		var s = ""; for (var i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
		return btoa(s);
	}
	function exportEmblem(raw) {
		var slots = toSlots();
		var slot = currentSlot();
		var name = "Emblem_" + slot;
		if (raw) {
			download(Emblem.buildBlock(slots), name + "_block.bin");
			return toast("Exported raw block");
		}
		var bytes = Emblem.buildFile(slots, name, slot);
		var filename = slot + "#emblem.emblem";
		download(bytes, filename);
		if (usePluto()) {
			// Download normally, then open the game folder so you can drop it in yourself.
			// (We never write into that folder — the game owns those files.)
			openPlutoFolder(function (j) {
				if (!j) return toast("Downloaded " + filename);
				if (!j.ok) return toast(j.error || "Could not open folder");
				toast("Downloaded " + filename + (j.result === "opened" ? " — folder opened" : " — folder already open"));
			});
		} else {
			toast("Exported " + filename);
		}
	}

	/* ---- Submit for review ---- */
	function openSubmit() {
		if (!state.stack.length) return toast("Add some layers first");
		$("suberr").hidden = true;
		$("sublayers").textContent = state.stack.length + " layers will be submitted";
		$("submitmodal").hidden = false;
		// preview the emblem as it will be submitted
		var cx = $("subcanvas").getContext("2d");
		var d = function () { Render.render(cx, toSlots(), fileFor, function () {}); };
		d(); [120, 400, 900].forEach(function (t) { setTimeout(d, t); });
		setTimeout(function () { $("subuser").focus(); }, 50);
	}
	function closeSubmit() { $("submitmodal").hidden = true; }
	$("btn-submit").onclick = openSubmit;
	$("subclose").onclick = closeSubmit;
	$("submitmodal").addEventListener("click", function (e) { if (e.target === this) closeSubmit(); });

	$("subform").addEventListener("submit", function (e) {
		e.preventDefault();
		var err = $("suberr"); err.hidden = true;
		var slot = currentSlot();
		var bytes = Emblem.buildFile(toSlots(), "Emblem_" + slot, slot);
		var payload = {
			username: $("subuser").value,
			title: $("subtitle").value,
			description: $("subdesc").value,
			dataBase64: bytesToB64(bytes)
			// captchaToken: <token>   // added once a captcha provider is configured
		};
		EmblemAPI.fetch("/api/submissions", {
			method: "POST", headers: { "Content-Type": "application/json" },
			body: JSON.stringify(payload)
		}).then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
			.then(function (res) {
				if (!res.ok) { err.textContent = res.j.error || "Submission failed"; err.hidden = false; return; }
				closeSubmit();
				$("subform").reset();
				toast("Submitted for review — thanks!");
			})
			.catch(function () { err.textContent = "Server unreachable"; err.hidden = false; });
	});

	/* ---- Plutonium folder ---- */
	var plutoDir = "";
	var plutoOpenInFlight = false;   // never let one export fire two open requests
	function openPlutoFolder(after) {
		if (plutoOpenInFlight) return;
		plutoOpenInFlight = true;
		EmblemAPI.fetch("/api/plutonium/open", { method: "POST" })
			.then(function (r) { return r.json(); })
			.then(function (j) { if (after) after(j); })
			.catch(function () { if (after) after(null); })
			.then(function () { setTimeout(function () { plutoOpenInFlight = false; }, 1200); });
	}
	function initPluto() {
		EmblemAPI.fetch("/api/plutonium").then(function (r) { return r.json(); }).then(function (d) {
			if (!d.available) return;                       // hide the option if the folder isn't there
			plutoDir = d.dir;
			$("plutowrap").hidden = false;
			$("plutodir").textContent = d.dir;
			try { $("usepluto").checked = localStorage.getItem("usePluto") === "1"; } catch (e) {}
			$("usepluto").addEventListener("change", function () {
				try { localStorage.setItem("usePluto", this.checked ? "1" : "0"); } catch (e) {}
				toast(this.checked ? "Using the Plutonium folder" : "Using normal download/upload");
			});
		}).catch(function () {});
	}
	function openPlutoPicker() {
		var box = $("plutopick"), list = $("plutolist");
		list.innerHTML = '<li class="library-empty">Loading…</li>';
		box.hidden = false;
		EmblemAPI.fetch("/api/plutonium").then(function (r) { return r.json(); }).then(function (d) {
			$("plutodir").textContent = d.dir || "";
			if (!d.files || !d.files.length) { list.innerHTML = '<li class="library-empty">No .emblem files found</li>'; return; }
			list.innerHTML = "";
			d.files.forEach(function (f) {
				var li = document.createElement("li");
				li.className = "plutorow";
				li.innerHTML = '<span class="pf">' + f.file + '</span><span class="ps">' + f.size + ' bytes</span>';
				li.onclick = function () {
					EmblemAPI.fetch("/api/plutonium/file?name=" + encodeURIComponent(f.file))
						.then(function (r) { if (!r.ok) throw new Error("read failed"); return r.arrayBuffer(); })
						.then(function (buf) { loadEmblemBytes(new Uint8Array(buf), f.file.replace(/\.emblem$/i, "")); closePlutoPicker(); })
						.catch(function () { toast("Could not read " + f.file); });
				};
				list.appendChild(li);
			});
		}).catch(function () { list.innerHTML = '<li class="library-empty">Could not read the folder</li>'; });
	}
	function closePlutoPicker() { $("plutopick").hidden = true; }
	$("plutoclose").onclick = closePlutoPicker;
	$("plutopick").addEventListener("click", function (e) { if (e.target === this) closePlutoPicker(); });
	function exportPNG() {
		try {
			var url = canvas.toDataURL("image/png");
			var a = document.createElement("a"); a.href = url; a.download = "Emblem_" + currentSlot() + ".png";
			a.click();
		} catch (e) { toast("PNG export needs a local server (canvas is tainted on file://)"); }
	}

	/* ---- Canvas interaction ---- */
	var drag = null;
	function canvasPos(e) {
		var r = canvas.getBoundingClientRect();
		return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height }; // 0..1
	}
	canvas.addEventListener("pointerdown", function (e) {
		var L = cur(); if (!L) return;
		e.preventDefault(); canvas.setPointerCapture(e.pointerId);
		drag = { p: canvasPos(e), rot: e.button === 2, startRot: L.rotation };
	});
	canvas.addEventListener("pointermove", function (e) {
		if (!drag) return;
		var L = cur(); if (!L) return;
		var p = canvasPos(e);
		var dx = p.x - drag.p.x, dy = p.y - drag.p.y;
		if (drag.rot) {
			L.rotation = ((L.rotation + dx * 360) % 360);
		} else {
			// 0..1 across canvas -> model pos delta (pos 1.0 == POS_FRAC of half*2)
			var f = Render.tunables().POS_FRAC;
			L.x += dx / f; L.y += dy / f;
		}
		drag.p = p;
		draw(); updateProps();
	});
	function endDrag(e) { if (drag) { drag = null; } }
	canvas.addEventListener("pointerup", endDrag);
	canvas.addEventListener("pointercancel", endDrag);
	canvas.addEventListener("contextmenu", function (e) { e.preventDefault(); });
	canvas.addEventListener("wheel", function (e) {
		var L = cur(); if (!L) return;
		e.preventDefault();
		var d = (e.deltaY < 0 ? 1 : -1) * 0.06;
		L.scaleX += d; if ($("lockscale").checked) L.scaleY += d;
		draw(); updateProps();
	}, { passive: false });

	/* ---- Control bindings ---- */
	function bindRange(id, apply, fmt) {
		$(id).addEventListener("input", function () {
			var L = cur(); if (!L) return;
			apply(L, parseFloat(this.value));
			if (fmt) fmt(L);
			draw();
		});
	}
	bindRange("alpha", function (L, v) { L.a = v; }, function (L) { $("v-alpha").textContent = Math.round(L.a * 100) + "%"; });
	bindRange("x", function (L, v) { L.x = v; }, function (L) { $("v-x").textContent = L.x.toFixed(2); });
	bindRange("y", function (L, v) { L.y = v; }, function (L) { $("v-y").textContent = L.y.toFixed(2); });
	bindRange("sx", function (L, v) { L.scaleX = v; if ($("lockscale").checked) { L.scaleY = v; set("sy", v); $("v-sy").textContent = Math.pow(2, v).toFixed(2) + "×"; } },
		function (L) { $("v-sx").textContent = Math.pow(2, L.scaleX).toFixed(2) + "×"; });
	bindRange("sy", function (L, v) { L.scaleY = v; if ($("lockscale").checked) { L.scaleX = v; set("sx", v); $("v-sx").textContent = Math.pow(2, v).toFixed(2) + "×"; } },
		function (L) { $("v-sy").textContent = Math.pow(2, L.scaleY).toFixed(2) + "×"; });
	bindRange("rot", function (L, v) { L.rotation = v; }, function (L) { $("v-rot").textContent = Math.round(L.rotation) + "°"; });

	$("outlined").addEventListener("change", function () { var L = cur(); if (L) { L.outlined = this.checked; draw(); } });
	$("flipped").addEventListener("change", function () { var L = cur(); if (L) { L.flipped = this.checked; draw(); } });

	function applyColor(hexRGB, alpha) {
		var L = cur(); if (!L) return;
		L.r = parseInt(hexRGB.substr(1, 2), 16) / 255;
		L.g = parseInt(hexRGB.substr(3, 2), 16) / 255;
		L.b = parseInt(hexRGB.substr(5, 2), 16) / 255;
		if (alpha != null) L.a = alpha;
		updateProps(); draw();
	}
	$("color").addEventListener("input", function () { applyColor(this.value, null); });
	$("hex").addEventListener("change", function () {
		var h = this.value.trim().replace(/^#?/, "#");
		if (/^#[0-9a-fA-F]{8}$/.test(h)) applyColor(h.substr(0, 7), parseInt(h.substr(7, 2), 16) / 255);
		else if (/^#[0-9a-fA-F]{6}$/.test(h)) applyColor(h, null);
		else toast("Use #RRGGBB or #RRGGBBAA");
	});

	/* ---- Topbar buttons ---- */
	$("slot").addEventListener("change", function () { this.value = Math.max(1, Math.min(99, parseInt(this.value, 10) || 1)); });
	$("btn-add").onclick = function () { openPicker(true); };
	$("btn-del").onclick = del;
	$("btn-dup").onclick = duplicate;
	$("prop-shape").onclick = function () { openPicker(false); };
	$("btn-new").onclick = function () { if (confirm("Clear all layers?")) { state.stack = []; state.sel = -1; refreshLayers(); updateProps(); draw(); } };
	$("btn-import").onclick = function () { if (usePluto()) openPlutoPicker(); else $("file").click(); };
	$("file").addEventListener("change", function () { if (this.files[0]) importFile(this.files[0]); this.value = ""; });
	$("btn-export").onclick = function () { exportEmblem(false); };
	$("btn-export-raw").onclick = function () { exportEmblem(true); closeMore(); };
	$("btn-export-png").onclick = function () { exportPNG(); closeMore(); };
	$("btn-more").onclick = function (e) { e.stopPropagation(); $("more-menu").classList.toggle("open"); };
	function closeMore() { $("more-menu").classList.remove("open"); }
	document.addEventListener("click", closeMore);

	// Drag & drop a .emblem — or a photo — onto the page
	document.addEventListener("dragover", function (e) { e.preventDefault(); });
	document.addEventListener("drop", function (e) {
		e.preventDefault();
		var f = e.dataTransfer.files[0];
		if (!f) return;
		if (/^image\//.test(f.type)) { loadImg2File(f); openImg2(); }
		else importFile(f);
	});

	/* ---- Photo → Emblem ---- */
	// Good approximation primitives, resolved to ids by name once.
	var PRIM_IDS = (function () {
		var byName = {}; Shapes.LIST.forEach(function (s) { byName[s.name] = s.id; });
		return (Img2Emblem.PRIMITIVE_NAMES).map(function (n) { return byName[n]; })
			.filter(function (v) { return v != null; });
	})();
	var BG_ID = (function () { var b = {}; Shapes.LIST.forEach(function (s) { b[s.name] = s.id; }); return b["Square Full"]; })();
	var QUALITY = {
		fast: { candidates: 70, climbSteps: 22, res: 128 },
		balanced: { candidates: 140, climbSteps: 34, res: 168 },
		fine: { candidates: 260, climbSteps: 48, res: 208 }
	};
	var PROC = 256;                        // styled-source working size
	var img2 = { img: null, base: null, styled: null, region: null, layers: null, running: false, cancel: false, selecting: false };

	function openImg2() { $("img2modal").hidden = false; }
	function closeImg2() {
		img2.cancel = true; img2.selecting = false;
		$("img2src").classList.remove("selecting");
		$("img2modal").hidden = true; $("img2apply").hidden = true; $("img2progress").hidden = true;
	}
	function readFilterOpts() {
		return {
			region: img2.region,
			cartoon: $("img2cartoon").checked,
			levels: parseInt($("img2levels").value, 10),
			smooth: parseInt($("img2smooth").value, 10),
			smoothPasses: 2,
			saturation: parseFloat($("img2sat").value),
			outline: parseFloat($("img2outline").value),
			removeBg: $("img2removebg").checked,
			tolerance: parseInt($("img2tol").value, 10)
		};
	}
	// Rebuild the styled source canvas from current filter settings and paint the preview.
	function restyle() {
		if (!img2.img) return;
		img2.styled = ImgFilters.process(img2.base, PROC, readFilterOpts());
		var c = $("img2src"), cx = c.getContext("2d");
		cx.clearRect(0, 0, c.width, c.height);
		cx.drawImage(img2.styled, 0, 0, c.width, c.height);
	}
	function loadImg2File(file) {
		var url = URL.createObjectURL(file);
		var im = new Image();
		im.onload = function () {
			img2.img = im; img2.layers = null; img2.region = null;
			img2.base = ImgFilters.coverFit(im, PROC);        // square base everything derives from
			$("img2regionclear").hidden = true;
			$("img2apply").hidden = true; $("img2go").disabled = false;
			$("img2status").textContent = im.naturalWidth + "×" + im.naturalHeight + " loaded";
			$("img2out").getContext("2d").clearRect(0, 0, 999, 999);
			restyle();
			URL.revokeObjectURL(url);
		};
		im.onerror = function () { toast("Could not read that image"); URL.revokeObjectURL(url); };
		im.src = url;
	}
	function runGenerate() {
		if (!img2.styled || img2.running) return;
		img2.running = true; img2.cancel = false;
		$("img2go").disabled = true; $("img2pick").disabled = true; $("img2apply").hidden = true;
		$("img2progress").hidden = false; $("img2bar").style.width = "0%";
		var q = QUALITY[$("img2quality").value] || QUALITY.balanced;
		var total = parseInt($("img2layers").value, 10) || 32;
		var tun = Render.tunables();
		var outCx = $("img2out").getContext("2d");
		var t0 = Date.now();
		Img2Emblem.run(img2.styled, fileFor, {
			layers: total, res: q.res, candidates: q.candidates, climbSteps: q.climbSteps,
			shapeIds: PRIM_IDS, bgId: BG_ID, baseFrac: tun.BASE_FRAC, posFrac: tun.POS_FRAC, seed: 20260724,
			cutout: $("img2removebg").checked,
			cancel: function () { return img2.cancel; }
		}, function (done, tot, previewCanvas) {
			$("img2bar").style.width = Math.round(done / tot * 100) + "%";
			$("img2status").textContent = "Building layer " + done + " / " + tot + "…";
			outCx.clearRect(0, 0, 220, 220);
			outCx.drawImage(previewCanvas, 0, 0, 220, 220);
		}).then(function (layers) {
			img2.running = false; $("img2pick").disabled = false;
			if (img2.cancel) { $("img2status").textContent = "Cancelled."; return; }
			img2.layers = layers;
			$("img2apply").hidden = false; $("img2go").disabled = false;
			$("img2status").textContent = layers.length + " layers · " + ((Date.now() - t0) / 1000).toFixed(1) + "s — Apply it?";
		}).catch(function (err) {
			img2.running = false; $("img2pick").disabled = false; $("img2go").disabled = false;
			$("img2status").textContent = "Failed: " + (err && err.message || err);
		});
	}
	function applyImg2() {
		if (!img2.layers || !img2.layers.length) return;
		state.stack = img2.layers.slice(0, MAX);
		state.sel = state.stack.length - 1;
		refreshLayers(); updateProps(); draw();
		closeImg2();
		toast("Loaded " + state.stack.length + "-layer emblem from image");
	}

	// Region selection: drag a box on the styled-source preview.
	(function () {
		var srcC = $("img2src"), dragging = false, sx0 = 0, sy0 = 0;
		function pt(e) { var r = srcC.getBoundingClientRect(); return { x: clampN((e.clientX - r.left) / r.width, 0, 1), y: clampN((e.clientY - r.top) / r.height, 0, 1) }; }
		function clampN(v, a, b) { return v < a ? a : v > b ? b : v; }
		srcC.addEventListener("pointerdown", function (e) {
			if (!img2.selecting || !img2.base) return;
			dragging = true; var p = pt(e); sx0 = p.x; sy0 = p.y; srcC.setPointerCapture(e.pointerId);
		});
		srcC.addEventListener("pointermove", function (e) {
			if (!dragging) return;
			var p = pt(e);
			var x = Math.min(sx0, p.x), y = Math.min(sy0, p.y), w = Math.abs(p.x - sx0), h = Math.abs(p.y - sy0);
			restyleNoBox();
			var c = srcC, cx = c.getContext("2d");
			cx.strokeStyle = "#c8a84b"; cx.lineWidth = 2;
			cx.strokeRect(x * c.width, y * c.height, w * c.width, h * c.height);
		});
		srcC.addEventListener("pointerup", function (e) {
			if (!dragging) return; dragging = false;
			var p = pt(e);
			var x = Math.min(sx0, p.x), y = Math.min(sy0, p.y), w = Math.abs(p.x - sx0), h = Math.abs(p.y - sy0);
			img2.selecting = false; srcC.classList.remove("selecting");
			if (w < 0.05 || h < 0.05) { restyle(); return; }         // too small — ignore
			var bw = img2.base.width, bh = img2.base.height;
			img2.region = { x: Math.round(x * bw), y: Math.round(y * bh), w: Math.round(w * bw), h: Math.round(h * bh) };
			$("img2regionclear").hidden = false;
			restyle();
		});
		function restyleNoBox() {
			img2.styled = ImgFilters.process(img2.base, PROC, readFilterOpts());
			var cx = srcC.getContext("2d"); cx.clearRect(0, 0, srcC.width, srcC.height);
			cx.drawImage(img2.styled, 0, 0, srcC.width, srcC.height);
		}
	})();

	$("btn-photo").onclick = function () { openImg2(); if (!img2.img) $("imgfile").click(); };
	$("img2pick").onclick = function () { $("imgfile").click(); };
	$("imgfile").addEventListener("change", function () { if (this.files[0]) loadImg2File(this.files[0]); this.value = ""; });
	$("img2go").onclick = runGenerate;
	$("img2apply").onclick = applyImg2;
	$("img2close").onclick = closeImg2;
	$("img2modal").addEventListener("click", function (e) { if (e.target === this) closeImg2(); });
	$("img2region").onclick = function () {
		if (!img2.base) return;
		img2.region = null; $("img2regionclear").hidden = true; restyle();   // select on the full image
		img2.selecting = true; $("img2src").classList.add("selecting");
		$("img2status").textContent = "Drag a box on the image…";
	};
	$("img2regionclear").onclick = function () { img2.region = null; $("img2regionclear").hidden = true; restyle(); };
	// live filter updates
	["img2cartoon", "img2levels", "img2smooth", "img2sat", "img2outline", "img2removebg", "img2tol"].forEach(function (id) {
		$(id).addEventListener("input", function () {
			$("img2levelsval").textContent = $("img2levels").value;
			$("img2smoothval").textContent = $("img2smooth").value;
			$("img2satval").textContent = parseFloat($("img2sat").value).toFixed(2);
			$("img2outlineval").textContent = parseFloat($("img2outline").value).toFixed(1);
			restyle();
		});
	});
	$("img2layers").addEventListener("input", function () { $("img2layerval").textContent = this.value; });

	/* ---- Shape picker ---- */
	var pickerForAdd = false, pickerTab = Shapes.TABS[0], pickerQuery = "";
	function openPicker(forAdd) {
		pickerForAdd = forAdd;
		pickerQuery = "";                 // reset search BEFORE building so the grid is never filtered empty
		$("picker-search").value = "";
		pickerTab = Shapes.TABS[0];       // always start on the first category
		$("picker").hidden = false;
		buildTabs();
		buildGrid();
	}
	function closePicker() { $("picker").hidden = true; }
	function buildTabs() {
		var t = $("picker-tabs"); t.innerHTML = "";
		Shapes.TABS.forEach(function (tab) {
			var b = document.createElement("button");
			b.textContent = Shapes.TAB_LABEL[tab];
			b.className = tab === pickerTab ? "active" : "";
			b.onclick = function () { pickerTab = tab; buildTabs(); buildGrid(); };
			t.appendChild(b);
		});
	}
	function buildGrid() {
		var g = $("picker-grid"); g.innerHTML = "";
		var q = pickerQuery.toLowerCase();
		Shapes.LIST.forEach(function (s) {
			if (q) { if (s.name.toLowerCase().indexOf(q) < 0) return; }
			else if (s.tab !== pickerTab) return;
			var cell = document.createElement("div"); cell.className = "cell";
			var c = document.createElement("canvas"); c.width = c.height = 56;
			var nm = document.createElement("span"); nm.className = "cn"; nm.textContent = s.name;
			var idn = document.createElement("span"); idn.className = "cid"; idn.textContent = "#" + s.id;
			cell.appendChild(c); cell.appendChild(nm); cell.appendChild(idn);
			cell.title = s.name + " (id " + s.id + ")";
			cell.onclick = function () { chooseShape(s.id); };
			g.appendChild(cell);
			Render.renderThumb(c.getContext("2d"), { id: s.id, r: 1, g: 1, b: 1 }, fileFor, scheduleRedraw);
		});
	}
	function chooseShape(id) {
		if (pickerForAdd) { addLayer(id); }
		else { var L = cur(); if (L) { L.id = id; updateProps(); refreshLayers(); draw(); } }
		closePicker();
	}
	$("picker-close").onclick = closePicker;
	$("picker").addEventListener("click", function (e) { if (e.target === this) closePicker(); });
	$("picker-search").addEventListener("input", function () { pickerQuery = this.value; buildGrid(); });

	/* ---- Keyboard ---- */
	document.addEventListener("keydown", function (e) {
		// Escape always closes the picker, even when the search box has focus.
		if (e.key === "Escape" && !$("img2modal").hidden) { e.preventDefault(); return closeImg2(); }
		if (e.key === "Escape" && !$("submitmodal").hidden) { e.preventDefault(); return closeSubmit(); }
		if (e.key === "Escape" && !$("plutopick").hidden) { e.preventDefault(); return closePlutoPicker(); }
		if (e.key === "Escape" && !$("picker").hidden) { e.preventDefault(); return closePicker(); }
		if (/input|textarea/i.test(e.target.tagName)) return;
		var L = cur();
		switch (e.key) {
			case "Delete": del(); break;
			case "f": if (L) { L.flipped = !L.flipped; updateProps(); draw(); } break;
			case "d": if (e.ctrlKey) { e.preventDefault(); duplicate(); } break;
		}
	});

	/* ---- Calibration ---- */
	function applyCalib(base, pos, save) {
		Render.setTunables({ BASE_FRAC: base, POS_FRAC: pos });
		$("c-base").value = base; $("cv-base").textContent = base.toFixed(2);
		$("c-pos").value = pos; $("cv-pos").textContent = pos.toFixed(2);
		if (save) { try { localStorage.setItem("emblemCalib", JSON.stringify({ base: base, pos: pos })); } catch (e) {} }
		Render.clearCaches(); draw();
	}
	function loadCalib() {
		var t = Render.tunables();
		var base = t.BASE_FRAC, pos = t.POS_FRAC;
		try {
			var q = new URLSearchParams(location.search);
			if (q.has("base")) base = parseFloat(q.get("base"));
			if (q.has("pos")) pos = parseFloat(q.get("pos"));
			var s = localStorage.getItem("emblemCalib");
			if (s && !q.has("base") && !q.has("pos")) { var o = JSON.parse(s); base = o.base; pos = o.pos; }
		} catch (e) {}
		applyCalib(base, pos, false);
	}
	$("c-base").addEventListener("input", function () { applyCalib(parseFloat(this.value), parseFloat($("c-pos").value), true); });
	$("c-pos").addEventListener("input", function () { applyCalib(parseFloat($("c-base").value), parseFloat(this.value), true); });
	$("c-reset").addEventListener("click", function () { applyCalib(1.07, 1.09, true); });

	/* ---- Boot ---- */
	// Warm every shape image in the background so the picker never shows blanks.
	function preloadAllShapes() {
		var ids = Shapes.LIST.map(function (s) { return s.id; });
		var i = 0;
		(function chunk() {
			var end = Math.min(i + 24, ids.length);           // batch to avoid a 261-request burst
			Render.preload(ids.slice(i, end), fileFor, function () {});
			i = end;
			if (i < ids.length) setTimeout(chunk, 60);
		})();
	}

	// Open a preset directly via /?preset=file.emblem (used by the Library page).
	function loadPresetFromQuery() {
		var f;
		try { f = new URLSearchParams(location.search).get("preset"); } catch (e) { return; }
		if (!f) return;
		fetch(EmblemAPI.presetUrl(f))
			.then(function (r) { if (!r.ok) throw new Error("not found"); return r.arrayBuffer(); })
			.then(function (buf) { loadEmblemBytes(new Uint8Array(buf), f.replace(/\.emblem$/i, "")); })
			.catch(function () { toast("Could not open " + f); });
	}

	function boot() {
		loadCalib();
		initLibrary();
		initPluto();
		preloadAllShapes();
		refreshLayers(); updateProps(); draw();
		loadPresetFromQuery();
		toast("Import a .emblem or add a layer to begin");
	}
	boot();
	window._emblemState = state; // debug handle
})();
