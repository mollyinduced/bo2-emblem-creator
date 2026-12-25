/*
 * imgfilters.js — turn a photo into clean, flat, "hand-made emblem" art BEFORE
 * the shape optimizer runs. Flat colour regions + optional inked outlines are
 * exactly what 32 stacked shapes can reproduce well, so the emblem comes out
 * looking like something a person drew rather than a muddy photo trace.
 *
 * All operations work on a 2D canvas in place (RGBA). Zero dependencies.
 */
(function (root, factory) {
	if (typeof module === "object" && module.exports) module.exports = factory();
	else root.ImgFilters = factory();
})(typeof self !== "undefined" ? self : this, function () {
	"use strict";

	function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }

	// Cover-fit an image (or a sub-region of it) into a square canvas.
	function coverFit(src, size, region) {
		var c = document.createElement("canvas"); c.width = c.height = size;
		var cx = c.getContext("2d", { willReadFrequently: true });
		cx.imageSmoothingEnabled = true; cx.imageSmoothingQuality = "high";
		if (region) {
			// region is in the src's own pixel space
			cx.drawImage(src, region.x, region.y, region.w, region.h, 0, 0, size, size);
		} else {
			var iw = src.naturalWidth || src.width, ih = src.naturalHeight || src.height;
			var s = Math.max(size / iw, size / ih);
			cx.drawImage(src, (size - iw * s) / 2, (size - ih * s) / 2, iw * s, ih * s);
		}
		return c;
	}

	// Separable box blur, run `passes` times → approximates a Gaussian / bilateral flattening.
	function boxBlur(data, w, h, radius, passes) {
		if (radius < 1) return;
		var tmp = new Float32Array(w * h * 3);
		var src = new Float32Array(w * h * 3);
		for (var i = 0; i < w * h; i++) { src[i * 3] = data[i * 4]; src[i * 3 + 1] = data[i * 4 + 1]; src[i * 3 + 2] = data[i * 4 + 2]; }
		var win = radius * 2 + 1;
		for (var pass = 0; pass < passes; pass++) {
			// horizontal
			for (var y = 0; y < h; y++) {
				for (var ch = 0; ch < 3; ch++) {
					var sum = 0, row = y * w;
					for (var k = -radius; k <= radius; k++) sum += src[(row + clamp(k, 0, w - 1)) * 3 + ch];
					for (var x = 0; x < w; x++) {
						tmp[(row + x) * 3 + ch] = sum / win;
						var add = clamp(x + radius + 1, 0, w - 1), sub = clamp(x - radius, 0, w - 1);
						sum += src[(row + add) * 3 + ch] - src[(row + sub) * 3 + ch];
					}
				}
			}
			// vertical
			for (var x2 = 0; x2 < w; x2++) {
				for (var ch2 = 0; ch2 < 3; ch2++) {
					var sum2 = 0;
					for (var k2 = -radius; k2 <= radius; k2++) sum2 += tmp[(clamp(k2, 0, h - 1) * w + x2) * 3 + ch2];
					for (var y2 = 0; y2 < h; y2++) {
						src[(y2 * w + x2) * 3 + ch2] = sum2 / win;
						var add2 = clamp(y2 + radius + 1, 0, h - 1), sub2 = clamp(y2 - radius, 0, h - 1);
						sum2 += tmp[(add2 * w + x2) * 3 + ch2] - tmp[(sub2 * w + x2) * 3 + ch2];
					}
				}
			}
		}
		for (var j = 0; j < w * h; j++) { data[j * 4] = src[j * 3]; data[j * 4 + 1] = src[j * 3 + 1]; data[j * 4 + 2] = src[j * 3 + 2]; }
	}

	// Saturation + posterize (colour quantisation) → flat vivid regions.
	function quantize(data, w, h, levels, sat) {
		var step = 255 / Math.max(1, levels - 1);
		for (var i = 0; i < w * h; i++) {
			var r = data[i * 4], g = data[i * 4 + 1], b = data[i * 4 + 2];
			if (sat !== 1) {
				var y = 0.299 * r + 0.587 * g + 0.114 * b;
				r = clamp(y + (r - y) * sat, 0, 255); g = clamp(y + (g - y) * sat, 0, 255); b = clamp(y + (b - y) * sat, 0, 255);
			}
			data[i * 4] = Math.round(Math.round(r / step) * step);
			data[i * 4 + 1] = Math.round(Math.round(g / step) * step);
			data[i * 4 + 2] = Math.round(Math.round(b / step) * step);
		}
	}

	// Sobel edge ink: darken pixels on strong luminance edges → the bold outline look.
	function inkEdges(data, w, h, strength) {
		if (strength <= 0) return;
		var lum = new Float32Array(w * h);
		for (var i = 0; i < w * h; i++) lum[i] = 0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2];
		var thr = 120 - strength * 70;            // higher strength → more edges inked
		var out = new Uint8Array(w * h);
		for (var y = 1; y < h - 1; y++) {
			for (var x = 1; x < w - 1; x++) {
				var o = y * w + x;
				var gx = -lum[o - w - 1] - 2 * lum[o - 1] - lum[o + w - 1] + lum[o - w + 1] + 2 * lum[o + 1] + lum[o + w + 1];
				var gy = -lum[o - w - 1] - 2 * lum[o - w] - lum[o - w + 1] + lum[o + w - 1] + 2 * lum[o + w] + lum[o + w + 1];
				if (Math.sqrt(gx * gx + gy * gy) > thr) out[o] = 1;
			}
		}
		for (var p = 0; p < w * h; p++) if (out[p]) { data[p * 4] *= 0.15; data[p * 4 + 1] *= 0.15; data[p * 4 + 2] *= 0.15; }
	}

	// Remove a flat background by flooding inward from the borders.
	// Pixels connected to an edge and within `tol` of the border colour become transparent.
	function removeBackground(data, w, h, tol) {
		var seedR = 0, seedG = 0, seedB = 0, sc = 0;
		function samp(x, y) { var o = (y * w + x) * 4; seedR += data[o]; seedG += data[o + 1]; seedB += data[o + 2]; sc++; }
		for (var x = 0; x < w; x++) { samp(x, 0); samp(x, h - 1); }
		for (var y = 0; y < h; y++) { samp(0, y); samp(w - 1, y); }
		seedR /= sc; seedG /= sc; seedB /= sc;
		var tol2 = tol * tol;
		var visited = new Uint8Array(w * h);
		var stack = [];
		function match(o) { var dr = data[o * 4] - seedR, dg = data[o * 4 + 1] - seedG, db = data[o * 4 + 2] - seedB; return dr * dr + dg * dg + db * db <= tol2; }
		for (var bx = 0; bx < w; bx++) { push(bx, 0); push(bx, h - 1); }
		for (var by = 0; by < h; by++) { push(0, by); push(w - 1, by); }
		function push(px, py) { var o = py * w + px; if (!visited[o] && match(o)) { visited[o] = 1; stack.push(o); } }
		while (stack.length) {
			var o2 = stack.pop();
			var ox = o2 % w, oy = (o2 / w) | 0;
			if (ox > 0) push(ox - 1, oy);
			if (ox < w - 1) push(ox + 1, oy);
			if (oy > 0) push(ox, oy - 1);
			if (oy < h - 1) push(ox, oy + 1);
		}
		for (var q = 0; q < w * h; q++) if (visited[q]) data[q * 4 + 3] = 0;
	}

	// One-shot pipeline. Returns a NEW canvas (size×size) with the styled result (alpha may be 0 = bg).
	function process(src, size, o) {
		o = o || {};
		var c = coverFit(src, size, o.region);
		var cx = c.getContext("2d", { willReadFrequently: true });
		var im = cx.getImageData(0, 0, size, size);
		var d = im.data;
		if (o.smooth > 0) boxBlur(d, size, size, o.smooth, o.smoothPasses || 2);
		if (o.cartoon !== false) quantize(d, size, size, o.levels || 6, o.saturation != null ? o.saturation : 1.15);
		if (o.outline > 0) inkEdges(d, size, size, o.outline);
		if (o.removeBg) removeBackground(d, size, size, o.tolerance != null ? o.tolerance : 42);
		cx.putImageData(im, 0, 0);
		return c;
	}

	return { coverFit: coverFit, boxBlur: boxBlur, quantize: quantize, inkEdges: inkEdges, removeBackground: removeBackground, process: process };
});
