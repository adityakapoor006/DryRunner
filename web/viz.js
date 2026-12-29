// Turns one trace step into visuals: variables, arrays with pointer arrows, grids, maps, sets,
// stacks/queues, linked lists and trees. Shapes are inferred from the data, not from the problem.
(() => {
  const PTR_COLORS = ["#e0af68", "#9ece6a", "#f7768e", "#7dcfff", "#bb9af7", "#ff9e64", "#73daca", "#c0caf5"];
  const POINTER_NAMES = new Set(["i", "j", "k", "l", "r", "p", "q", "lo", "hi", "low", "high", "left", "right", "mid",
    "start", "end", "slow", "fast", "idx", "index", "ptr", "cur", "curr", "pos", "top", "head", "tail", "front",
    "rear", "row", "col", "read", "write", "first", "last", "prev", "next", "begin", "x", "y"]);
  const POINTER_SUFFIX = /(idx|index|ptr|pos|left|right|start|end|lo|hi|mid)$/i;
  // a node's value field: `val` in LeetCode classes, but user classes may call it value/data/key/...
  const VAL_NAMES = ["val", "value", "data", "key", "v", "x", "num", "item"];
  function nval(f) {
    if (!f) return undefined;
    for (const n of VAL_NAMES) if (n in f) return f[n];
    return Object.values(f).find((x) => x && x.k === "p");
  }
  const isTreeFields = (f) => "left" in f || "right" in f;
  const SIZE_NAMES = new Set(["n", "m"]);
  const INTISH = new Set(["int", "long", "short", "byte", "Integer", "Long", "Short", "Byte"]);

  const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

  function colorFor(name) {
    let h = 0;
    for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    return PTR_COLORS[h % PTR_COLORS.length];
  }

  const isScalar = (v) => v && (v.k === "p" || v.k === "s" || v.k === "null");

  // ---------------------------------------------------------------- text summaries

  function fmt(v, heap, depth = 0) {
    if (!v) return "?";
    switch (v.k) {
      case "null": return "null";
      case "p": return v.t === "char" || v.t === "Character" ? `'${v.v}'` : String(v.v);
      case "s": return JSON.stringify(v.v);
      case "r": {
        const o = heap[v.id];
        if (!o) return v.cut ? "…" : "?";
        if (o.kind === "array" || o.kind === "list" || o.kind === "set") {
          if (depth > 2) return "[…]";
          const total = o.len ?? o.size ?? o.items.length;
          const parts = o.items.slice(0, 10).map((x) => fmt(x, heap, depth + 1));
          const open = o.kind === "set" ? "{" : "[", close = o.kind === "set" ? "}" : "]";
          return open + parts.join(", ") + (total > 10 ? ", …" : "") + close;
        }
        if (o.kind === "map") {
          if (depth > 2) return "{…}";
          const parts = o.entries.slice(0, 8).map(([k, x]) => `${fmt(k, heap, depth + 1)}: ${fmt(x, heap, depth + 1)}`);
          return "{" + parts.join(", ") + (o.entries.length > 8 ? ", …" : "") + "}";
        }
        if (o.kind === "object") {
          const f = o.fields || {};
          if (isTreeFields(f)) return `${o.type}(${nval(f) ? fmt(nval(f), heap, 3) : "…"})`;
          if ("next" in f) {
            const vals = [];
            let cur = v, seen = new Set();
            while (cur && cur.k === "r" && !seen.has(cur.id) && vals.length < 8) {
              seen.add(cur.id);
              const n = heap[cur.id];
              if (!n) break;
              vals.push(nval(n.fields) ? fmt(nval(n.fields), heap, 3) : "•");
              cur = n.fields.next;
            }
            return vals.join("→") + (cur && cur.k === "r" ? "→…" : "");
          }
          if (o.opaque || depth > 1) return o.type;
          const parts = Object.entries(f).slice(0, 4).map(([k, x]) => `${k}=${fmt(x, heap, depth + 1)}`);
          return `${o.type}{${parts.join(", ")}}`;
        }
        return "?";
      }
    }
    return "?";
  }

  // ---------------------------------------------------------------- classification

  function seqOf(o) { return o && (o.kind === "array" || o.kind === "list") ? o : null; }

  function classify(o, heap) {
    if (!o) return "missing";
    if (o.kind === "array" || o.kind === "list") {
      const items = o.items;
      const rowish = (it) => it.k === "null" || (it.k === "r" && seqOf(heap[it.id]) && heap[it.id].items.every(isScalar));
      if (items.length > 0 && items.some((it) => it.k === "r") && items.every(rowish)) return "matrix";
      return "seq";
    }
    if (o.kind === "map") return "map";
    if (o.kind === "set") return "set";
    if (o.kind === "object") {
      const f = o.fields || {};
      if (isTreeFields(f)) return "tree";
      if ("next" in f) return "linked";
      return "object";
    }
    return "missing";
  }

  // ---------------------------------------------------------------- frames & diffs

  function collectVars(step, frame) {
    const heap = step.heap, out = [];
    for (const x of frame.vars) out.push({ name: x.n, v: x.v });
    if (frame.this && frame.this.k === "r") {
      const o = heap[frame.this.id];
      if (o && o.kind === "object") for (const [fn, fv] of Object.entries(o.fields)) out.push({ name: "this." + fn, v: fv });
    }
    for (const s of step.statics || []) out.push({ name: s.n, v: s.v });
    return out;
  }

  /** The frame in the previous step that corresponds to `sel` in this step (same depth from the bottom, same method). */
  function matchFrame(prev, step, sel) {
    if (!prev) return null;
    const fromBottom = step.frames.length - 1 - sel;
    const p = prev.frames[prev.frames.length - 1 - fromBottom];
    return p && p.method === step.frames[sel].method ? p : null;
  }

  // ---------------------------------------------------------------- renderers

  function pointerBadges(names) {
    return names.map((n) => `<span class="ptr" style="--c:${colorFor(n)}">▲ ${esc(n)}</span>`).join("");
  }

  function renderSeq(label, o, heap, prevObj, pointers, opts = {}) {
    const items = o.items;
    const total = o.len ?? o.size ?? items.length;
    const ptrAt = new Map();
    for (const p of pointers) {
      if (p.value < -1 || p.value > items.length) continue;
      if (!ptrAt.has(p.value)) ptrAt.set(p.value, []);
      ptrAt.get(p.value).push(p.name);
    }
    const roleLabels = {};
    if (o.type === "Stack" && items.length) roleLabels[items.length - 1] = "top";
    if (o.type === "ArrayDeque" && items.length) { roleLabels[0] = "first"; if (items.length > 1) roleLabels[items.length - 1] = "last"; }
    if (o.type === "LinkedList" && items.length) { roleLabels[0] = "first"; if (items.length > 1) roleLabels[items.length - 1] = "last"; }
    if (o.type === "PriorityQueue" && items.length) roleLabels[0] = "peek";

    const cell = (idx, inner, cls = "") => {
      const ptrs = ptrAt.get(idx) || [];
      return `<div class="cell-col">
        <div class="idx">${idx >= 0 && idx < total ? idx : ""}${roleLabels[idx] ? `<span class="role">${roleLabels[idx]}</span>` : ""}</div>
        <div class="cell ${cls}">${inner}</div>
        <div class="ptrs">${pointerBadges(ptrs)}</div>
      </div>`;
    };
    let cells = "";
    if (ptrAt.has(-1)) cells += cell(-1, "", "ghost");
    // deques grow/shrink at the front (push/pop), so line items up from the back when diffing
    const shift = o.type === "ArrayDeque" && prevObj ? prevObj.items.length - items.length : 0;
    items.forEach((it, idx) => {
      const now = fmt(it, heap);
      const pIdx = idx + shift;
      const changed = prevObj && (pIdx < 0 || pIdx >= prevObj.items.length || fmtShallow(prevObj.items[pIdx]) !== fmtShallow(it));
      const ptrHere = ptrAt.has(idx);
      cells += cell(idx, esc(now), (changed ? "chg " : "") + (ptrHere ? "hit " : "") + (it.k === "r" ? "wide" : ""));
    });
    if (ptrAt.has(items.length)) cells += cell(items.length, "", "ghost");
    if (!items.length && !ptrAt.size) cells = `<div class="empty-seq">empty</div>`;
    const more = total > items.length ? `<span class="more">… +${total - items.length} more</span>` : "";
    const note = o.type === "PriorityQueue" ? `<span class="note">heap order</span>` : "";
    return structBox(label, `${o.type}${o.kind === "array" ? "" : ` · size ${total}`}`, `<div class="arr">${cells}${more}</div>${note}`, opts);
  }

  // shallow identity-ish comparison for diffing items across steps
  function fmtShallow(v) {
    if (!v) return "?";
    if (v.k === "r") return "r" + v.id;
    if (v.k === "null") return "null";
    return v.k + ":" + v.v;
  }

  function renderMatrix(label, o, heap, prevHeap, pointers) {
    const rows = o.items.map((it) => (it.k === "r" ? heap[it.id] : null));
    const prevRows = (() => {
      const p = prevHeap[o.id_];
      return p ? p.items.map((it) => (it.k === "r" ? prevHeap[it.id] : null)) : null;
    })();
    const cols = Math.max(0, ...rows.map((r) => (r ? r.items.length : 0)));
    const find = (names) => pointers.find((p) => names.includes(p.name));
    let rp = find(["i", "r", "row", "x"]);
    let cp = find(["j", "c", "col", "y"]);
    if (rp && (rp.value < 0 || rp.value >= rows.length)) rp = null;
    if (cp && (cp.value < 0 || cp.value >= cols)) cp = null;

    let html = `<table class="grid"><thead><tr><th class="corner"></th>`;
    for (let c = 0; c < cols; c++) {
      html += `<th class="${cp && cp.value === c ? "hit" : ""}">${c}${cp && cp.value === c ? `<div class="ptr-mini" style="--c:${colorFor(cp.name)}">${esc(cp.name)}</div>` : ""}</th>`;
    }
    html += `</tr></thead><tbody>`;
    rows.forEach((row, r) => {
      const rowHit = rp && rp.value === r;
      html += `<tr class="${rowHit ? "row-hit" : ""}"><th class="${rowHit ? "hit" : ""}">${rowHit ? `<span class="ptr-mini" style="--c:${colorFor(rp.name)}">${esc(rp.name)}</span>` : ""}${r}</th>`;
      for (let c = 0; c < cols; c++) {
        if (!row) { html += `<td class="nil">${c === 0 ? "null" : ""}</td>`; continue; }
        const it = row.items[c];
        if (!it) { html += `<td class="nil"></td>`; continue; }
        const prow = prevRows ? prevRows[r] : null;
        const changed = prevRows && (!prow || fmtShallow(prow.items[c]) !== fmtShallow(it));
        const hit = rowHit && cp && cp.value === c;
        html += `<td class="${changed ? "chg" : ""} ${hit ? "hit" : ""}">${esc(fmt(it, heap))}</td>`;
      }
      html += `</tr>`;
    });
    html += `</tbody></table>`;
    return structBox(label, `${o.type} · ${rows.length}×${cols}`, `<div class="grid-wrap">${html}</div>`);
  }

  function renderMap(label, o, heap, prevObj, prevHeap) {
    const prev = new Map();
    if (prevObj) for (const [k, v] of prevObj.entries) prev.set(fmt(k, prevHeap), fmt(v, prevHeap));
    let rows = "";
    for (const [k, v] of o.entries) {
      const ks = fmt(k, heap), vs = fmt(v, heap);
      const changed = prevObj && prev.get(ks) !== vs;
      rows += `<tr class="${changed ? "chg" : ""}"><td class="k">${esc(ks)}</td><td class="v">${esc(vs)}</td></tr>`;
    }
    if (!o.entries.length) rows = `<tr><td colspan="2" class="empty-seq">empty</td></tr>`;
    return structBox(label, `${o.type} · size ${o.entries.length}`,
      `<table class="map"><thead><tr><th>key</th><th>value</th></tr></thead><tbody>${rows}</tbody></table>`);
  }

  function renderSet(label, o, heap, prevObj, prevHeap) {
    const before = new Set(prevObj ? prevObj.items.map((x) => fmt(x, prevHeap)) : []);
    const chips = o.items.map((x) => {
      const s = fmt(x, heap);
      return `<span class="chip ${prevObj && !before.has(s) ? "chg" : ""}">${esc(s)}</span>`;
    }).join("") || `<span class="empty-seq">empty</span>`;
    return structBox(label, `${o.type} · size ${o.size ?? o.items.length}`, `<div class="chips">${chips}</div>`);
  }

  function renderObject(label, o, heap, prevObj) {
    const rows = Object.entries(o.fields || {}).map(([k, v]) => {
      const changed = prevObj && prevObj.fields && fmtShallow(prevObj.fields[k]) !== fmtShallow(v);
      return `<tr class="${changed ? "chg" : ""}"><td class="k">${esc(k)}</td><td class="v">${esc(fmt(v, heap))}</td></tr>`;
    }).join("");
    return structBox(label, o.type, o.opaque ? `<div class="note">(library object)</div>` : `<table class="map">${rows}</table>`);
  }

  function renderLinked(refVars, heap, prevHeap, ctxIds = []) {
    const labels = new Map();
    for (const rv of refVars) {
      if (!labels.has(rv.v.id)) labels.set(rv.v.id, []);
      labels.get(rv.v.id).push(rv.name);
    }
    const chainFrom = (id) => {
      const ids = [], seen = new Set();
      let cur = id, cycleTo = null;
      while (cur && ids.length < 40) {
        if (seen.has(cur)) { cycleTo = cur; break; }
        seen.add(cur);
        ids.push(cur);
        const n = heap[cur];
        const nx = n && n.fields.next;
        cur = nx && nx.k === "r" ? nx.id : null;
      }
      return { ids, cycleTo, cutoff: cur && !cycleTo };
    };
    // caller frames' nodes give the full list; only chains touching this frame's variables are drawn
    const starts = [...new Set([...ctxIds, ...refVars.map((r) => r.v.id)])];
    const chains = starts.map(chainFrom).filter((c) => c.ids.some((id) => labels.has(id)))
      .sort((a, b) => b.ids.length - a.ids.length);
    const drawn = new Set();
    let html = "";
    for (const ch of chains) {
      if (drawn.has(ch.ids[0])) continue;
      let row = "";
      let joined = null;
      for (const id of ch.ids) {
        if (drawn.has(id)) { joined = id; break; }
        drawn.add(id);
        const n = heap[id], pn = prevHeap[id];
        const val = nval(n.fields) !== undefined ? fmt(nval(n.fields), heap) : n.type;
        const changed = pn && (fmtShallow(pn.fields.next) !== fmtShallow(n.fields.next) || fmtShallow(nval(pn.fields)) !== fmtShallow(nval(n.fields)));
        const names = labels.get(id) || [];
        row += `<div class="lnode-col">
          <div class="ptrs top">${names.map((nm) => `<span class="ptr" style="--c:${colorFor(nm)}">${esc(nm)} ▼</span>`).join("")}</div>
          <div class="lnode ${changed ? "chg" : ""} ${names.length ? "hit" : ""}">${esc(val)}</div>
        </div><div class="arrow">→</div>`;
      }
      if (joined) row += `<div class="lnull join">joins ${esc(fmt(nval(heap[joined].fields), heap))}</div>`;
      else if (ch.cycleTo) row += `<div class="lnull cycle">↺ back to ${esc(fmt(nval(heap[ch.cycleTo].fields), heap))}</div>`;
      else if (ch.cutoff) row += `<div class="lnull">…</div>`;
      else row += `<div class="lnull">null</div>`;
      html += `<div class="lchain">${row}</div>`;
    }
    const names = refVars.map((r) => r.name).join(", ");
    return structBox(names, "linked list", html);
  }

  function renderTree(refVars, heap, prevHeap, ctxIds = []) {
    const labels = new Map();
    for (const rv of refVars) {
      if (!labels.has(rv.v.id)) labels.set(rv.v.id, []);
      labels.get(rv.v.id).push(rv.name);
    }
    const kids = (id) => {
      const n = heap[id];
      if (!n) return [];
      const l = n.fields.left, r = n.fields.right;
      return [l && l.k === "r" ? l.id : null, r && r.k === "r" ? r.id : null];
    };
    // roots: var-referenced nodes that aren't inside another var-referenced node's subtree
    const subtree = (id) => {
      const s = new Set(), st = [id];
      while (st.length && s.size < 200) {
        const x = st.pop();
        if (!x || s.has(x)) continue;
        s.add(x);
        st.push(...kids(x));
      }
      return s;
    };
    // caller frames' nodes reveal the whole tree; only trees containing this frame's variables are drawn
    const ids = [...new Set([...ctxIds, ...labels.keys()])];
    const trees = ids.map((id) => ({ id, nodes: subtree(id) }));
    const roots = trees
      .filter((t) => !trees.some((o) => o.id !== t.id && o.nodes.has(t.id) && !(t.nodes.has(o.id))))
      .filter((t) => [...labels.keys()].some((id) => t.nodes.has(id)))
      .filter((t, i, arr) => arr.findIndex((u) => u.nodes.has(t.id) && t.nodes.has(u.id)) === i);
    let html = "";
    for (const root of roots) {
      // layout: in-order x, depth y
      const pos = new Map();
      let x = 0, maxD = 0;
      const seen = new Set();
      const walk = (id, d) => {
        if (!id || seen.has(id) || d > 9) return;
        seen.add(id);
        const [l, r] = kids(id);
        walk(l, d + 1);
        pos.set(id, { x: x++, d });
        maxD = Math.max(maxD, d);
        walk(r, d + 1);
      };
      walk(root.id, 0);
      const DX = 46, DY = 62, R = 17, PADX = 26, PADY = 26;
      const W = Math.max(1, x) * DX + PADX, H = (maxD + 1) * DY + PADY + 10;
      let edges = "", nodes = "";
      for (const [id, p] of pos) {
        const cx = PADX / 2 + p.x * DX + DX / 2 - 10, cy = PADY / 2 + p.d * DY + R;
        for (const k of kids(id)) {
          const q = k && pos.get(k);
          if (!q) continue;
          const kx = PADX / 2 + q.x * DX + DX / 2 - 10, ky = PADY / 2 + q.d * DY + R;
          edges += `<line x1="${cx}" y1="${cy}" x2="${kx}" y2="${ky}" />`;
        }
        const n = heap[id], pn = prevHeap[id];
        const changed = pn && (["left", "right"].some((f) => fmtShallow(pn.fields[f]) !== fmtShallow(n.fields[f])) || fmtShallow(nval(pn.fields)) !== fmtShallow(nval(n.fields)));
        const names = labels.get(id) || [];
        const val = nval(n.fields) !== undefined ? fmt(nval(n.fields), heap) : "•";
        nodes += `<g class="tnode ${changed ? "chg" : ""} ${names.length ? "hit" : ""}">
          <circle cx="${cx}" cy="${cy}" r="${R}" style="${names.length ? `stroke:${colorFor(names[0])}` : ""}"/>
          <text x="${cx}" y="${cy + 4}">${esc(val)}</text>
          ${names.map((nm, i) => `<text class="tlabel" x="${cx}" y="${cy + R + 13 + i * 12}" style="fill:${colorFor(nm)}">${esc(nm)}</text>`).join("")}
        </g>`;
      }
      html += `<svg class="tree" width="${W}" height="${H + 14}" viewBox="0 0 ${W} ${H + 14}">${edges}${nodes}</svg>`;
    }
    return structBox(refVars.map((r) => r.name).join(", "), "binary tree", `<div class="tree-wrap">${html}</div>`);
  }

  function structBox(label, type, body, opts = {}) {
    return `<div class="struct ${opts.cls || ""}">
      <div class="struct-head"><span class="vname">${esc(label)}</span><span class="vtype">${esc(type)}</span></div>
      ${body}
    </div>`;
  }

  // ---------------------------------------------------------------- main render

  function render(container, trace, idx, sel, opts) {
    container.innerHTML = snapshot(trace, idx, sel, opts);
  }

  /** HTML for one step. opts.base: step index to diff against (default: the previous step); opts.bare: no banners. */
  function snapshot(trace, idx, sel, opts = {}) {
    const step = trace.steps[idx];
    const baseIdx = opts.base !== undefined ? opts.base : idx - 1;
    const prev = baseIdx >= 0 && baseIdx !== idx ? trace.steps[baseIdx] : null;
    const frame = step.frames[sel] || step.frames[0];
    if (!frame) return `<div class="empty">No user frame at this step.</div>`;
    const heap = step.heap, prevHeap = prev ? prev.heap : {};
    const pframe = matchFrame(prev, step, Math.min(sel, step.frames.length - 1));
    const vars = collectVars(step, frame);
    for (const x of opts.extraVars || []) if (!vars.some((v) => v.name === x.name)) vars.push({ ...x, scoped: true });
    const pvars = new Map();
    if (pframe) for (const pv of collectVars(prev, pframe)) pvars.set(pv.name, pv.v);

    let html = "";

    // banners
    const last = !opts.bare && idx === trace.steps.length - 1;
    if (step.kind === "return" && !opts.bare) {
      html += `<div class="banner ret">↩ <b>${esc(step.method)}</b> returns <code>${esc(fmt(step.ret, heap))}</code></div>`;
    }
    if (last && trace.error) {
      html += `<div class="banner err">✖ ${trace.error.line > 0 ? `Line ${trace.error.line}: ` : ""}${esc(trace.error.message)}</div>`;
    } else if (last && trace.result !== undefined && trace.result !== null) {
      html += `<div class="banner ok">✓ Finished · ${esc(trace.resultLabel || "result")}: <code>${esc(trace.result)}</code></div>`;
    }
    if (last && trace.truncated) {
      html += `<div class="banner warn">Showing the first ${trace.maxSteps} steps only.</div>`;
    }

    // scalars
    const scalars = vars.filter((x) => isScalar(x.v));
    const refs = vars.filter((x) => x.v && x.v.k === "r");
    if (scalars.length) {
      html += `<div class="section-label">Variables</div><div class="vars">`;
      for (const s of scalars) {
        const before = pvars.get(s.name);
        const changed = pframe && (!before || fmtShallow(before) !== fmtShallow(s.v));
        const cls = s.v.k === "p" && s.v.t && s.v.t.toLowerCase() === "boolean" ? (s.v.v ? "bool-t" : "bool-f") : "";
        const tip = s.scoped ? ` title="Declared inside the loop body: its last value in this pass"` : "";
        html += `<div class="var ${changed ? "chg" : ""} ${s.scoped ? "scoped" : ""}"${tip}><span class="vn">${esc(s.name)}</span><span class="vv ${cls}">${esc(fmt(s.v, heap))}</span></div>`;
      }
      html += `</div>`;
    }

    // pointer candidates
    const intVars = scalars.filter((s) => s.v.k === "p" && INTISH.has(s.v.t) && typeof s.v.v === "number")
      .map((s) => ({ name: s.name, value: s.v.v }));
    const pointersFor = (len) => intVars.filter((p) => {
      const nm = p.name;
      if (p.value < -1 || p.value > len) return false;
      if (SIZE_NAMES.has(nm)) return p.value < len;
      return POINTER_NAMES.has(nm) || nm.length <= 2 || POINTER_SUFFIX.test(nm);
    });

    // structures
    const structs = [];
    const groups = new Map(); // heap id -> {names, kind}
    const linked = [], trees = [];
    for (const r of refs) {
      const o = heap[r.v.id];
      const kind = classify(o, heap);
      if (kind === "linked") { linked.push(r); continue; }
      if (kind === "tree") { trees.push(r); continue; }
      if (!groups.has(r.v.id)) groups.set(r.v.id, { names: [], kind, o, id: r.v.id });
      groups.get(r.v.id).names.push(r.name);
    }
    for (const g of groups.values()) {
      const label = g.names.join(", ");
      const pobj = prevHeap[g.id];
      if (g.kind === "seq") structs.push(renderSeq(label, g.o, heap, pobj, pointersFor(g.o.items.length)));
      else if (g.kind === "matrix") { g.o.id_ = g.id; structs.push(renderMatrix(label, g.o, heap, prevHeap, pointersFor(1e9))); }
      else if (g.kind === "map") structs.push(renderMap(label, g.o, heap, pobj, prevHeap));
      else if (g.kind === "set") structs.push(renderSet(label, g.o, heap, pobj, prevHeap));
      else if (g.kind === "object") structs.push(renderObject(label, g.o, heap, pobj));
    }
    // strings get a character strip when some index variable points into them
    for (const s of scalars) {
      if (s.v.k !== "s" || !s.v.v || s.v.v.length > 80) continue;
      const ptrs = pointersFor(s.v.v.length);
      if (!ptrs.length) continue;
      const fake = { kind: "array", type: "String", len: s.v.v.length, items: [...s.v.v].map((ch) => ({ k: "p", t: "char", v: ch })) };
      structs.push(renderSeq(s.name, fake, heap, null, ptrs));
    }
    const ctx = { linked: [], tree: [] };
    step.frames.forEach((f, fi) => {
      if (fi === sel) return;
      for (const x of collectVars(step, f)) {
        if (!x.v || x.v.k !== "r") continue;
        const kind = classify(heap[x.v.id], heap);
        if (kind === "linked") ctx.linked.push(x.v.id);
        else if (kind === "tree") ctx.tree.push(x.v.id);
      }
    });
    if (linked.length) structs.push(renderLinked(linked, heap, prevHeap, ctx.linked));
    if (trees.length) structs.push(renderTree(trees, heap, prevHeap, ctx.tree));

    if (structs.length) html += `<div class="section-label">Data structures</div><div class="structs">${structs.join("")}</div>`;
    if (!scalars.length && !structs.length) html += `<div class="empty small">No variables in scope yet.</div>`;
    return html;
  }

  window.Viz = { render, snapshot, fmt };
})();
