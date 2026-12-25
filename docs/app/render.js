/*
 * render.js — draws a BO2 emblem (array of 32 layer records) onto a canvas.
 *
 * Coordinate model (all tunable; confirmed/adjusted during in-game verification):
 *   - Position x/y are screen-center percent in [-1,1]; 0,0 = centre.
 *   - Scale is stored log2; true scale = 2^value. A layer at true scale 1.0 is
 *     drawn at BASE_FRAC of the canvas.
 *   - Layers render bottom-first (index 0 is the back layer).
 */
(function (root, factory) {
	if (typeof module === "object" && module.exports) module.exports = factory();
	else root.Render = factory();
})(typeof self !== "undefined" ? self : this, function () {
	"use strict";

	// Tunables (calibrated against in-game emblems; overridable via ?base=&pos= URL params)
	// BASE_FRAC 0.971 derived exactly: a Full Circle (236/256px art) at trueScale 1.1173
	// fills the in-game grid width  =>  256 / (236 * 1.1173) ≈ 0.971.
	var BASE_FRAC = 1.07; // canvas fraction covered by a true-scale-1.0 shape
	var POS_FRAC = 1.09;    // position spread — pending exact grid measurement

	var _imgCache = {};    // id -> {img, loaded}
	var _tintCache = {};   // key -> canvas

	function loadImage(id, fileFor, onload) {
		var c = _imgCache[id];
		if (c) { if (c.loaded && onload) onload(); return c; }
		var img = new Image();
		c = _imgCache[id] = { img: img, loaded: false };
		img.onload = function () { c.loaded = true; if (onload) onload(); };
		img.onerror = function () { c.loaded = false; };
		img.src = fileFor(id);
		return c;
	}

	// Produce a flat-tinted sprite (shape alpha preserved, colour replaced).
	function tinted(id, img, r, g, b) {
		var key = id + ":" + r + "," + g + "," + b;
		if (_tintCache[key]) return _tintCache[key];
		var w = img.naturalWidth || 256, h = img.naturalHeight || 256;
		var cv = document.createElement("canvas");
		cv.width = w; cv.height = h;
		var cx = cv.getContext("2d");
		cx.drawImage(img, 0, 0);
		cx.globalCompositeOperation = "source-in";
		cx.fillStyle = "rgb(" + Math.round(r * 255) + "," + Math.round(g * 255) + "," + Math.round(b * 255) + ")";
		cx.fillRect(0, 0, w, h);
		cx.globalCompositeOperation = "source-over";
		_tintCache[key] = cv;
		return cv;
	}

	// Hollow outline sprite: only the shape's edge, in the layer colour. In BO2,
	// "Outlined" makes a shape hollow (just its outline) so lower layers show through.
	var OUTLINE_W = 5; // erosion width in 256-space px (scales with the layer)
	function outlineSprite(id, img, r, g, b) {
		var key = id + ":OL:" + r + "," + g + "," + b;
		if (_tintCache[key]) return _tintCache[key];
		var w = img.naturalWidth || 256, h = img.naturalHeight || 256;
		// eroded interior = intersection of the mask shifted in 8 directions
		var hole = document.createElement("canvas"); hole.width = w; hole.height = h;
		var hx = hole.getContext("2d");
		hx.drawImage(img, 0, 0);
		hx.globalCompositeOperation = "destination-in";
		var W = OUTLINE_W, shifts = [[W, 0], [-W, 0], [0, W], [0, -W], [W, W], [-W, -W], [W, -W], [-W, W]];
		for (var i = 0; i < shifts.length; i++) hx.drawImage(img, shifts[i][0], shifts[i][1]);
		// ring = full tinted shape minus the eroded interior
		var cv = document.createElement("canvas"); cv.width = w; cv.height = h;
		var cx = cv.getContext("2d");
		cx.drawImage(img, 0, 0);
		cx.globalCompositeOperation = "source-in";
		cx.fillStyle = "rgb(" + Math.round(r * 255) + "," + Math.round(g * 255) + "," + Math.round(b * 255) + ")";
		cx.fillRect(0, 0, w, h);
		cx.globalCompositeOperation = "destination-out";
		cx.drawImage(hole, 0, 0);
		_tintCache[key] = cv;
		return cv;
	}

	function drawLayer(ctx, L, size, fileFor, onNeedRedraw) {
		var rec = loadImage(L.id, fileFor, onNeedRedraw);
		if (!rec.loaded) return;
		var img = rec.img;

		var half = size / 2;
		var px = half + L.x * half * POS_FRAC * 2;
		var py = half + L.y * half * POS_FRAC * 2;
		var base = size * BASE_FRAC;
		var sx = Math.pow(2, L.scaleX) * (L.flipped ? -1 : 1);
		var sy = Math.pow(2, L.scaleY);

		ctx.save();
		ctx.globalAlpha = Math.max(0, Math.min(1, L.a));
		ctx.translate(px, py);
		ctx.rotate(L.rotation * Math.PI / 180);
		ctx.scale(sx, sy);
		var dw = base, dh = base;
		// Outlined layers render hollow (edge only); normal layers render filled.
		var spr = L.outlined ? outlineSprite(L.id, img, L.r, L.g, L.b) : tinted(L.id, img, L.r, L.g, L.b);
		ctx.drawImage(spr, -dw / 2, -dh / 2, dw, dh);
		ctx.restore();
	}

	function render(ctx, layers, fileFor, onNeedRedraw) {
		var size = ctx.canvas.width;
		ctx.setTransform(1, 0, 0, 1, 0, 0);
		ctx.clearRect(0, 0, size, size);
		for (var i = 0; i < layers.length; i++) {
			if (layers[i]) drawLayer(ctx, layers[i], size, fileFor, onNeedRedraw);
		}
	}

	// Render a single layer (for thumbnails).
	function renderThumb(ctx, L, fileFor, onNeedRedraw) {
		var size = ctx.canvas.width;
		ctx.setTransform(1, 0, 0, 1, 0, 0);
		ctx.clearRect(0, 0, size, size);
		if (L) drawLayer(ctx, { id: L.id, r: L.r, g: L.g, b: L.b, a: 1, x: 0, y: 0, scaleX: 0, scaleY: 0, rotation: 0, outlined: false, flipped: false }, size, fileFor, onNeedRedraw);
	}

	function preload(ids, fileFor, oneach) {
		ids.forEach(function (id) { loadImage(id, fileFor, oneach); });
	}

	function clearCaches() { _tintCache = {}; }

	return {
		render: render,
		renderThumb: renderThumb,
		preload: preload,
		clearCaches: clearCaches,
		tunables: function () { return { BASE_FRAC: BASE_FRAC, POS_FRAC: POS_FRAC }; },
		setTunables: function (o) { if (o.BASE_FRAC != null) BASE_FRAC = o.BASE_FRAC; if (o.POS_FRAC != null) POS_FRAC = o.POS_FRAC; }
	};
});
