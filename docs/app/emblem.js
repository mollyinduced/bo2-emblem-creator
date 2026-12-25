/*
 * emblem.js — Black Ops 2 (T6) .emblem binary reader/writer
 *
 * Format (reverse-engineered + verified against a real Plutonium file, and
 * cross-checked with olie304/CallOfDutyEmblemSpecs):
 *
 *   An emblem is 32 layer slots, 44 bytes each = 1408 bytes ("emblem block").
 *   A Plutonium ".emblem" file on disk = a container header + that 1408 block
 *   appended at the very end.
 *
 *   Layer record (44 bytes, little-endian):
 *     0x00  uint16  EmblemID      (0xFFFF = empty slot)
 *     0x02  uint16  (padding, 0)
 *     0x04  float32 Red           0..1
 *     0x08  float32 Green         0..1
 *     0x0C  float32 Blue          0..1
 *     0x10  float32 Alpha         0..1
 *     0x14  float32 PosX          screen-center percent (-1..1)
 *     0x18  float32 PosY          screen-center percent (-1..1)
 *     0x1C  float32 ScaleX        log2 scale: trueScale = 2^value
 *     0x20  float32 ScaleY        log2 scale
 *     0x24  float32 Rotation      degrees
 *     0x28  uint8   Outlined      bool
 *     0x29  uint8   Flipped       bool
 *     0x2A  uint16  (padding, 0)
 */

