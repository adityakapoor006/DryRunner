// DryRunner iterations: finds the loops in the source and splits a trace into one snapshot per loop pass.
(() => {
  /** Loops in the source: [{line, end, label}], lines 1-based. `end` is the last line of the loop body. */
  function findLoops(code) {
    const src = blank(code);
    const lineAt = lineIndex(src);
    const loops = [];
    const re = /\b(for|while)\s*\(/g;
    let m;
    while ((m = re.exec(src))) {
      const open = m.index + m[0].length - 1;
      const close = match(src, open, "(", ")");
      if (close < 0) continue;
      let k = close + 1;
      while (k < src.length && /\s/.test(src[k])) k++;
      if (src[k] === ";") continue; // the `while (...);` that closes a do-while
      let endPos;
      if (src[k] === "{") endPos = match(src, k, "{", "}");
      else endPos = statementEnd(src, k);
      if (endPos < 0) continue;
      const line = lineAt(m.index);
      const text = code.split("\n")[line - 1].trim().replace(/\s*\{\s*$/, "");
      loops.push({ line, end: lineAt(endPos), label: text.length > 48 ? text.slice(0, 47) + "…" : text });
    }
    return loops;
  }

  /**
   * One entry per pass through `loop`: {start, end} step indexes. `start` is the step about to run the loop header,
   * `end` the step just after the pass (back at the header, or the first step past the loop, or the method's last step).
   */
  function iterations(trace, loop) {
    const steps = trace.steps, out = [];
    const inLoop = (ln) => ln >= loop.line && ln <= loop.end;
    for (let i = 0; i < steps.length; i++) {
      const s = steps[i];
      if (s.line !== loop.line || s.kind === "return" || !s.frames.length) continue;
      const depth = s.framesTotal, method = s.frames[0].method;
      let end = i, body = false;
      for (let j = i + 1; j < steps.length; j++) {
        const t = steps[j];
        if (t.framesTotal < depth) break; // the method returned
        if (t.framesTotal > depth) { body = true; continue; } // inside a call made from the body
        if (t.frames[0].method !== method) break;
        end = j;
        if (t.kind === "return") break;
        if (t.line === loop.line || !inLoop(t.line)) break;
        body = true;
      }
      if (body && end > i) out.push({ start: i, end });
    }
    return out;
  }

  // -------------------------------------------------------------- source helpers

  /** Comments, strings and chars replaced by spaces (newlines kept) so brackets inside them don't count. */
  function blank(code) {
    let out = "", i = 0;
    while (i < code.length) {
      const c = code[i], d = code[i + 1];
      if (c === "/" && d === "/") { while (i < code.length && code[i] !== "\n") { out += " "; i++; } }
      else if (c === "/" && d === "*") {
        out += "  "; i += 2;
        while (i < code.length && !(code[i] === "*" && code[i + 1] === "/")) { out += code[i] === "\n" ? "\n" : " "; i++; }
        out += "  "; i += 2;
      } else if (c === '"' || c === "'") {
        out += " "; i++;
        while (i < code.length && code[i] !== c && code[i] !== "\n") {
          if (code[i] === "\\") { out += " "; i++; }
          out += " "; i++;
        }
        out += " "; i++;
      } else { out += c; i++; }
    }
    return out;
  }

  function match(src, open, a, b) {
    let depth = 0;
    for (let i = open; i < src.length; i++) {
      if (src[i] === a) depth++;
      else if (src[i] === b && --depth === 0) return i;
    }
    return -1;
  }

  /** End of a single statement starting at k (a loop body written without braces). */
  function statementEnd(src, k) {
    const nested = /^(for|while)\s*\(/.exec(src.slice(k));
    if (nested) {
      const close = match(src, k + nested[0].length - 1, "(", ")");
      if (close < 0) return -1;
      let j = close + 1;
      while (j < src.length && /\s/.test(src[j])) j++;
      return src[j] === "{" ? match(src, j, "{", "}") : statementEnd(src, j);
    }
    let depth = 0;
    for (let i = k; i < src.length; i++) {
      const c = src[i];
      if (c === "(" || c === "{" || c === "[") depth++;
      else if (c === ")" || c === "}" || c === "]") { if (depth === 0) return i - 1; depth--; if (depth === 0 && c === "}") return i; }
      else if (c === ";" && depth === 0) return i;
    }
    return -1;
  }

  function lineIndex(src) {
    const starts = [0];
    for (let i = 0; i < src.length; i++) if (src[i] === "\n") starts.push(i + 1);
    return (pos) => {
      let lo = 0, hi = starts.length - 1;
      while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid] <= pos) lo = mid; else hi = mid - 1; }
      return lo + 1;
    };
  }

  window.Iter = { findLoops, iterations };
})();
