/* panel.js — library management, gated by the server's ID/PIN */
(function () {
	"use strict";

	function $(id) { return document.getElementById(id); }
	function fileFor(id) { var f = Shapes.file(id); return f ? encodeURI("/" + f) : ""; }
	function toast(msg) {
		var t = $("toast"); t.textContent = msg; t.hidden = false;
		clearTimeout(toast._t); toast._t = setTimeout(function () { t.hidden = true; }, 2600);
	}
	function api(method, body) {
		return EmblemAPI.fetch("/api/presets", {
			method: method,
			headers: { "Content-Type": "application/json" },
			body: body ? JSON.stringify(body) : undefined
		}).then(function (r) { return r.json().then(function (j) { return { ok: r.ok, data: j }; }); });
	}

	/* ---------- auth ---------- */
	function showLocked() { $("lock").hidden = false; $("panel").hidden = true; $("logout").hidden = true; $("who").hidden = true; }
	function showPanel() {
		$("lock").hidden = true; $("panel").hidden = false;
		$("logout").hidden = false; $("who").hidden = false; $("who").textContent = "Signed in";
		loadSubs();
		loadList();
	}
	EmblemAPI.fetch("/api/session").then(function (r) { return r.json(); })
		.then(function (s) { s.authed ? showPanel() : showLocked(); })
		.catch(showLocked);

	$("loginform").addEventListener("submit", function (e) {
		e.preventDefault();
		var err = $("lockerr"); err.hidden = true;
		EmblemAPI.fetch("/api/login", {
			method: "POST", headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ id: $("lid").value, pin: $("lpin").value })
		}).then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
			.then(function (res) {
				if (!res.ok) { err.textContent = res.j.error || "Sign in failed"; err.hidden = false; $("lpin").value = ""; return; }
				$("lid").value = ""; $("lpin").value = "";
				showPanel();
			})
			.catch(function () { err.textContent = "Server unreachable"; err.hidden = false; });
	});

	$("logout").addEventListener("click", function () {
		EmblemAPI.fetch("/api/logout", { method: "POST" }).then(showLocked);
	});

	/* ---------- list ---------- */
	function thumb(canvas, file) {
		EmblemAPI.fetch("/api/presets/file?file=" + encodeURIComponent(file)).then(function (r) { return r.arrayBuffer(); }).then(function (buf) {
			var e = Emblem.parse(new Uint8Array(buf));
			var slots = []; for (var i = 0; i < 32; i++) slots.push(i < e.layers.length ? e.layers[i] : null);
			var cx = canvas.getContext("2d");
			var d = function () { Render.render(cx, slots, fileFor, function () {}); };
			d(); [150, 450, 900].forEach(function (t) { setTimeout(d, t); });
		}).catch(function () {});
	}

	/* ---------- submissions ---------- */
	function thumbFrom(canvas, path) {
		EmblemAPI.fetch(path).then(function (r) { return r.arrayBuffer(); }).then(function (buf) {
			var e = Emblem.parse(new Uint8Array(buf));
			var slots = []; for (var i = 0; i < 32; i++) slots.push(i < e.layers.length ? e.layers[i] : null);
			var cx = canvas.getContext("2d");
			var d = function () { Render.render(cx, slots, fileFor, function () {}); };
			d(); [150, 450, 900].forEach(function (t) { setTimeout(d, t); });
		}).catch(function () {});
	}

	function loadSubs() {
		EmblemAPI.fetch("/api/submissions").then(function (r) { return r.json(); }).then(function (data) {
			var subs = (data && data.submissions) || [];
			var ul = $("slist"); ul.innerHTML = "";
			$("scount").textContent = subs.length ? subs.length + " pending" : "none pending";
			if (!subs.length) { ul.innerHTML = '<li class="library-empty">No submissions waiting.</li>'; return; }
			subs.forEach(function (s) {
				var li = document.createElement("li");
				li.className = "prow subrow";
				li.innerHTML =
					'<canvas class="pthumb" width="128" height="128"></canvas>' +
					'<div class="pfields">' +
					'  <div class="subtitle"></div>' +
					'  <div class="subby"></div>' +
					'  <div class="subdescr"></div>' +
					'  <div class="pfile"></div>' +
					'</div>' +
					'<div class="pbtns">' +
					'  <button class="btn sm primary sapprove">Approve</button>' +
					'  <button class="btn sm danger sreject">Reject</button>' +
					'</div>';
				li.querySelector(".subtitle").textContent = s.title;
				li.querySelector(".subby").textContent = "by " + s.username;
				li.querySelector(".subdescr").textContent = s.description || "";
				li.querySelector(".pfile").textContent =
					new Date(s.submittedAt).toLocaleString() + " · " + s.size + " bytes";
				thumbFrom(li.querySelector("canvas"), "/api/submissions/file?id=" + encodeURIComponent(s.id));   // path only; EmblemAPI adds the origin

				li.querySelector(".sapprove").onclick = function () {
					var suggested = (s.title || "emblem").replace(/[^A-Za-z0-9._-]/g, "") || s.id;
					var file = prompt("Publish to the library as which filename?", suggested + ".emblem");
					if (!file) return;
					EmblemAPI.fetch("/api/submissions/approve", {
						method: "POST", headers: { "Content-Type": "application/json" },
						body: JSON.stringify({ id: s.id, file: file })
					}).then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
						.then(function (res) {
							toast(res.ok ? "Published “" + s.title + "”" : (res.j.error || "Approve failed"));
							loadSubs(); if (res.ok) loadList();
						});
				};
				li.querySelector(".sreject").onclick = function () {
					if (!confirm("Reject and delete this submission?")) return;
					EmblemAPI.fetch("/api/submissions/reject", {
						method: "POST", headers: { "Content-Type": "application/json" },
						body: JSON.stringify({ id: s.id })
					}).then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
						.then(function (res) { toast(res.ok ? "Rejected" : (res.j.error || "Reject failed")); loadSubs(); });
				};
				ul.appendChild(li);
			});
		}).catch(function () {});
	}

	function loadList() {
		api("GET").then(function (res) {
			var presets = (res.data && res.data.presets) || [];
			var ul = $("plist"); ul.innerHTML = "";
			$("pcount").textContent = presets.length + " total";
			presets.forEach(function (p, idx) {
				var li = document.createElement("li");
				li.className = "prow";
				li.innerHTML =
					'<canvas class="pthumb" width="128" height="128"></canvas>' +
					'<div class="pfields">' +
					'  <input class="hex pn-name" value="">' +
					'  <input class="hex pn-author" placeholder="author" value="">' +
					'  <div class="pfile"></div>' +
					'</div>' +
					'<div class="pbtns">' +
					'  <button class="btn sm pup" title="Move up">&#9650;</button>' +
					'  <button class="btn sm pdown" title="Move down">&#9660;</button>' +
					'  <button class="btn sm psave">Save</button>' +
					'  <button class="btn sm danger pdel">Delete</button>' +
					'</div>';
				li.querySelector(".pn-name").value = p.name || "";
				li.querySelector(".pn-author").value = p.author || "";
				li.querySelector(".pfile").textContent = p.file;
				thumb(li.querySelector("canvas"), p.file);

				li.querySelector(".psave").onclick = function () {
					api("PATCH", { file: p.file, name: li.querySelector(".pn-name").value, author: li.querySelector(".pn-author").value })
						.then(function (r) { toast(r.ok ? "Saved " + p.file : (r.data.error || "Save failed")); if (r.ok) loadList(); });
				};
				li.querySelector(".pdel").onclick = function () {
					if (!confirm("Delete " + p.file + " from the library?\nThis removes the file.")) return;
					api("DELETE", { file: p.file })
						.then(function (r) { toast(r.ok ? "Deleted " + p.file : (r.data.error || "Delete failed")); loadList(); });
				};
				li.querySelector(".pup").onclick = function () { reorder(presets, idx, -1); };
				li.querySelector(".pdown").onclick = function () { reorder(presets, idx, +1); };
				ul.appendChild(li);
			});
		});
	}

	function reorder(presets, idx, dir) {
		var j = idx + dir;
		if (j < 0 || j >= presets.length) return;
		var order = presets.map(function (p) { return p.file; });
		var t = order[idx]; order[idx] = order[j]; order[j] = t;
		api("PATCH", { order: order }).then(function (r) { if (r.ok) loadList(); else toast(r.data.error || "Reorder failed"); });
	}

	/* ---------- add ---------- */
	$("afile").addEventListener("change", function () {
		var f = this.files[0]; if (!f) return;
		var base = f.name.replace(/\.emblem$/i, "").replace(/[^A-Za-z0-9._-]/g, "");
		if (!$("afilename").value) $("afilename").value = base + ".emblem";
		if (!$("aname").value) $("aname").value = base;
	});

	$("addform").addEventListener("submit", function (e) {
		e.preventDefault();
		var f = $("afile").files[0];
		if (!f) return toast("Pick a .emblem file");
		var fr = new FileReader();
		fr.onload = function () {
			var bytes = new Uint8Array(fr.result);
			try { Emblem.parse(bytes); } catch (err) { return toast("That doesn't look like a valid .emblem"); }
			var b64 = ""; for (var i = 0; i < bytes.length; i++) b64 += String.fromCharCode(bytes[i]);
			api("POST", {
				file: $("afilename").value || f.name,
				name: $("aname").value,
				author: $("aauthor").value,
				dataBase64: btoa(b64)
			}).then(function (r) {
				if (!r.ok) return toast(r.data.error || "Upload failed");
				toast("Added to library");
				$("addform").reset();
				loadList();
			});
		};
		fr.readAsArrayBuffer(f);
	});

	// preload shape art for thumbnails
	(function () {
		var ids = Shapes.LIST.map(function (s) { return s.id; }), i = 0;
		(function chunk() {
			var end = Math.min(i + 24, ids.length);
			Render.preload(ids.slice(i, end), fileFor, function () {});
			i = end; if (i < ids.length) setTimeout(chunk, 60);
		})();
	})();
})();