(function (root, factory) {
	if (typeof module === "object" && module.exports) module.exports = factory();
	else root.Emblem = factory();
})(typeof self !== "undefined" ? self : this, function () {
	"use strict";

	var LAYER_SIZE = 44;
	var MAX_LAYERS = 32;
	var BLOCK_SIZE = LAYER_SIZE * MAX_LAYERS; // 1408
	var EMPTY_ID = 0xffff;

	// Container header captured verbatim from a genuine Plutonium file. Only the
	// trailing 1408-byte block is swapped on export, so everything the game reads
	// outside the block is byte-identical to what Plutonium itself wrote.
	// Clean header captured from a genuine Plutonium save. Diffing 8 valid files showed
	// the header is fully fixed EXCEPT: byte 0x00 (emblem index), the name (0x18), and a
	// Unix timestamp at 0x136. There is NO content checksum, so swapping the block is safe.
	var HEADER_B64 =
		"CAAAAIAFAAAGAAAA/wAAAAIAAAADAAAARW1ibGVtXzgAAAMAAAAAAAAABgAAAAAAAAANAAAAAAAAAAAAAAAAAAAADwAAAAAAAAAllQwAAAAAAQAAAAAAAAAHAQAAAr7vAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAOTK9FwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAASioZAAAAAAIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAPiZ4FIDAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==";

	var HEADER_INDEX_OFFSET = 0x00; // uint32 emblem index (slot number)
	var HEADER_TS_OFFSET = 0x136;   // uint32 Unix timestamp (not validated by the game)
	// Offset of the null-terminated emblem name inside the header.
	var HEADER_NAME_OFFSET = 0x18;
	var HEADER_NAME_MAX = 10; // name field spans 0x18..0x21; 0x22 is the next field

	function b64ToBytes(b64) {
		if (typeof Buffer !== "undefined") return new Uint8Array(Buffer.from(b64, "base64"));
		var bin = atob(b64);
		var out = new Uint8Array(bin.length);
		for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
		return out;
	}

	function bytesToB64(bytes) {
		if (typeof Buffer !== "undefined") return Buffer.from(bytes).toString("base64");
		var bin = "";
		for (var i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
		return btoa(bin);
	}

	function newLayer(id) {
		return {
			id: id,
			r: 1, g: 1, b: 1, a: 1,
			x: 0, y: 0,          // screen-center percent
			scaleX: 0, scaleY: 0, // log2 (0 => true scale 1.0)
			rotation: 0,
			outlined: false,
			flipped: false
		};
	}

	// True (linear) scale helpers.
	function trueScale(logVal) { return Math.pow(2, logVal); }
	function logScale(trueVal) { return Math.log(trueVal) / Math.LN2; }

	// Parse a 1408-byte block into an array of 32 layers (null for empty slots).
	function parseBlock(view, base) {
		var layers = [];
		for (var i = 0; i < MAX_LAYERS; i++) {
			var o = base + i * LAYER_SIZE;
			var id = view.getUint16(o, true);
			if (id === EMPTY_ID) { layers.push(null); continue; }
			layers.push({
				id: id,
				r: view.getFloat32(o + 0x04, true),
				g: view.getFloat32(o + 0x08, true),
				b: view.getFloat32(o + 0x0c, true),
				a: view.getFloat32(o + 0x10, true),
				x: view.getFloat32(o + 0x14, true),
				y: view.getFloat32(o + 0x18, true),
				scaleX: view.getFloat32(o + 0x1c, true),
				scaleY: view.getFloat32(o + 0x20, true),
				rotation: view.getFloat32(o + 0x24, true),
				outlined: view.getUint8(o + 0x28) !== 0,
				flipped: view.getUint8(o + 0x29) !== 0
			});
		}
		return layers;
	}

	// Heuristic sanity score for a candidate block alignment.
	function scoreBlock(view, base) {
		var score = 0;
		for (var i = 0; i < MAX_LAYERS; i++) {
			var o = base + i * LAYER_SIZE;
			if (o + LAYER_SIZE > view.byteLength) return -1;
			var id = view.getUint16(o, true);
			if (id === EMPTY_ID) { score += 0.25; continue; }
			if (id > 4000) return -1; // no BO2 shape id is this high
			var ok = true;
			for (var c = 0; c < 4; c++) {
				var v = view.getFloat32(o + 4 + c * 4, true);
				if (!(v >= -0.001 && v <= 1.001)) ok = false;
			}
			score += ok ? 1 : -1;
		}
		return score;
	}

	// Read any .emblem file (ArrayBuffer/Uint8Array). Returns {name, layers}.
	function parse(buffer) {
		var bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
		var view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

		// The emblem block normally sits at the very end of the file.
		var base = bytes.byteLength - BLOCK_SIZE;
		if (base < 0 || scoreBlock(view, base) < 0) {
			// Fall back to searching for the best-scoring alignment.
			var best = -1, bestBase = -1;
			for (var b = 0; b + BLOCK_SIZE <= bytes.byteLength; b++) {
				var s = scoreBlock(view, b);
				if (s > best) { best = s; bestBase = b; }
			}
			if (bestBase < 0) throw new Error("Not a recognisable .emblem file");
			base = bestBase;
		}

		var name = "";
		if (base >= HEADER_NAME_OFFSET + HEADER_NAME_MAX) {
			for (var n = 0; n < HEADER_NAME_MAX; n++) {
				var ch = bytes[HEADER_NAME_OFFSET + n];
				if (ch === 0) break;
				name += String.fromCharCode(ch);
			}
		}
		return { name: name || "Emblem_1", layers: parseBlock(view, base) };
	}

	// Serialise 32 layers into a raw 1408-byte block.
	function buildBlock(layers) {
		var out = new Uint8Array(BLOCK_SIZE);
		var view = new DataView(out.buffer);
		for (var i = 0; i < MAX_LAYERS; i++) {
			var o = i * LAYER_SIZE;
			var L = layers[i];
			if (!L) { view.setUint16(o, EMPTY_ID, true); continue; }
			view.setUint16(o, L.id & 0xffff, true);
			view.setUint16(o + 2, 0, true);
			view.setFloat32(o + 0x04, L.r, true);
			view.setFloat32(o + 0x08, L.g, true);
			view.setFloat32(o + 0x0c, L.b, true);
			view.setFloat32(o + 0x10, L.a, true);
			view.setFloat32(o + 0x14, L.x, true);
			view.setFloat32(o + 0x18, L.y, true);
			view.setFloat32(o + 0x1c, L.scaleX, true);
			view.setFloat32(o + 0x20, L.scaleY, true);
			view.setFloat32(o + 0x24, L.rotation, true);
			view.setUint8(o + 0x28, L.outlined ? 1 : 0);
			view.setUint8(o + 0x29, L.flipped ? 1 : 0);
			view.setUint16(o + 0x2a, 0, true);
		}
		return out;
	}

	// Build a full Plutonium container file (header + block). name/index optional.
	function buildFile(layers, name, index) {
		var header = b64ToBytes(HEADER_B64).slice();
		var view = new DataView(header.buffer, header.byteOffset, header.byteLength);
		view.setUint32(HEADER_INDEX_OFFSET, (index != null ? index : 1) >>> 0, true);
		if (name) {
			for (var i = 0; i < HEADER_NAME_MAX; i++) {
				header[HEADER_NAME_OFFSET + i] = i < name.length ? name.charCodeAt(i) & 0x7f : 0;
			}
		}
		var block = buildBlock(layers);
		var out = new Uint8Array(header.length + block.length);
		out.set(header, 0);
		out.set(block, header.length);
		return out;
	}

	return {
		LAYER_SIZE: LAYER_SIZE,
		MAX_LAYERS: MAX_LAYERS,
		BLOCK_SIZE: BLOCK_SIZE,
		EMPTY_ID: EMPTY_ID,
		newLayer: newLayer,
		trueScale: trueScale,
		logScale: logScale,
		parse: parse,
		buildBlock: buildBlock,
		buildFile: buildFile,
		_b64ToBytes: b64ToBytes,
		_bytesToB64: bytesToB64
	};
});
