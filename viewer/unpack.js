// unpack.js: b574, the decoder of a packed page (src/page/packData.ts). Only a packed page carries it: renderViewHtml inlines
// this file's one expression in the data slot, `window.C4PM_DATA = <this expression>(<packed data>);`, so the page data is the
// plain object again before any other script runs. A plain page (most pages) never includes this file.
//
// CONTRACT  (this expression) is a function unpack(packed) -> the plain page data. JSON.stringify of the result is byte for
//           byte the plain page data the packer was given (key order included). A value that is not a packed page
//           (no c4mpPacked) is returned as it is.
// Packed node: [shape index, ...values]. Each key of the shape is `name` (the next value; `children` holds packed nodes),
// `name=<json>` (that constant; `children=[]` a new empty array) or `name~<rule>` (computed, see RULES below and the header
// of packData.ts). Rules run in a fixed order after the stored values are read, because some use others.
(function () {
  'use strict';

  function lineCount(n) { return n === 1 ? '1 line' : n + ' lines'; }

  function unpack(packed) {
    if (!packed || typeof packed !== 'object' || packed.c4mpPacked === undefined) return packed;
    if (packed.c4mpPacked !== 1) throw new Error('c4mp: packed page format ' + packed.c4mpPacked + ' is newer than this viewer');
    const SW = packed.slot[0];
    const SH = packed.slot[1];
    const BW = packed.bean[0];
    const BH = packed.bean[1];
    const HEAD = packed.head;
    const PAD = packed.pad;
    // One parsed form per shape: [kind, name, rule or constant] (kind 0 stored, 1 constant, 2 computed, 3 hidden).
    const shapes = packed.shapes.map(function (keys) {
      return keys.map(function (k) {
        // a key name has neither '~' nor '=' (the packer refuses one), so the first of them ends the name
        const t = k.indexOf('~');
        const e = k.indexOf('=');
        if (e >= 0 && (t < 0 || e < t)) return [1, k.slice(0, e), JSON.parse(k.slice(e + 1))];
        if (t >= 0) return [2, k.slice(0, t), k.slice(t + 1)];
        return k.charAt(0) === '#' ? [3, k.slice(1), null] : [0, k, null];
      });
    });
    function gridAt(n, p, g) {
      const i = g[0];
      const count = g[1];
      const cols = g[2];
      const rows = Math.ceil(count / cols);
      const inLastRow = count - (rows - 1) * cols;
      const row = Math.floor(i / cols);
      const col = i % cols;
      const centre = row === rows - 1 ? ((cols - inLastRow) * SW) / 2 : 0;
      const sx = PAD + 0 + col * SW + centre;
      const sy = HEAD + PAD + 0 + row * SH;
      const K = p.scale;
      const slotX = p.x + sx * K;
      const slotY = p.y + sy * K;
      return { x: slotX + (SW * K - n.w) / 2, y: slotY + (SH * K - n.h) / 2 };
    }
    // Computed values, in this order (a later rule may use an earlier one's result).
    const RULES = [
      ['file', 'p', function (n, p) { return p.file; }],
      ['id', 'pn', function (n, p) { return p.id + '.' + n.name; }],
      ['file', 'id', function (n) { return n.id; }],
      ['id', 'fn', function (n) { return n.file + '#' + n.name; }],
      ['id', 'f', function (n) { return n.file; }],
      ['scale', 'p', function (n, p) { return p.scale; }],
      ['w', 's', function (n) { return SW * n.scale; }],
      ['h', 's', function (n) { return SH * n.scale; }],
      // x~g / y~g: where the parent's grid (#cols) puts child i of count: arrangeSlots + layoutTree.place, same arithmetic
      ['x', 'g', function (n, p, g) { return gridAt(n, p, g).x; }],
      ['y', 'g', function (n, p, g) { return gridAt(n, p, g).y; }],
      ['bubble', 'b', function (n, p) {
        const bw = BW * p.scale;
        const bh = BH * p.scale;
        return { x: n.x + (n.w - bw) / 2, y: n.y + (n.h - bh) / 2, w: bw, h: bh };
      }],
      ['headerH', 's', function (n) { return HEAD * n.scale; }],
      ['weight', 'l', function (n) { return n.endLine - n.line + 1; }],
      ['detail', 'kw', function (n) { return n.kind + ' · ' + lineCount(n.weight); }],
      ['detail', 'w', function (n) { return lineCount(n.weight); }],
    ];

    // arr: a packed node; parent: the decoded parent (null for a root); grid: [index, count, cols] of the parent grid or null
    function node(arr, parent, grid) {
      const shape = shapes[arr[0]];
      const vals = {};
      const computed = {};
      let next = 1;
      let kids = null;
      let cols = 0;
      for (let i = 0; i < shape.length; i++) {
        const s = shape[i];
        if (s[0] === 0) {
          if (s[1] === 'children') kids = arr[next++];
          else vals[s[1]] = arr[next++];
        } else if (s[0] === 1) {
          vals[s[1]] = s[1] === 'children' && Array.isArray(s[2]) ? [] : s[2];
        } else if (s[0] === 2) {
          computed[s[1] + '~' + s[2]] = true;
        } else {
          cols = arr[next++];   // #cols
        }
      }
      for (let r = 0; r < RULES.length; r++) {
        const rule = RULES[r];
        if (computed[rule[0] + '~' + rule[1]]) vals[rule[0]] = rule[2](vals, parent, grid);
      }
      // The object in the shape's key order (hidden keys left out), so it serializes as the plain data did.
      const out = {};
      for (let i = 0; i < shape.length; i++) {
        if (shape[i][0] === 3) continue;
        const k = shape[i][1];
        out[k] = k === 'children' && kids !== null ? [] : vals[k];
      }
      if (kids !== null) {
        for (let i = 0; i < kids.length; i++) out.children.push(node(kids[i], out, cols > 0 ? [i, kids.length, cols] : null));
      }
      return out;
    }

    const data = packed.data;
    for (let i = 0; i < packed.roots.length; i++) {
      const path = packed.roots[i].split('.');
      let holder = data;
      for (let j = 0; j < path.length - 1; j++) holder = holder[path[j]];
      const last = path[path.length - 1];
      holder[last] = node(holder[last], null, null);
    }
    return data;
  }

  return unpack;
})()
