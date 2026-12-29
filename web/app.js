// DryRunner app: wires the editor, the /api/run call and trace playback together.
(() => {
  const $ = (id) => document.getElementById(id);
  const STORE = "dryrunner.v1";
  const state = { trace: null, idx: 0, sel: 0, timer: null, ranCode: null,
    view: "step", loops: [], loop: 0, iters: [], iterShown: 100 };

  const editor = new CodeEditor($("editor"), {
    onChange: () => { save(); markStale(); },
    onRun: () => run(),
  });
  const input = $("input");

  // ------------------------------------------------------------ samples & persistence
  const sampleSel = $("sample");
  sampleSel.innerHTML = `<option value="">— pick a sample —</option>` +
    SAMPLES.map((s, i) => `<option value="${i}">${s.name}</option>`).join("");
  sampleSel.addEventListener("change", () => {
    const s = SAMPLES[+sampleSel.value];
    sampleSel.blur(); // so ← / → step through the trace instead of changing the sample
    if (!s) return;
    editor.setValue(s.code);
    input.value = s.input;
    save();
    resetTrace();
    run();
  });

  function save() {
    localStorage.setItem(STORE, JSON.stringify({ code: editor.getValue(), input: input.value }));
  }
  input.addEventListener("input", () => { save(); markStale(); });
  input.addEventListener("keydown", (e) => { if ((e.metaKey || e.ctrlKey) && e.key === "Enter") { e.preventDefault(); run(); } });

  try {
    const saved = JSON.parse(localStorage.getItem(STORE) || "null");
    if (saved && saved.code) { editor.setValue(saved.code); input.value = saved.input || ""; }
    else { editor.setValue(SAMPLES[0].code); input.value = SAMPLES[0].input; sampleSel.value = "0"; }
  } catch { editor.setValue(SAMPLES[0].code); input.value = SAMPLES[0].input; }

  function markStale() {
    const stale = state.trace && (editor.getValue() + "\u0000" + input.value) !== state.ranCode;
    $("stale").classList.toggle("hidden", !stale);
  }

  // ------------------------------------------------------------ run
  function setStatus(text, kind = "") {
    const el = $("status");
    el.textContent = text;
    el.className = "status " + kind;
  }

  function resetTrace() {
    stop();
    state.trace = null;
    state.idx = 0;
    state.sel = 0;
    editor.setCurrentLine(null);
    editor.setSelectedLine(null);
    editor.setErrors([]);
    $("viz").innerHTML = `<div class="empty">Press <b>Execute</b> to dry-run your code step by step.</div>`;
    $("stack").innerHTML = "";
    $("console").textContent = "";
    $("stepTitle").textContent = "Visualization";
    state.loops = []; state.iters = [];
    $("loopSel").classList.add("hidden");
    updateTransport();
    markStale();
  }

  async function run() {
    stop();
    const code = editor.getValue(), inp = input.value;
    const btn = $("run");
    btn.disabled = true;
    btn.classList.add("busy");
    setStatus("Compiling & tracing…", "busy");
    let res;
    try {
      const r = await fetch("/api/run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code, input: inp }),
      });
      res = await r.json();
    } catch (e) {
      res = { ok: false, phase: "internal", message: "Couldn't reach the DryRunner server. Is ./run.sh still running?" };
    }
    btn.disabled = false;
    btn.classList.remove("busy");
    resetTrace();
    state.ranCode = code + "\u0000" + inp;

    if (!res.ok) {
      const lines = (res.errors || []).map((e) => e.line);
      editor.setErrors(lines);
      if (lines.length) editor.scrollToLine(lines[0]);
      const title = { compile: "Compile error", input: "Input problem", internal: "Something went wrong" }[res.phase] || "Error";
      setStatus(title, "err");
      const list = (res.errors || []).map((e) => `<li><span class="ln">Line ${e.line}</span>${escapeHtml(e.message)}</li>`).join("");
      $("viz").innerHTML = `<div class="error-card"><h3>${title}</h3>${list ? `<ul>${list}</ul>` : `<p>${escapeHtml(res.message)}</p>`}</div>`;
      $("console").innerHTML = `<span class="c-err">${escapeHtml(res.message)}</span>`;
      return;
    }

    state.trace = res;
    if (!res.steps.length) {
      setStatus("No steps recorded", "err");
      $("viz").innerHTML = `<div class="error-card"><h3>Nothing to show</h3><p>${escapeHtml(res.error ? res.error.message : "The method finished without running any traceable line.")}</p></div>`;
      renderConsole();
      return;
    }
    setupLoops(code);
    const extra = res.truncated ? ` · first ${res.maxSteps}` : "";
    setStatus(`${res.steps.length} steps · ${res.ms} ms${extra}`, res.error ? "err" : "ok");
    show(0);
  }

  // ------------------------------------------------------------ playback
  function show(i, keepSel = false) {
    const t = state.trace;
    if (!t || !t.steps.length) return;
    state.idx = Math.max(0, Math.min(t.steps.length - 1, i));
    if (!keepSel) state.sel = 0;
    renderAll();
  }

  function renderAll() {
    const t = state.trace, step = t.steps[state.idx];
    const last = state.idx === t.steps.length - 1;
    const frame = step.frames[state.sel] || step.frames[0];
    const isErr = last && t.error && t.error.line > 0;
    editor.setErrors(isErr ? [t.error.line] : []);
    editor.setCurrentLine(isErr ? t.error.line : step.line, isErr ? "error" : step.kind);
    editor.setSelectedLine(state.sel > 0 && frame ? frame.line : null);
    if (state.view === "iter") renderIterations();
    else Viz.render($("viz"), t, state.idx, state.sel);
    renderStack();
    renderConsole();
    $("stepTitle").innerHTML = step.kind === "return"
      ? `<b>${escapeHtml(step.method)}</b> returning (line ${step.line})`
      : `About to run <b>line ${step.line}</b> in <b>${escapeHtml(step.method)}</b>` +
        (state.sel > 0 ? ` <span class="muted">· viewing caller <b>${escapeHtml(frame.method)}</b></span>` : "");
    updateTransport();
  }

  // ------------------------------------------------------------ iterations view
  function setupLoops(code) {
    const t = state.trace;
    const prevLine = state.loops[state.loop] && state.loops[state.loop].line;
    state.loops = Iter.findLoops(code)
      .map((l) => ({ ...l, iters: Iter.iterations(t, l) }))
      .filter((l) => l.iters.length);
    const keep = state.loops.findIndex((l) => l.line === prevLine);
    state.loop = keep >= 0 ? keep : 0;
    state.iterShown = 100;
    const sel = $("loopSel");
    sel.innerHTML = state.loops.map((l, i) =>
      `<option value="${i}">Line ${l.line}: ${escapeHtml(l.label)} (${l.iters.length}×)</option>`).join("");
    sel.value = String(state.loop);
    sel.classList.toggle("hidden", state.view !== "iter" || state.loops.length < 2);
  }

  function setView(v) {
    state.view = v;
    $("viewStep").classList.toggle("on", v === "step");
    $("viewIter").classList.toggle("on", v === "iter");
    $("loopSel").classList.toggle("hidden", v !== "iter" || state.loops.length < 2);
    if (state.trace && state.trace.steps.length) renderAll();
  }

  function renderIterations() {
    const t = state.trace, viz = $("viz");
    const loop = state.loops[state.loop];
    if (!loop) {
      viz.innerHTML = `<div class="empty">No loop ran in this trace, so there are no iterations to show.</div>`;
      return;
    }
    const cur = loop.iters.findIndex((it) => state.idx >= it.start && state.idx < it.end);
    const n = Math.min(loop.iters.length, state.iterShown);
    let html = `<div class="iter-head">${loop.iters.length} iteration${loop.iters.length === 1 ? "" : "s"} of ` +
      `<code>${escapeHtml(loop.label)}</code> · values at the end of each pass, changes highlighted · click a card to open that step</div>`;
    for (let k = 0; k < n; k++) {
      const it = loop.iters[k];
      html += `<div class="iter-card ${k === cur ? "cur" : ""}" data-k="${k}">
        <div class="iter-title"><b>Iteration ${k + 1}</b><span class="muted">steps ${it.start + 1}–${it.end + 1}</span></div>
        ${Viz.snapshot(t, it.end, 0, { base: it.start, bare: true, extraVars: bodyLocals(t, it) })}</div>`;
    }
    if (loop.iters.length > n) html += `<button id="iterMore" class="btn iter-more">Show ${Math.min(100, loop.iters.length - n)} more</button>`;
    const keepScroll = viz.dataset.loop === String(state.loop) ? viz.scrollTop : 0;
    viz.innerHTML = html;
    viz.dataset.loop = String(state.loop);
    viz.scrollTop = keepScroll;
    const c = viz.querySelector(".iter-card.cur");
    if (c && state.timer) c.scrollIntoView({ block: "nearest" });
  }

  /** Locals declared inside the loop body are gone once the pass ends; keep their last value from inside the pass. */
  function bodyLocals(t, it) {
    const endStep = t.steps[it.end], depth = t.steps[it.start].framesTotal;
    let j = it.end - 1;
    while (j > it.start && t.steps[j].framesTotal !== depth) j--;
    if (j <= it.start || !endStep.frames.length) return [];
    const have = new Set(endStep.frames[0].vars.map((v) => v.n));
    return t.steps[j].frames[0].vars
      .filter((v) => !have.has(v.n) && v.v && (v.v.k !== "r" || endStep.heap[v.v.id]))
      .map((v) => ({ name: v.n, v: v.v }));
  }

  $("viz").addEventListener("click", (e) => {
    if (state.view !== "iter" || !state.trace) return;
    if (e.target.id === "iterMore") { state.iterShown += 100; renderIterations(); return; }
    const card = e.target.closest(".iter-card");
    if (!card) return;
    const it = state.loops[state.loop].iters[+card.dataset.k];
    stop();
    setView("step");
    show(it.end);
  });
  $("viewStep").addEventListener("click", (e) => { e.currentTarget.blur(); setView("step"); });
  $("viewIter").addEventListener("click", (e) => { e.currentTarget.blur(); setView("iter"); });
  $("loopSel").addEventListener("change", (e) => {
    state.loop = +e.target.value; state.iterShown = 100; e.target.blur();
    $("viz").dataset.loop = ""; renderAll();
  });

  function renderStack() {
    const t = state.trace, step = t.steps[state.idx];
    let html = "";
    step.frames.forEach((f, i) => {
      const vals = new Map(f.vars.map((v) => [v.n, v.v]));
      const args = f.args.map((a) => `${a}=${short(Viz.fmt(vals.get(a), step.heap))}`).join(", ");
      html += `<div class="frame ${i === state.sel ? "sel" : ""} ${i === 0 ? "top" : ""}" data-i="${i}">
        <span class="fn">${escapeHtml(f.method)}</span><span class="args">(${escapeHtml(args)})</span>
        <span class="ln">line ${f.line}</span></div>`;
    });
    if (step.framesTotal > step.frames.length) html += `<div class="frame more">… ${step.framesTotal - step.frames.length} more frames</div>`;
    $("stack").innerHTML = html;
  }

  $("stack").addEventListener("click", (e) => {
    const el = e.target.closest(".frame[data-i]");
    if (!el || !state.trace) return;
    state.sel = +el.dataset.i;
    renderAll();
  });

  function renderConsole() {
    const t = state.trace;
    if (!t) return;
    const step = t.steps[state.idx];
    const last = !step || state.idx === t.steps.length - 1;
    let html = escapeHtml(step ? t.stdout.slice(0, step.out) : t.stdout);
    if (last) {
      if (step && step.out < t.stdout.length) html = escapeHtml(t.stdout);
      if (t.error) html += `<span class="c-err">${t.error.line > 0 ? `Line ${t.error.line}: ` : ""}${escapeHtml(t.error.message)}</span>\n`;
      else if (t.result !== undefined && t.result !== null) html += `<span class="c-ok">${escapeHtml(t.resultLabel || "Result")}: ${escapeHtml(t.result)}</span>\n`;
    }
    const el = $("console");
    el.innerHTML = html || `<span class="muted">(no output yet)</span>`;
    el.scrollTop = el.scrollHeight;
  }

  function updateTransport() {
    const t = state.trace;
    const n = t ? t.steps.length : 0;
    const scrub = $("scrub");
    scrub.disabled = n === 0;
    scrub.max = Math.max(0, n - 1);
    scrub.value = state.idx;
    $("stepCount").textContent = n ? `${state.idx + 1} / ${n}` : "0 / 0";
    $("play").textContent = state.timer ? "⏸" : "▶";
    for (const id of ["first", "prev", "play", "next", "last"]) $(id).disabled = n === 0;
  }

  function play() {
    const t = state.trace;
    if (!t || !t.steps.length) return;
    if (state.idx >= t.steps.length - 1) show(0);
    const speed = +$("speed").value;
    state.timer = setInterval(() => {
      if (state.idx >= state.trace.steps.length - 1) { stop(); return; }
      show(state.idx + 1);
    }, 650 / speed);
    updateTransport();
  }

  function stop() {
    if (state.timer) clearInterval(state.timer);
    state.timer = null;
    updateTransport();
  }

  $("run").addEventListener("click", (e) => { e.currentTarget.blur(); run(); });
  $("first").addEventListener("click", () => { stop(); show(0); });
  $("prev").addEventListener("click", () => { stop(); show(state.idx - 1); });
  $("next").addEventListener("click", () => { stop(); show(state.idx + 1); });
  $("last").addEventListener("click", () => { stop(); show(Infinity); });
  $("play").addEventListener("click", () => (state.timer ? stop() : play()));
  $("scrub").addEventListener("input", (e) => { const to = +e.target.value; stop(); show(to); });
  $("speed").addEventListener("change", () => { if (state.timer) { stop(); play(); } });

  document.addEventListener("keydown", (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") { e.preventDefault(); run(); return; }
    const tag = document.activeElement && document.activeElement.tagName;
    if (tag === "TEXTAREA" || tag === "INPUT" || tag === "SELECT") return;
    if (e.key === "ArrowRight") { e.preventDefault(); stop(); show(state.idx + 1); }
    else if (e.key === "ArrowLeft") { e.preventDefault(); stop(); show(state.idx - 1); }
    else if (e.key === "Home") { e.preventDefault(); stop(); show(0); }
    else if (e.key === "End") { e.preventDefault(); stop(); show(Infinity); }
    else if (e.key === " ") { e.preventDefault(); state.timer ? stop() : play(); }
  });

  function short(s) { return s.length > 28 ? s.slice(0, 27) + "…" : s; }
  function escapeHtml(s) { return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); }

  updateTransport();
})();
