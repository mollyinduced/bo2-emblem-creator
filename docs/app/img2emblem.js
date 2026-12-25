/*
 * img2emblem.js — approximate an image with <=32 BO2 shape layers.
 *
 * Greedy "primitive" optimizer (à la Fogleman/Primitive), tuned for recognisable results:
 *   1. Background = the image's average colour.
 *   2. For each new layer:
 *        - propose many candidate shapes whose CENTRE is sampled from the current
 *          error map (put shapes where the picture is most wrong — this is what makes
 *          faces/detail actually appear), plus some fully-random ones for coverage,
 *        - hill-climb each candidate's geometry,
 *        - the best fill colour for any geometry is computed analytically,
 *        - keep the single best and composite it in.
 *   3. Stop at the layer budget.
 *
 * Speed: every candidate is scored only inside its own bounding box, so we can afford
 * a lot of candidates. The tab is kept responsive with time-sliced yields.
 *
 * Output = ready-to-use emblem layers (x/y pos, scaleX/Y as log2, rotation deg, rgba 0..1).
 */
(function (root, factory) {
	if (typeof module === "object" && module.exports) module.exports = factory();
	else root.Img2Emblem = factory();
})(typeof self !== "undefined" ? self : this, function () {
	"use strict";

	function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
	var now = (typeof performance !== "undefined" && performance.now) ? function () { return performance.now(); } : function () { return 0; };

	// Shapes that make good primitives. Non-uniform scale + rotation turns these into
	// ellipses / rectangles / triangles of any proportion. Resolved to ids by name at run time.
	var PRIMITIVE_NAMES = ["Full Circle", "Square Full", "Triangle Wide", "Rectangle Medium", "Diamond", "Round Square", "Half Circle", "Heart"];

	function makeRng(seed) {
		var s = seed >>> 0 || 1;
		return function () { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
	}

	// Draw one shape's coverage mask for a candidate geometry, matching render.js's transform.
	// Clears only the previous bbox for speed; returns the new bbox {x,y,w,h}.
	function drawMask(ctx, img, L, size, BASE, POS, prevBox) {
		var half = size / 2;
		var px = half + L.x * half * POS * 2;
		var py = half + L.y * half * POS * 2;
		var base = size * BASE;
		var sx = Math.pow(2, L.scaleX), sy = Math.pow(2, L.scaleY);
		var flip = L.flipped ? -1 : 1;
		// bounding radius (generous, covers rotation)
		var rad = 0.5 * base * Math.hypot(sx, sy) + 2;
		var x0 = clamp(Math.floor(px - rad), 0, size), y0 = clamp(Math.floor(py - rad), 0, size);
		var x1 = clamp(Math.ceil(px + rad), 0, size), y1 = clamp(Math.ceil(py + rad), 0, size);
		if (prevBox) ctx.clearRect(prevBox.x, prevBox.y, prevBox.w, prevBox.h);
		else ctx.clearRect(0, 0, size, size);
		ctx.setTransform(1, 0, 0, 1, 0, 0);
		ctx.translate(px, py);
		ctx.rotate(L.rotation * Math.PI / 180);
		ctx.scale(sx * flip, sy);
		ctx.drawImage(img, -base / 2, -base / 2, base, base);
		ctx.setTransform(1, 0, 0, 1, 0, 0);
		return { x: x0, y: y0, w: Math.max(0, x1 - x0), h: Math.max(0, y1 - y0) };
	}

	function run(img, fileFor, opts, onProgress) {
		opts = opts || {};
		var LAYERS = opts.layers || 32;
		var RES = opts.res || 160;
		var CAND = opts.candidates || 120;      // candidate proposals per layer
		var CLIMB = opts.climbSteps || 32;      // hill-climb iterations per candidate
		var BASE = opts.baseFrac != null ? opts.baseFrac : 1.0;
		var POS = opts.posFrac != null ? opts.posFrac : 1.0;
		var prims = opts.shapeIds && opts.shapeIds.length ? opts.shapeIds : [];
		var rng = makeRng(opts.seed || 12345);
		var cancel = opts.cancel || function () { return false; };
		var ALPHAS = opts.alphas || [1.0, 1.0, 0.82, 0.6];   // weight opaque a little

		var half = RES / 2;
		var n = RES * RES;

		// --- target buffer, cover-fit ---
		var tc = document.createElement("canvas"); tc.width = tc.height = RES;
		var tcx = tc.getContext("2d", { willReadFrequently: true });
		var iw = img.naturalWidth || img.width, ih = img.naturalHeight || img.height;
		var sc0 = Math.max(RES / iw, RES / ih);
		tcx.drawImage(img, (RES - iw * sc0) / 2, (RES - ih * sc0) / 2, iw * sc0, ih * sc0);
		var tImg = tcx.getImageData(0, 0, RES, RES).data;
		var tgt = new Float32Array(n * 3);
		var mask = new Uint8Array(n);          // 1 = reproduce this pixel, 0 = ignore (removed bg)
		var useMask = !!opts.cutout;
		var sumR = 0, sumG = 0, sumB = 0, cnt = 0;
		for (var i = 0; i < n; i++) {
			var r = tImg[i * 4], g = tImg[i * 4 + 1], b = tImg[i * 4 + 2], al = tImg[i * 4 + 3];
			tgt[i * 3] = r; tgt[i * 3 + 1] = g; tgt[i * 3 + 2] = b;
			var keep = (!useMask || al >= 128) ? 1 : 0;
			mask[i] = keep;
			if (keep) { sumR += r; sumG += g; sumB += b; cnt++; }
		}
		if (!cnt) { for (var z = 0; z < n; z++) mask[z] = 1; cnt = n; sumR = sumG = sumB = 128 * n; }
		var avg = [sumR / cnt, sumG / cnt, sumB / cnt];

		// --- working composite ---
		var cc = document.createElement("canvas"); cc.width = cc.height = RES;
		var ccx = cc.getContext("2d", { willReadFrequently: true });
		var cur = new Float32Array(n * 3);

		var sc = document.createElement("canvas"); sc.width = sc.height = RES;
		var scx = sc.getContext("2d", { willReadFrequently: true });

		// --- error map (coarse grid) for weighted placement ---
		var GW = 40, GH = 40;                 // error grid resolution
		var errGrid = new Float32Array(GW * GH);
		var errCdf = new Float32Array(GW * GH);
		function rebuildErrorMap() {
			for (var k = 0; k < GW * GH; k++) errGrid[k] = 0;
			for (var p = 0; p < n; p++) {
				if (!mask[p]) continue;
				var px = p % RES, py = (p / RES) | 0;
				var gx = (px * GW / RES) | 0, gy = (py * GH / RES) | 0;
				var c = p * 3;
				var d = Math.abs(cur[c] - tgt[c]) + Math.abs(cur[c + 1] - tgt[c + 1]) + Math.abs(cur[c + 2] - tgt[c + 2]);
				errGrid[gy * GW + gx] += d;
			}
			var tot = 0;
			for (var q = 0; q < GW * GH; q++) { tot += errGrid[q]; errCdf[q] = tot; }
			return tot;
		}
		function sampleErrorCell() {
			var tot = errCdf[GW * GH - 1];
			if (tot <= 0) return null;
			var target = rng() * tot;
			// binary search the CDF
			var lo = 0, hi = GW * GH - 1;
			while (lo < hi) { var mid = (lo + hi) >> 1; if (errCdf[mid] < target) lo = mid + 1; else hi = mid; }
			var gx = lo % GW, gy = (lo / GW) | 0;
			// a pixel inside that cell, jittered
			var pxc = (gx + rng()) * RES / GW;
			var pyc = (gy + rng()) * RES / GH;
			return { px: pxc, py: pyc };
		}

		var imgCache = {};
		function getImg(id) {
			return new Promise(function (res) {
				if (imgCache[id]) return res(imgCache[id]);
				var im = new Image();
				im.onload = function () { imgCache[id] = im; res(im); };
				im.onerror = function () { res(null); };
				im.src = fileFor(id);
			});
		}

		var layers = [];
		function initBackground() {
			// Seed the working canvas with the subject-average tone so colour fits are stable...
			for (var k = 0; k < n; k++) { cur[k * 3] = avg[0]; cur[k * 3 + 1] = avg[1]; cur[k * 3 + 2] = avg[2]; }
			ccx.fillStyle = "rgb(" + Math.round(avg[0]) + "," + Math.round(avg[1]) + "," + Math.round(avg[2]) + ")";
			ccx.fillRect(0, 0, RES, RES);
			// ...but only emit an actual background LAYER when we're NOT cutting the subject out.
			// With a mask (removed bg) the emblem stays a clean cutout — subject shapes only.
			if (!useMask) {
				var bgId = opts.bgId != null ? opts.bgId : prims[0];
				layers.push({ id: bgId, r: avg[0] / 255, g: avg[1] / 255, b: avg[2] / 255, a: 1,
					x: 0, y: 0, scaleX: 2.3, scaleY: 2.3, rotation: 0, outlined: false, flipped: false });
			}
		}

		// pixel (px,py) -> emblem x/y
		function pxToX(px) { return (px - half) / (half * POS * 2); }
		function pxToY(py) { return (py - half) / (half * POS * 2); }

		function randomLayer(idx) {
			var id = prims[(rng() * prims.length) | 0];
			// bias smaller shapes as the emblem fills in (early = big blocks, late = detail)
			var frac = idx / LAYERS;
			var maxLog = 0.4 - frac * 1.6;                 // ~0.4 (big) -> ~-1.2
			var minLog = -3.4 - frac * 1.6;                // allow small detail later
			var pos = sampleErrorCell();
			var x, y;
			if (pos && rng() < 0.85) { x = pxToX(pos.px); y = pxToY(pos.py); }   // aim at error
			else { x = (rng() * 2 - 1) * 0.75; y = (rng() * 2 - 1) * 0.75; }
			return {
				id: id, x: clamp(x, -1.1, 1.1), y: clamp(y, -1.1, 1.1),
				scaleX: minLog + rng() * (maxLog - minLog),
				scaleY: minLog + rng() * (maxLog - minLog),
				rotation: rng() * 360, flipped: false
			};
		}
		function mutate(L, amt) {
			var m = { id: L.id, x: L.x, y: L.y, scaleX: L.scaleX, scaleY: L.scaleY, rotation: L.rotation, flipped: L.flipped };
			var pick = (rng() * 4) | 0;
			if (pick === 0) { m.x = clamp(L.x + (rng() * 2 - 1) * amt, -1.1, 1.1); m.y = clamp(L.y + (rng() * 2 - 1) * amt, -1.1, 1.1); }
			else if (pick === 1) m.scaleX = clamp(L.scaleX + (rng() * 2 - 1) * amt * 3, -6, 0.6);
			else if (pick === 2) m.scaleY = clamp(L.scaleY + (rng() * 2 - 1) * amt * 3, -6, 0.6);
			else m.rotation = (L.rotation + (rng() * 2 - 1) * amt * 220 + 360) % 360;
			return m;
		}

		// Score a geometry: read only its bbox, compute optimal colour + error delta.
		function evalGeom(L) {
			var im = imgCache[L.id]; if (!im) return null;
			var box = drawMask(scx, im, L, RES, BASE, POS, null);
			if (box.w < 1 || box.h < 1) return null;
			var md = scx.getImageData(box.x, box.y, box.w, box.h).data;
			var best = null;
			for (var ai = 0; ai < ALPHAS.length; ai++) {
				var a = ALPHAS[ai];
				var A = 0, Br = 0, Bg = 0, Bb = 0;
				for (var j = 0; j < box.h; j++) {
					var gy = box.y + j;
					for (var iX = 0; iX < box.w; iX++) {
						var m = md[(j * box.w + iX) * 4 + 3]; if (m === 0) continue;
						var pidx = gy * RES + box.x + iX; if (!mask[pidx]) continue;
						var w = a * (m / 255);
						var gi = pidx * 3;
						A += w * w;
						Br += w * (tgt[gi] - cur[gi] * (1 - w));
						Bg += w * (tgt[gi + 1] - cur[gi + 1] * (1 - w));
						Bb += w * (tgt[gi + 2] - cur[gi + 2] * (1 - w));
					}
				}
				if (A === 0) continue;
				var cr = clamp(Br / A, 0, 255), cg = clamp(Bg / A, 0, 255), cb = clamp(Bb / A, 0, 255);
				var delta = 0;
				for (var jj = 0; jj < box.h; jj++) {
					var gyy = box.y + jj;
					for (var ii = 0; ii < box.w; ii++) {
						var mm = md[(jj * box.w + ii) * 4 + 3]; if (mm === 0) continue;
						var pidx2 = gyy * RES + box.x + ii; if (!mask[pidx2]) continue;
						var ww = a * (mm / 255);
						var gii = pidx2 * 3;
						var or = cur[gii], og = cur[gii + 1], ob = cur[gii + 2];
						var tr = tgt[gii], tg = tgt[gii + 1], tb = tgt[gii + 2];
						var nr = or * (1 - ww) + cr * ww, ng = og * (1 - ww) + cg * ww, nb = ob * (1 - ww) + cb * ww;
						delta += (nr - tr) * (nr - tr) + (ng - tg) * (ng - tg) + (nb - tb) * (nb - tb)
							- ((or - tr) * (or - tr) + (og - tg) * (og - tg) + (ob - tb) * (ob - tb));
					}
				}
				if (!best || delta < best.delta) best = { delta: delta, a: a, r: cr, g: cg, b: cb, box: box };
			}
			return best;
		}

		var yieldNow = function () { return new Promise(function (r) { setTimeout(r, 0); }); };

		async function addOneLayer(idx) {
			var best = null, bestL = null;
			var lastY = now();
			for (var c = 0; c < CAND; c++) {
				var L = randomLayer(idx);
				var s = evalGeom(L);
				if (s) {
					var curL = L, curS = s, amt = 0.32;
					for (var step = 0; step < CLIMB; step++) {
						var mL = mutate(curL, amt);
						var mS = evalGeom(mL);
						if (mS && mS.delta < curS.delta) { curL = mL; curS = mS; }
						else amt *= 0.9;
					}
					if (!best || curS.delta < best.delta) { best = curS; bestL = curL; }
				}
				if (now() - lastY > 20) { await yieldNow(); lastY = now(); if (cancel()) return false; }
			}
			if (!best || best.delta >= -1e-6) return false;    // no improvement — stop
			// commit
			var im = imgCache[bestL.id];
			drawMask(scx, im, bestL, RES, BASE, POS, null);
			scx.globalCompositeOperation = "source-in";
			scx.fillStyle = "rgb(" + Math.round(best.r) + "," + Math.round(best.g) + "," + Math.round(best.b) + ")";
			scx.fillRect(0, 0, RES, RES);
			scx.globalCompositeOperation = "source-over";
			ccx.globalAlpha = best.a;
			ccx.drawImage(sc, 0, 0);
			ccx.globalAlpha = 1;
			var nd = ccx.getImageData(0, 0, RES, RES).data;
			for (var k = 0; k < n; k++) { cur[k * 3] = nd[k * 4]; cur[k * 3 + 1] = nd[k * 4 + 1]; cur[k * 3 + 2] = nd[k * 4 + 2]; }
			layers.push({ id: bestL.id, r: best.r / 255, g: best.g / 255, b: best.b / 255, a: best.a,
				x: bestL.x, y: bestL.y, scaleX: bestL.scaleX, scaleY: bestL.scaleY, rotation: bestL.rotation,
				outlined: false, flipped: bestL.flipped });
			return true;
		}

		return Promise.all(prims.map(getImg)).then(function () {
			initBackground();
			return (async function () {
				while (layers.length < LAYERS) {
					if (cancel()) break;
					rebuildErrorMap();
					var added = await addOneLayer(layers.length);
					if (onProgress) onProgress(layers.length, LAYERS, cc);
					if (!added) break;
				}
				return layers;
			})();
		});
	}

	return { run: run, PRIMITIVE_NAMES: PRIMITIVE_NAMES };
});
