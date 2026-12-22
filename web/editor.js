// A small dependency-free code editor: a transparent <textarea> over a syntax-highlighted <pre>,
// with a line-number gutter, current-line / selected-frame / error markers.
(() => {
  const LINE_H = 20, PAD_T = 10;
  const KW = new Set(("abstract assert boolean break byte case catch char class const continue default do double else enum " +
    "extends final finally float for goto if implements import instanceof int interface long native new package private " +
    "protected public return short static strictfp super switch synchronized this throw throws transient try void volatile " +
    "while var record true false null").split(" "));

  const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

  function highlight(src) {
    const re = /(\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$))|("(?:[^"\\\n]|\\.)*"?|'(?:[^'\\\n]|\\.)*'?)|(\b\d[\d_]*(?:\.\d+)?[lLfFdD]?\b)|(@\w+)|([A-Za-z_$][\w$]*)/g;
    let out = "", last = 0, m;
    while ((m = re.exec(src))) {
      out += esc(src.slice(last, m.index));
      const t = m[0];
      if (m[1]) out += `<span class="tk-c">${esc(t)}</span>`;
      else if (m[2]) out += `<span class="tk-s">${esc(t)}</span>`;
      else if (m[3]) out += `<span class="tk-n">${t}</span>`;
      else if (m[4]) out += `<span class="tk-a">${t}</span>`;
      else if (KW.has(t)) out += `<span class="tk-k">${t}</span>`;
      else if (/^[A-Z]/.test(t)) out += `<span class="tk-t">${t}</span>`;
      else if (src[re.lastIndex] === "(") out += `<span class="tk-f">${t}</span>`;
      else out += t;
      last = re.lastIndex;
    }
    return out + esc(src.slice(last)) + "\n";
  }

  class CodeEditor {
    constructor(root, { onChange, onRun } = {}) {
      this.onChange = onChange || (() => {});
      this.onRun = onRun || (() => {});
      root.classList.add("code-editor");
      root.innerHTML = `
        <div class="gutter"><div class="gutter-inner"></div></div>
        <div class="code-area">
          <div class="hl-layer">
            <div class="line-mark sel hidden"></div>
            <div class="line-mark cur hidden"></div>
            <div class="err-marks"></div>
            <pre class="code-pre"><code></code></pre>
          </div>
          <textarea class="code-input" spellcheck="false" wrap="off" autocapitalize="off" autocomplete="off" autocorrect="off"></textarea>
        </div>`;
      this.ta = root.querySelector("textarea");
      this.code = root.querySelector("code");
      this.layer = root.querySelector(".hl-layer");
      this.gutter = root.querySelector(".gutter-inner");
      this.cur = root.querySelector(".line-mark.cur");
      this.sel = root.querySelector(".line-mark.sel");
      this.errs = root.querySelector(".err-marks");
      this.state = { cur: null, curKind: "line", sel: null, errors: [] };

      this.ta.addEventListener("input", () => { this.refresh(); this.onChange(); });
      this.ta.addEventListener("scroll", () => this.syncScroll());
      this.ta.addEventListener("keydown", (e) => this.onKey(e));
      this.refresh();
    }

    getValue() { return this.ta.value; }

    setValue(v) { this.ta.value = v; this.ta.scrollTop = 0; this.refresh(); }

    refresh() {
      const v = this.ta.value;
      this.code.innerHTML = highlight(v);
      const n = v.split("\n").length;
      let g = "";
      for (let i = 1; i <= n; i++) {
        const cls = [];
        if (i === this.state.cur) cls.push("cur");
        if (this.state.errors.includes(i)) cls.push("err");
        g += `<div class="${cls.join(" ")}">${i}</div>`;
      }
      this.gutter.innerHTML = g;
      this.layer.style.width = Math.max(this.ta.scrollWidth, this.ta.clientWidth) + "px";
      this.layer.style.height = Math.max(this.ta.scrollHeight, this.ta.clientHeight) + "px";
      this.placeMarks();
      this.syncScroll();
    }

    placeMarks() {
      const place = (el, line) => {
        if (!line) { el.classList.add("hidden"); return; }
        el.classList.remove("hidden");
        el.style.top = PAD_T + (line - 1) * LINE_H + "px";
      };
      place(this.cur, this.state.cur);
      this.cur.classList.toggle("ret", this.state.curKind === "return");
      this.cur.classList.toggle("error", this.state.curKind === "error");
      place(this.sel, this.state.sel !== this.state.cur ? this.state.sel : null);
      this.errs.innerHTML = this.state.errors
        .map((l) => `<div class="line-mark errline" style="top:${PAD_T + (l - 1) * LINE_H}px"></div>`).join("");
    }

    syncScroll() {
      const { scrollTop, scrollLeft } = this.ta;
      this.layer.style.transform = `translate(${-scrollLeft}px, ${-scrollTop}px)`;
      this.gutter.style.transform = `translateY(${-scrollTop}px)`;
    }

    setCurrentLine(line, kind = "line") {
      this.state.cur = line || null;
      this.state.curKind = kind;
      this.refreshMarks();
      if (line) this.scrollToLine(line);
    }

    setSelectedLine(line) { this.state.sel = line || null; this.refreshMarks(); }

    setErrors(lines) { this.state.errors = lines || []; this.refreshMarks(); }

    refreshMarks() {
      this.placeMarks();
      const kids = this.gutter.children;
      for (let i = 0; i < kids.length; i++) {
        kids[i].classList.toggle("cur", i + 1 === this.state.cur);
        kids[i].classList.toggle("err", this.state.errors.includes(i + 1));
      }
    }

    scrollToLine(line) {
      const top = PAD_T + (line - 1) * LINE_H, h = this.ta.clientHeight;
      if (top < this.ta.scrollTop + LINE_H) this.ta.scrollTop = Math.max(0, top - LINE_H * 2);
      else if (top > this.ta.scrollTop + h - LINE_H * 3) this.ta.scrollTop = top - h + LINE_H * 4;
    }

    insert(text) {
      // execCommand keeps the native undo stack; fall back to setRangeText.
      if (!document.execCommand("insertText", false, text)) {
        this.ta.setRangeText(text, this.ta.selectionStart, this.ta.selectionEnd, "end");
        this.refresh();
        this.onChange();
      }
    }

    onKey(e) {
      const ta = this.ta;
      if ((e.metaKey || e.ctrlKey) && e.key === "Enter") { e.preventDefault(); this.onRun(); return; }
      if (e.key === "Tab") {
        e.preventDefault();
        if (e.shiftKey) {
          const start = ta.value.lastIndexOf("\n", ta.selectionStart - 1) + 1;
          const m = /^ {1,4}/.exec(ta.value.slice(start));
          if (m) {
            const caret = ta.selectionStart;
            ta.setSelectionRange(start, start + m[0].length);
            this.insert("");
            ta.setSelectionRange(Math.max(start, caret - m[0].length), Math.max(start, caret - m[0].length));
          }
        } else {
          this.insert("    ");
        }
        return;
      }
      if (e.key === "Enter" && !e.metaKey && !e.ctrlKey) {
        e.preventDefault();
        const before = ta.value.slice(0, ta.selectionStart);
        const lineStart = before.lastIndexOf("\n") + 1;
        const indent = /^[ \t]*/.exec(before.slice(lineStart))[0];
        const extra = /\{\s*$/.test(before) ? "    " : "";
        this.insert("\n" + indent + extra);
        return;
      }
      if (e.key === "}") {
        const before = ta.value.slice(0, ta.selectionStart);
        const lineStart = before.lastIndexOf("\n") + 1;
        const linePrefix = before.slice(lineStart);
        if (/^ {4,}$/.test(linePrefix)) {
          e.preventDefault();
          ta.setSelectionRange(ta.selectionStart - 4, ta.selectionStart);
          this.insert("}");
        }
      }
    }
  }

  window.CodeEditor = CodeEditor;
})();
