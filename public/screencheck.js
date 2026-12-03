// Screen integrity check.
// The exam page briefly fills the whole (fullscreen) screen with one solid colour and grabs a
// frame of the shared screen. Anything in that frame that is not the colour was drawn on top of
// the browser by another program: an AI answer overlay, a floating window, a chat bubble.
// Works in the browser (window.ScreenCheck) and in Node (require) for tests.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ScreenCheck = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const COLOR = [0, 160, 140]; // teal: unlike any normal window or overlay
  const CSS = `rgb(${COLOR.join(',')})`;

  // data: RGBA bytes (ImageData.data), w x h pixels.
  // Returns { match, foreign, box, where }:
  //   match   — share of the frame that shows the colour (low = the shared screen is not this page)
  //   foreign — share of the screen covered by something else (ignoring the bottom strip where
  //             Chrome's own "sharing your screen" bar sits, and tiny specks like the mouse pointer)
  function analyze(data, w, h, opts = {}) {
    const tol = opts.tol || 70;
    const cell = opts.cell || Math.max(4, Math.round(w / 40));
    const bottomIgnore = opts.bottomIgnore == null ? 0.09 : opts.bottomIgnore;
    const near = (i) => Math.abs(data[i] - COLOR[0]) + Math.abs(data[i + 1] - COLOR[1]) + Math.abs(data[i + 2] - COLOR[2]) <= tol;
    let matched = 0;
    for (let i = 0; i < w * h * 4; i += 4) if (near(i)) matched++;
    const usableH = Math.floor(h * (1 - bottomIgnore));
    const cols = Math.floor(w / cell), rows = Math.floor(usableH / cell);
    const bad = [];
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
      let off = 0;
      for (let y = r * cell; y < (r + 1) * cell; y++) for (let x = c * cell; x < (c + 1) * cell; x++) if (!near((y * w + x) * 4)) off++;
      if (off / (cell * cell) > 0.25) bad.push([r, c]);
    }
    // Keep only cells that touch another bad cell: a mouse pointer or a speck of noise is one cell.
    const set = new Set(bad.map(([r, c]) => r * cols + c));
    const kept = bad.filter(([r, c]) => set.has((r - 1) * cols + c) || set.has((r + 1) * cols + c) || (c > 0 && set.has(r * cols + c - 1)) || (c < cols - 1 && set.has(r * cols + c + 1)));
    const total = cols * rows || 1;
    let box = null;
    if (kept.length) {
      const rs = kept.map((k) => k[0]), cs = kept.map((k) => k[1]);
      box = { x: Math.min(...cs) / cols, y: Math.min(...rs) / rows, w: (Math.max(...cs) + 1 - Math.min(...cs)) / cols, h: (Math.max(...rs) + 1 - Math.min(...rs)) / rows };
    }
    return { match: matched / (w * h), foreign: kept.length / total, box, where: box ? describe(box) : '' };
  }

  function describe(b) {
    const cx = b.x + b.w / 2, cy = b.y + b.h / 2;
    const hz = cx < 0.36 ? 'left' : cx > 0.64 ? 'right' : 'centre';
    const vt = b.h > 0.6 ? '' : cy < 0.36 ? 'top ' : cy > 0.64 ? 'bottom ' : '';
    return `${vt}${hz}, about ${Math.round(b.w * 100)}% wide × ${Math.round(b.h * 100)}% tall`;
  }

  // Thresholds used by the exam page.
  const COVER_READY = 0.5;  // the solid colour has reached the capture
  const FOREIGN_FLAG = 0.02; // 2% of the screen covered by something else

  return { COLOR, CSS, analyze, COVER_READY, FOREIGN_FLAG };
});
