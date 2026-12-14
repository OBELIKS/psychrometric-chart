/*
 * SVG rendering of the psychrometric chart (t–x, ASHRAE style) and the
 * Mollier h–x diagram. All line families are generated in (t, W) or (W, h)
 * space and mapped to the screen by a chart-specific mapping.
 */
(function (root) {
  'use strict';
  const P = root.Psychro;

  const VW = 1100, VH = 760;
  const M = { l: 72, r: 82, t: 40, b: 58 };
  const PW = VW - M.l - M.r, PH = VH - M.t - M.b;
  const BOX = { x0: M.l, y0: M.t, x1: M.l + PW, y1: M.t + PH };

  // point colours: every one ≥ 4,5:1 on white, because point labels are drawn in them
  // order: blue, orange, purple, teal, magenta, grey, brown, green, olive, red – red and green far apart
  const POINT_COLORS = ['#0b62a4', '#b35300', '#7d55b0', '#007c87', '#b8418f', '#6b6b6b', '#8c564b', '#23802a', '#737300', '#d62728'];
  /** Line style of each process sequence, so that sequences differ by more than colour. */
  const SEQ_DASH = ['', '2 3', '10 3 2 3', '14 4', '2 3 2 8', '6 2', '1 2', '18 3 4 3'];

  const STYLE = `
    .bg{fill:#fff}
    .plot{fill:#fbfdff}
    .frame{fill:none;stroke:#333;stroke-width:1.2}
    .grid-major{stroke:#b9c3cf;stroke-width:.8;fill:none}
    .grid-minor{stroke:#e2e7ee;stroke-width:.6;fill:none}
    .sat{stroke:#0b3d91;stroke-width:2.4;fill:none}
    .rh{stroke:#3a78c9;stroke-width:1;fill:none}
    .enth{stroke:#b5651d;stroke-width:.9;fill:none}
    .wb{stroke:#2e8b57;stroke-width:.8;fill:none;stroke-dasharray:5 3}
    .vol{stroke:#8a3fb0;stroke-width:.8;fill:none;stroke-dasharray:1.5 2.5}
    .fog{stroke:#7a8a99;stroke-width:.7;fill:none}
    .fogfill{fill:#eef2f6}
    text{font-family:system-ui,-apple-system,"Segoe UI",Roboto,Arial,sans-serif;fill:#222}
    .tick{font-size:13px}
    .axis-title{font-size:14px;font-weight:600}
    .title{font-size:14px;fill:#444}
    .lbl{font-size:12px;paint-order:stroke;stroke:#fbfdff;stroke-width:3px;stroke-linejoin:round}
    .lbl-rh{fill:#2a5fa5}.lbl-enth{fill:#8f4c12}.lbl-wb{fill:#1f6b40}.lbl-vol{fill:#6d2c8f}.lbl-sat{fill:#0b3d91}
    .legend-bg{fill:#fff;fill-opacity:.9;stroke:#c9d1db}
    .legend{font-size:13px}
    .proc{stroke-width:2;fill:none}
    .zone{fill-opacity:.14;stroke-width:1.6;stroke-opacity:.9}
    .stone{fill:#b3aa98;fill-opacity:.9;stroke:#5d5448;stroke-width:2;stroke-linejoin:round}
    .adp-line{stroke-width:1.2;stroke-dasharray:5 4;fill:none}
    .mix-line{stroke-width:1.6;stroke-dasharray:4 3;fill:none}
    .adp-pt{fill:#fff;stroke-width:1.5}
    .adp-lbl{font-size:12px;font-weight:600}
    .scale-tick{stroke:#333;stroke-width:1;fill:none}
    .lbl-scale{fill:#333;font-size:12px}
    .pole{fill:#fff;stroke:#333;stroke-width:1.2}
    .dir{stroke-width:1.5;stroke-dasharray:6 4;fill:none;opacity:.9}
    .dir-lbl{font-size:12px;font-weight:600}
    .pt{stroke:#fff;stroke-width:2;cursor:grab}
    .pt-hit{fill:transparent;stroke:none;cursor:grab;pointer-events:all}
    .seg-hit{fill:none;stroke:transparent;stroke-width:14;stroke-linecap:round;stroke-linejoin:round;cursor:grab;pointer-events:stroke}
    .out-note{fill:#b3261e;font-weight:600}
    .foot{font-size:11px;fill:#666}
    .pt-lbl{font-size:14px;font-weight:700;paint-order:stroke;stroke:#fff;stroke-width:3.5px;stroke-linejoin:round;pointer-events:none}
  `;

  /* ---------- helpers ---------- */

  const r1 = v => Math.round(v * 10) / 10;
  const pathOf = pts => pts.length < 2 ? '' :
    'M' + pts.map(p => r1(p[0]) + ' ' + r1(p[1])).join('L');
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  function niceStep(range, target, cands = [1, 2, 2.5, 5]) {
    const raw = range / target;
    const mag = Math.pow(10, Math.floor(Math.log10(raw)));
    const n = raw / mag;
    let best = cands[0], bestD = Infinity;
    for (const c of cands.concat([10])) {
      const d = Math.abs(Math.log(c / n));
      if (d < bestD) { bestD = d; best = c; }
    }
    return best * mag;
  }
  function ticks(a, b, step) {
    const out = [];
    const start = Math.ceil(a / step - 1e-9);
    for (let i = start; i * step <= b + step * 1e-9; i++) out.push(+(i * step).toPrecision(12));
    return out;
  }
  const minorOf = step => {
    const lead = +(step / Math.pow(10, Math.floor(Math.log10(step)))).toPrecision(3);
    return step / (lead === 2 ? 4 : 5);
  };

  const inBox = (p, pad = 0) => p[0] >= BOX.x0 - pad && p[0] <= BOX.x1 + pad && p[1] >= BOX.y0 - pad && p[1] <= BOX.y1 + pad;

  /** Longest run of consecutive points inside the plot box. */
  function visibleRun(pts) {
    let best = [], cur = [];
    for (const p of pts) {
      if (inBox(p) && isFinite(p[0]) && isFinite(p[1])) cur.push(p);
      else { if (cur.length > best.length) best = cur; cur = []; }
    }
    return cur.length > best.length ? cur : best;
  }

  /** Point and direction angle (deg, readable) at fraction of the polyline length. */
  function along(pts, frac) {
    if (pts.length < 2) return null;
    const seg = [];
    let L = 0;
    for (let i = 1; i < pts.length; i++) {
      const d = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
      seg.push(d); L += d;
    }
    let target = L * frac;
    for (let i = 0; i < seg.length; i++) {
      if (target <= seg[i] || i === seg.length - 1) {
        const a = pts[i], b = pts[i + 1];
        const k = seg[i] ? Math.min(1, target / seg[i]) : 0;
        let ang = Math.atan2(b[1] - a[1], b[0] - a[0]) * 180 / Math.PI;
        if (ang > 90) ang -= 180; else if (ang < -90) ang += 180;
        return { x: a[0] + (b[0] - a[0]) * k, y: a[1] + (b[1] - a[1]) * k, ang, len: L };
      }
      target -= seg[i];
    }
    return null;
  }

  /* ---------- label boxes (collision checks in view units) ---------- */
  /** Estimated width of a text in px. */
  const textW = (txt, fs, bold) => String(txt).length * fs * (bold ? 0.62 : 0.56) + 2;
  /** Axis-aligned box of a (rotated) text: baseline at offset dy, size fs, anchor start/middle/end. */
  function textBox(x, y, ang, txt, fs, anchor, dy = 0, bold = false) {
    const w = textW(txt, fs, bold), a = ang * Math.PI / 180, c = Math.cos(a), sn = Math.sin(a);
    const u0 = anchor === 'end' ? -w : anchor === 'middle' ? -w / 2 : 0;
    const cs = [[u0, dy - fs * 0.8], [u0 + w, dy - fs * 0.8], [u0, dy + fs * 0.25], [u0 + w, dy + fs * 0.25]]
      .map(([u, v]) => [x + u * c - v * sn, y + u * sn + v * c]);
    const xs = cs.map(q => q[0]), ys = cs.map(q => q[1]);
    return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
  }
  const overlap = (a, b) => a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;
  const inRect = (q, b) => q[0] >= b.x0 && q[0] <= b.x1 && q[1] >= b.y0 && q[1] <= b.y1;
  /** Does the segment p–q touch box b? */
  function segBox(p, q, b) {
    if (inRect(p, b) || inRect(q, b)) return true;
    const cr = (a, c, d) => (c[0] - a[0]) * (d[1] - a[1]) - (c[1] - a[1]) * (d[0] - a[0]);
    const cut = (a, c, d, e) => cr(a, c, d) * cr(a, c, e) < 0 && cr(d, e, a) * cr(d, e, c) < 0;
    const C = [[b.x0, b.y0], [b.x1, b.y0], [b.x1, b.y1], [b.x0, b.y1]];
    for (let i = 0; i < 4; i++) if (cut(p, q, C[i], C[(i + 1) % 4])) return true;
    return false;
  }
  const polyHits = (pts, b) => pts.some((q, i) => i > 0 && segBox(pts[i - 1], q, b));

  /** A line label: {svg, box, prio}. Lower prio wins when labels collide. */
  function label(cls, x, y, ang, text, anchor = 'middle', dy = -3, prio = 5) {
    return {
      svg: `<text class="lbl ${cls}" text-anchor="${anchor}" transform="translate(${r1(x)} ${r1(y)}) rotate(${r1(ang)})" dy="${dy}">${esc(text)}</text>`,
      box: textBox(x, y, ang, text, 12, anchor, dy), prio,
    };
  }

  /** Saturation temperature for a given enthalpy (where the h line meets the saturation curve). */
  const tSatOfH = (h, p) => P.bisect(t => P.enthalpy(t, P.wsat(t, p)) - h, -100, P.tsatFromP(p) - 0.01, 1e-7);

  /* ---------- mappings ---------- */

  function psyMap(o) {
    const { tMin, tMax, Wmax } = o;
    const X = t => M.l + (t - tMin) / (tMax - tMin) * PW;
    const Y = W => M.t + PH * (1 - W / Wmax);
    return {
      type: 'psy',
      xy: (t, W) => [X(t), Y(W)],
      xyWH: (W, h) => [X(P.tFromHWp(h, W, o.p)), Y(W)],
      inv(x, y) {
        const t = tMin + (x - M.l) / PW * (tMax - tMin);
        const W = (M.t + PH - y) / PH * Wmax;
        return { t, W };
      },
    };
  }

  function hxMap(o) {
    const { tMin, tMax, Wmax } = o;
    const yMin = 1.006 * tMin, yMax = 1.006 * tMax;
    const X = W => M.l + W / Wmax * PW;
    const Y = y => M.t + PH * (1 - (y - yMin) / (yMax - yMin));
    const xyWH = (W, h) => [X(W), Y(h - 2501 * W)];
    return {
      type: 'hx', yMin, yMax,
      xy: (t, W) => xyWH(W, P.hTotal(t, W, o.p)),   // a fog state lies on its fog isotherm
      xyWH,
      inv(x, y) {
        const W = (x - M.l) / PW * Wmax;
        const yy = yMin + (M.t + PH - y) / PH * (yMax - yMin);
        const h = yy + 2501 * W;
        return { t: P.tFromHWp(h, W, o.p), W, h };
      },
    };
  }

  /* ---------- main render ---------- */

  /**
   * opts: { type:'psy'|'hx', p, tMin, tMax, Wmax (SI), units (PsyUnits.Units),
   *         fmt(v, decimals), lines:{rh,enth,wb,vol,fog}, points:[{t,W,name}],
   *         connect:boolean }
   * Returns the mapping (xy / inv) used, so the caller can do hit tests.
   */
  function render(svg, opts) {
    const { type, p, tMin, tMax, Wmax, units: U, fmt, lines } = opts;
    const m = type === 'hx' ? hxMap(opts) : psyMap(opts);
    const tBoil = P.tsatFromP(p);
    const out = [];
    const idp = opts.idPrefix || '';   // unique ids when several charts share one page (print)
    const clipId = idp + 'clip-' + type;
    const nT = 240;
    const tSamples = [];
    for (let i = 0; i <= nT; i++) tSamples.push(tMin + (tMax - tMin) * i / nT);

    out.push(`<style>${STYLE}</style>`);
    out.push(`<rect class="bg" x="0" y="0" width="${VW}" height="${VH}"/>`);
    out.push(`<rect class="plot" x="${M.l}" y="${M.t}" width="${PW}" height="${PH}"/>`);

    // Clip region: psy → unsaturated area only; hx → whole plot box (fog region visible)
    let clip;
    if (type === 'psy') {
      const poly = tSamples.map(t => m.xy(t, Math.min(P.wsat(t, p), Wmax)));
      poly.push(m.xy(tMax, 0), m.xy(tMin, 0));
      clip = `<polygon points="${poly.map(q => r1(q[0]) + ',' + r1(q[1])).join(' ')}"/>`;
    } else {
      clip = `<rect x="${M.l}" y="${M.t}" width="${PW}" height="${PH}"/>`;
    }
    out.push(`<defs><clipPath id="${clipId}">${clip}</clipPath>
      <clipPath id="${clipId}-box"><rect x="${M.l}" y="${M.t}" width="${PW}" height="${PH}"/></clipPath>
      </defs>`);

    const clipped = [], labels = [], axes = [];
    const fixed = [];   // boxes of texts that always stay (axis ticks, edge scale): line labels give way to them
    const tickTxt = (x, y, txt, anchor) => {
      fixed.push(textBox(x, y, 0, txt, 13, anchor));
      return `<text class="tick" x="${r1(x)}" y="${r1(y)}" text-anchor="${anchor}">${txt}</text>`;
    };

    // Saturation curve samples (needed by several families)
    const satPts = [];
    for (const t of tSamples) {
      const Ws = P.wsat(t, p);
      if (!isFinite(Ws) || Ws > Wmax * 1.6) break;
      satPts.push(m.xy(t, Ws));
    }

    // Fog region shading in the h–x diagram
    if (type === 'hx' && satPts.length > 1) {
      const last = satPts[satPts.length - 1];
      const poly = satPts.concat([[BOX.x1 + 50, last[1]], [BOX.x1 + 50, BOX.y1 + 50], [satPts[0][0], BOX.y1 + 50]]);
      clipped.push(`<polygon class="fogfill" points="${poly.map(q => r1(q[0]) + ',' + r1(q[1])).join(' ')}"/>`);
    }

    /* --- temperature ticks / isotherms --- */
    const tD0 = U.to('temp', tMin), tD1 = U.to('temp', tMax);
    const tStep = niceStep(tD1 - tD0, 12);
    const tMinor = minorOf(tStep);
    const isoPath = t => {
      const Ws = Math.min(P.wsat(t, p), Wmax * 2);
      return pathOf([m.xy(t, 0), m.xy(t, Ws)]);
    };
    for (const td of ticks(tD0, tD1, tMinor)) {
      const t = U.from('temp', td);
      const major = Math.abs(td / tStep - Math.round(td / tStep)) < 1e-6;
      clipped.push(`<path class="${major ? 'grid-major' : 'grid-minor'}" d="${isoPath(t)}"/>`);
      if (!major) continue;
      if (type === 'psy') {
        const [x] = m.xy(t, 0);
        axes.push(`<line x1="${r1(x)}" y1="${BOX.y1}" x2="${r1(x)}" y2="${BOX.y1 + 5}" stroke="#333"/>`);
        axes.push(tickTxt(x, BOX.y1 + 19, fmt(td, 0), 'middle'));
      } else {
        const [, y] = m.xy(t, 0);
        if (y >= BOX.y0 - 1 && y <= BOX.y1 + 1) {
          axes.push(`<line x1="${BOX.x0 - 5}" y1="${r1(y)}" x2="${BOX.x0}" y2="${r1(y)}" stroke="#333"/>`);
          axes.push(tickTxt(BOX.x0 - 8, y + 4, fmt(td, 0), 'end'));
        }
      }
    }

    /* --- humidity ratio grid --- */
    const wD1 = U.to('hum', Wmax);
    const wStep = niceStep(wD1, 14, [1, 2, 5]);
    const wMinor = minorOf(wStep);
    for (const wd of ticks(0, wD1, wMinor)) {
      const W = U.from('hum', wd);
      const major = Math.abs(wd / wStep - Math.round(wd / wStep)) < 1e-6;
      if (type === 'psy') {
        const tdp = Math.max(tMin, P.dewPoint(W, p));
        clipped.push(`<path class="${major ? 'grid-major' : 'grid-minor'}" d="${pathOf([m.xy(tdp, W), m.xy(tMax, W)])}"/>`);
        if (major) {
          const [, y] = m.xy(tMax, W);
          axes.push(`<line x1="${BOX.x1}" y1="${r1(y)}" x2="${BOX.x1 + 5}" y2="${r1(y)}" stroke="#333"/>`);
          axes.push(tickTxt(BOX.x1 + 8, y + 4, fmt(wd, U.decimals('hum') > 2 ? 3 : (wStep < 1 ? 1 : 0)), 'start'));
        }
      } else {
        const x = M.l + W / Wmax * PW;
        clipped.push(`<path class="${major ? 'grid-major' : 'grid-minor'}" d="M${r1(x)} ${BOX.y0}L${r1(x)} ${BOX.y1}"/>`);
        if (major) {
          axes.push(`<line x1="${r1(x)}" y1="${BOX.y1}" x2="${r1(x)}" y2="${BOX.y1 + 5}" stroke="#333"/>`);
          axes.push(tickTxt(x, BOX.y1 + 19, fmt(wd, U.decimals('hum') > 2 ? 3 : (wStep < 1 ? 1 : 0)), 'middle'));
        }
      }
    }

    /* --- fog isotherms (h–x only) --- */
    if (type === 'hx' && lines.fog) {
      for (const td of ticks(tD0, tD1, tStep)) {
        const t = U.from('temp', td);
        const Ws = P.wsat(t, p);
        if (!(Ws < Wmax)) continue;
        const hs = P.enthalpy(t, Ws), hc = P.hCondensate(t);
        clipped.push(`<path class="fog" d="${pathOf([m.xyWH(Ws, hs), m.xyWH(Wmax * 1.2, hs + (Wmax * 1.2 - Ws) * hc)])}"/>`);
      }
    }

    /* --- enthalpy lines --- */
    if (lines.enth) {
      const hLo = P.enthalpy(tMin, 0);
      const hHi = P.enthalpy(tMax, Math.min(P.wsat(tMax, p), Wmax));
      const hD0 = U.to('enth', hLo), hD1 = U.to('enth', hHi);
      const hStep = niceStep(hD1 - hD0, 14);
      const hDec = hStep < 1 ? 1 : 0;
      for (const hd of ticks(hD0, hD1 + hStep * 3, hStep)) {
        const h = U.from('enth', hd);
        if (type === 'psy') {
          const ts = tSatOfH(h, p);
          if (!isFinite(ts)) continue;
          const Ws = P.wsat(ts, p);
          const pts = [];
          for (let i = 0; i <= 12; i++) { const W = Ws * i / 12; pts.push(m.xy(P.tFromHW(h, W), W)); }
          clipped.push(`<path class="enth" d="${pathOf(pts)}"/>`);
          const vis = visibleRun(pts);
          if (vis.length > 1) {
            const e = vis[vis.length - 1], q = vis[vis.length - 2];
            const ang0 = Math.atan2(e[1] - q[1], e[0] - q[0]);
            let ang = ang0 * 180 / Math.PI; if (ang > 90) ang -= 180; else if (ang < -90) ang += 180;
            const atSat = vis[vis.length - 1] === pts[pts.length - 1];
            // Outside the saturation curve: short extension line, label beyond it (clear of t_sat labels)
            const ext = atSat ? 22 : 4;
            let extLine = '';
            if (atSat) {
              const ex = e[0] + Math.cos(ang0) * (ext - 3), ey = e[1] + Math.sin(ang0) * (ext - 3);
              if (inBox([ex, ey])) extLine = `<path class="enth" d="M${r1(e[0])} ${r1(e[1])}L${r1(ex)} ${r1(ey)}"/>`;
            }
            const x = e[0] + Math.cos(ang0) * ext, y = e[1] + Math.sin(ang0) * ext;
            if (inBox([x, y], 2)) {
              const L = label('lbl-enth', x, y, ang, fmt(hd, hDec), 'end', 3.5, 3);
              L.svg = extLine + L.svg;
              labels.push(L);
            }
          }
        } else {
          const pts = [m.xyWH(0, h), m.xyWH(Wmax, h)];
          clipped.push(`<path class="enth" d="${pathOf(pts)}"/>`);
          // label where the line enters the box (left or top edge)
          const yv = h; // at W = 0: y = h
          let W0 = 0;
          if (yv > m.yMax) W0 = (h - m.yMax) / 2501;
          if (W0 >= 0 && W0 < Wmax * 0.97 && h - 2501 * W0 >= m.yMin) {
            const a = m.xyWH(W0, h), b = m.xyWH(W0 + Wmax * 0.01, h);
            const ang = Math.atan2(b[1] - a[1], b[0] - a[0]);
            const x = a[0] + Math.cos(ang) * 6, y = a[1] + Math.sin(ang) * 6;
            labels.push(label('lbl-enth', x, y, ang * 180 / Math.PI, fmt(hd, hDec), 'start', -2.5, 3));
          }
        }
      }
    }

    /* --- wet bulb lines --- */
    if (lines.wb) {
      for (const td of ticks(tD0, tD1, tStep)) {
        const twb = U.from('temp', td);
        const Ws = P.wsat(twb, p);
        if (!isFinite(Ws) || twb >= tBoil) continue;
        const pts = [];
        for (let i = 0; i <= 10; i++) { const W = Ws * (1 - i / 10); pts.push(m.xy(P.tOnWetBulbLine(twb, W, p), W)); }
        clipped.push(`<path class="wb" d="${pathOf(pts)}"/>`);
        const vis = visibleRun(pts);
        if (vis.length > 1) {
          const a = along(vis, type === 'psy' ? 0.45 : 0.25);
          if (a) labels.push(label('lbl-wb', a.x, a.y, a.ang, fmt(td, 0), 'middle', -3, 6));
        }
      }
    }

    /* --- specific volume (psy) / density (hx) lines --- */
    if (lines.vol) {
      const isRho = type === 'hx';
      const q = isRho ? 'dens' : 'vol';
      const tAt = isRho
        ? (val, W) => (1 + W) / val * p / 1000 / (0.287042 * (1 + 1.607858 * W)) - 273.15
        : (val, W) => val * p / 1000 / (0.287042 * (1 + 1.607858 * W)) - 273.15;
      const f = isRho ? P.density : P.specVolume;
      const cand = [f(tMin, 0, p), f(tMax, 0, p), f(tMax, Math.min(P.wsat(tMax, p), Wmax), p), f(tMin, P.wsat(tMin, p), p)];
      const vD = cand.map(v => U.to(q, v));
      const vD0 = Math.min(...vD), vD1 = Math.max(...vD);
      const vStep = niceStep(vD1 - vD0, isRho ? 8 : 10, [1, 2, 5]);
      const vDec = Math.max(0, -Math.floor(Math.log10(vStep) + 1e-9));
      for (const vd of ticks(vD0, vD1, vStep)) {
        const val = U.from(q, vd);
        const pts = [];
        const n = 30;
        let Wend = NaN;
        // find where the line meets saturation
        const g = W => W - P.wsat(tAt(val, W), p);
        Wend = P.bisect(g, 0, Wmax * 1.6, 1e-9);
        const Wtop = isFinite(Wend) ? Wend : Wmax * 1.6;
        for (let i = 0; i <= n; i++) { const W = Wtop * i / n; pts.push(m.xy(tAt(val, W), W)); }
        clipped.push(`<path class="vol" d="${pathOf(pts)}"/>`);
        const vis = visibleRun(pts);
        if (vis.length > 1) {
          const a = along(vis, isRho ? 0.3 : 0.04);
          if (a) labels.push(label('lbl-vol', a.x, a.y, a.ang, fmt(vd, vDec), 'start', -3, 4));
        }
      }
    }

    /* --- relative humidity curves --- */
    if (lines.rh) {
      for (const rh of [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9]) {
        const pts = [];
        for (const t of tSamples) {
          const W = P.wFromRH(t, rh, p);
          if (!isFinite(W) || W < 0 || W > Wmax * 2) break;
          pts.push(m.xy(t, W));
        }
        clipped.push(`<path class="rh" d="${pathOf(pts)}"/>`);
        const vis = visibleRun(pts);
        if (vis.length > 1) {
          const a = along(vis, type === 'psy' ? 0.88 : 0.82);
          if (a) labels.push(label('lbl-rh', a.x, a.y, a.ang, fmt(rh * 100, 0) + ' %', 'middle', -3, 2));
        }
      }
    }

    /* --- saturation curve --- */
    clipped.push(`<path class="sat" d="${pathOf(satPts)}" clip-path="url(#${clipId}-box)"/>`);
    if (type === 'psy') {
      // saturation (= wet bulb = dew point) temperature labels along the curve
      for (const td of ticks(tD0, tD1, tStep)) {
        const t = U.from('temp', td);
        const Ws = P.wsat(t, p);
        const a = m.xy(t, Ws), b = m.xy(t + 0.5, P.wsat(t + 0.5, p));
        if (!inBox(a) || a[1] < BOX.y0 + 10) continue;
        let nx = (b[1] - a[1]), ny = -(b[0] - a[0]);
        const nl = Math.hypot(nx, ny) || 1; nx /= nl; ny /= nl;
        if (ny > 0) { nx = -nx; ny = -ny; }
        const sx = a[0] + nx * 6, sy = a[1] + ny * 6;
        labels.push({ svg: `<text class="lbl lbl-sat" text-anchor="end" x="${r1(sx)}" y="${r1(sy)}">${fmt(td, 0)}</text>`,
          box: textBox(sx, sy, 0, fmt(td, 0), 12, 'end'), prio: 1 });
      }
    }

    out.push(`<g clip-path="url(#${clipId})">${clipped.join('')}</g>`);

    /* --- comfort zones (under the process lines and points) --- */
    const zones = opts.comfort || [];
    if (zones.length) {
      out.push(`<g clip-path="url(#${clipId}-box)">` + zones.map(z =>
        `<path class="zone" fill="${z.color}" stroke="${z.color}" d="${pathOf(z.pts.map(q => m.xy(q.t, q.W)))}Z"/>`).join('') + '</g>');
    }
    out.push(`<rect class="frame" x="${M.l}" y="${M.t}" width="${PW}" height="${PH}"/>`);
    out.push(axes.join(''));
    const labelsAt = out.push('') - 1;   // line labels: filled in at the end, after the points are placed

    /* --- edge scale Δh/Δx with pole (h–x only) --- */
    const scaleOut = [];
    const dirRays = [];   // process direction rays: {e, d, q, items, names, line}; their labels are placed at the end
    if (type === 'hx' && lines.scale) {
      const t0 = Math.min(Math.max(0, tMin), tMax);
      const h0 = P.enthalpy(t0, 0);
      const pole = m.xyWH(0, h0);
      const dW = Wmax * 0.01;
      // unit screen direction of a ray with slope q = Δh/Δx (SI, kJ/kg); dirSign −1 → pointing down
      const dirOf = (q, sign = 1) => {
        const b = isFinite(q) ? m.xyWH(dW, h0 + q * dW) : m.xyWH(0, h0 + sign);
        const dx = b[0] - pole[0], dy = b[1] - pole[1], l = Math.hypot(dx, dy);
        return [dx / l, dy / l];
      };
      // where a ray from the pole leaves the plot box, and on which edge
      const exitOf = d => {
        const c = [];
        if (d[0] > 1e-12) c.push([(BOX.x1 - pole[0]) / d[0], 'r']);
        if (d[1] < -1e-12) c.push([(BOX.y0 - pole[1]) / d[1], 't']);
        if (d[1] > 1e-12) c.push([(BOX.y1 - pole[1]) / d[1], 'b']);
        c.sort((a, b) => a[0] - b[0]);
        const [k, edge] = c[0];
        return { x: pole[0] + d[0] * k, y: pole[1] + d[1] * k, edge };
      };
      const fE = U.def('enth').f;
      const unit = niceStep(1000 * fE, 1, [1, 2, 2.5, 5]);
      const ks = [-5, -3, -2, -1, -0.5, 0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 5, 6, 8, 10, 15, 20, 40];
      const placed = [];
      scaleOut.push(`<g class="scale">`);
      for (const k of ks) {
        const qd = k * unit, q = qd / fE;
        const d = dirOf(q);
        const e = exitOf(d);
        const major = Number.isInteger(k);
        const len = major ? 10 : 6;
        scaleOut.push(`<path class="scale-tick" d="M${r1(e.x)} ${r1(e.y)}L${r1(e.x - d[0] * len)} ${r1(e.y - d[1] * len)}"/>`);
        // labels: outside on the top and right edge, inside on the bottom edge (axis labels are below)
        let lx, ly, anchor = 'middle';
        if (e.edge === 'r') { lx = e.x + 6; ly = e.y + 4; anchor = 'start'; }
        else if (e.edge === 't') { lx = e.x; ly = e.y - 5; }
        else { lx = e.x - d[0] * 18; ly = e.y - d[1] * 18 + 4; }
        const sb = textBox(lx, ly, 0, fmt(qd, 0), 12, anchor);
        const pad = { x0: sb.x0 - 4, x1: sb.x1 + 4, y0: sb.y0 - 1, y1: sb.y1 + 1 };
        if (placed.some(q2 => overlap(q2, pad))) continue;
        placed.push(sb);
        fixed.push(sb);
        scaleOut.push(`<text class="lbl lbl-scale" x="${r1(lx)}" y="${r1(ly)}" text-anchor="${anchor}">${fmt(qd, 0)}</text>`);
      }
      scaleOut.push(`<circle class="pole" cx="${r1(pole[0])}" cy="${r1(pole[1])}" r="4.5"/>` +
        `<path class="scale-tick" d="M${r1(pole[0] - 8)} ${r1(pole[1])}H${r1(pole[0] + 8)}M${r1(pole[0])} ${r1(pole[1] - 8)}V${r1(pole[1] + 8)}"/>`);
      // process directions: rays from the pole parallel to each process
      const pts0 = opts.points || [];
      if (lines.dir && opts.connect) {
        const ptName = i => pts0[i].name || String(i + 1);
        const rays = new Map();   // key: where the ray meets the edge scale
        for (const sg of opts.segments || []) {
          const a = pts0[sg.a], b = pts0[sg.b];
          const dh = P.hTotal(b.t, b.W, p) - P.hTotal(a.t, a.W, p), dWp = b.W - a.W;
          if (Math.abs(dh) < 1e-9 && Math.abs(dWp) < 1e-12) continue;
          const q = Math.abs(dWp) > 1e-12 ? dh / dWp : (dh > 0 ? Infinity : -Infinity);
          const d = isFinite(q) ? dirOf(q) : dirOf(Infinity, Math.sign(dh));
          const e = exitOf(d);
          const key = r1(e.x) + ',' + r1(e.y);
          if (!rays.has(key)) rays.set(key, { e, d, q, items: [] });
          rays.get(key).items.push({ color: sg.color, name: `${ptName(sg.a)}→${ptName(sg.b)}` });
        }
        const qTxt = q => (isFinite(q) ? fmt(q * fE, 0) : (q > 0 ? '+∞' : '−∞')) + ' ' + U.sym('enth');
        for (const ray of rays.values()) {
          const { e, q, items } = ray;
          ray.names = items.map(it => it.name).join(', ');
          ray.line = [[pole[0], pole[1]], [e.x, e.y]];
          for (const c of [...new Set(items.map(it => it.color))]) {
            scaleOut.push(`<path class="dir" stroke="${c}" d="M${r1(pole[0])} ${r1(pole[1])}L${r1(e.x)} ${r1(e.y)}"><title>${esc(ray.names)}: Δh/Δx = ${qTxt(q)}</title></path>`);
          }
          scaleOut.push(`<circle cx="${r1(e.x)}" cy="${r1(e.y)}" r="3.5" fill="${items[0].color}"/>`);
          dirRays.push(ray);
        }
      }
      scaleOut.push('</g>');
    }
    out.push(scaleOut.join(''));
    const dirAt = out.push('') - 1;   // ray labels: placed at the end, clear of the points and the legend

    /* --- axis titles, title, legend --- */
    const tr = opts.tr || (k => k);
    if (opts.footer) out.push(`<text class="foot" x="8" y="${VH - 6}">${esc(opts.footer)}</text>`);
    const tSym = U.sym('temp'), wSym = U.sym('hum');
    if (type === 'psy') {
      out.push(`<text class="axis-title" x="${M.l + PW / 2}" y="${VH - 14}" text-anchor="middle">${esc(tr('cDryBulb'))} [${tSym}]</text>`);
      out.push(`<text class="axis-title" transform="translate(${VW - 20} ${M.t + PH / 2}) rotate(90)" text-anchor="middle">${esc(tr('cHum'))} [${wSym}]</text>`);
    } else {
      out.push(`<text class="axis-title" x="${M.l + PW / 2}" y="${VH - 14}" text-anchor="middle">${esc(tr('cHum'))} [${wSym}]</text>`);
      out.push(`<text class="axis-title" transform="translate(20 ${M.t + PH / 2}) rotate(-90)" text-anchor="middle">${esc(tr('cTemp'))} [${tSym}]</text>`);
    }
    const pD = fmt(U.to('press', p), U.decimals('press'));
    const titleTxt = (opts.project ? opts.project + ' – ' : '') + `${tr(type === 'psy' ? 'cPsy' : 'cHx')} · p = ${pD} ${U.sym('press')}`;
    // the h–x edge scale uses the top margin on the left, so its title goes to the right
    out.push(type === 'hx' && lines.scale
      ? `<text class="title" x="${BOX.x1}" y="${M.t - 22}" text-anchor="end">${esc(titleTxt)}</text>`
      : `<text class="title" x="${M.l}" y="${M.t - 12}">${esc(titleTxt)}</text>`);

    const leg = [['sat', tr('cSat')]];
    if (lines.rh) leg.push(['rh', tr('cRh')]);
    if (lines.enth) leg.push(['enth', `${tr('cEnth')} [${U.sym('enth')}]`]);
    if (lines.wb) leg.push(['wb', `${tr('cWb')} [${tSym}]`]);
    if (lines.vol) leg.push(['vol', type === 'hx' ? `${tr('cDens')} [${U.sym('dens')}]` : `${tr('cVol')} [${U.sym('vol')}]`]);
    if (type === 'hx' && lines.fog) leg.push(['fog', tr('cFog')]);
    if (type === 'hx' && lines.scale) leg.push(['scale-tick', `${tr('cScale')} [${U.sym('enth')}]`]);
    const zoneTxt = z => {
      const prm = {};
      for (const [k, v] of Object.entries(z.params || {})) prm[k] = typeof v === 'number' ? fmt(v, 1) : v;
      return tr(z.label, prm);
    };
    for (const z of zones) leg.push(['zone', zoneTxt(z), z.color]);
    // what the user drew: one row per sequence (colour, line style, arrow), points, direction rays, ADP
    const pts = opts.points || [];
    // process lines: opts.segments = [{a, b, color, seq}] (point indices; one colour and line style per sequence)
    const segs = opts.connect ? (opts.segments || []) : [];
    const mixes = opts.mixes || [];   // [{a, b, m, color}]: streams a and b flow into mixture m (point indices)
    const colors = [...new Set(segs.map(sg => sg.color).concat(mixes.map(mx => mx.color)))];
    const dashOf = k => (Number.isInteger(k) ? SEQ_DASH[k % SEQ_DASH.length] : '');
    for (const sq of opts.seqLegend || []) if (segs.some(sg => sg.seq === sq.seq)) leg.push(['seq', `${tr('cSeq')}: ${sq.name}`, sq.color, dashOf(Number.isInteger(sq.dash) ? sq.dash : sq.seq)]);
    if (pts.some(pt => !pt.deco)) leg.push(['pt', tr('cPoint')]);
    if (dirRays.length) leg.push(['dir', tr('cDirRay')]);
    if (segs.some(sg => sg.adp)) leg.push(['adp', tr('cAdp')]);
    if (mixes.length) leg.push(['mix', tr('cMix')]);
    const lw = Math.max(230, 50 + Math.max(...leg.map(e => e[1].length)) * 7.1), lh = 10 + leg.length * 18;
    const legendSvg = (lx, ly) => {
      const o = [`<g class="legend-box"><rect class="legend-bg" x="${r1(lx)}" y="${r1(ly)}" width="${r1(lw)}" height="${lh}" rx="4"/>`];
      leg.forEach(([cls, txt, color, dash], i) => {
        const yy = ly + 15 + i * 18, x1 = lx + 8, x2 = lx + 34, ym = yy - 4;
        let sym;
        if (cls === 'zone') sym = `<rect class="zone" x="${r1(x1)}" y="${r1(yy - 10)}" width="26" height="11" fill="${color}" stroke="${color}"/>`;
        else if (cls === 'seq') sym = `<path class="proc" stroke="${color}"${dash ? ` stroke-dasharray="${dash}"` : ''} marker-end="url(#${idp}arrow-${colors.indexOf(color)})" d="M${r1(x1)} ${r1(ym)}H${r1(x2)}"/>`;
        else if (cls === 'pt') sym = `<circle cx="${r1(x1 + 13)}" cy="${r1(ym)}" r="5.5" fill="#555" stroke="#fff" stroke-width="2"/>`;
        else if (cls === 'dir') sym = `<path class="dir" stroke="#555" d="M${r1(x1)} ${r1(ym)}H${r1(x2)}"/>`;
        else if (cls === 'mix') sym = `<path class="mix-line" stroke="#555" d="M${r1(x1)} ${r1(ym)}H${r1(x2)}"/>`;
        else if (cls === 'adp') sym = `<circle class="adp-pt" cx="${r1(x1 + 13)}" cy="${r1(ym)}" r="3.5" stroke="#555"/>`;
        else sym = `<line class="${cls}" x1="${r1(x1)}" y1="${r1(ym)}" x2="${r1(x2)}" y2="${r1(ym)}"/>`;
        o.push(sym + `<text class="legend" x="${r1(lx + 42)}" y="${r1(yy)}">${esc(txt)}</text>`);
      });
      return o.join('') + '</g>';
    };
    // corners the legend may take, in order of preference (psy: dry and cold corner is empty; hx: fog region)
    const lowH = type === 'hx' && lines.scale ? 30 : 10;   // keep the edge-scale labels inside the bottom edge free
    const legCands = type === 'psy'
      ? [[M.l + 10, M.t + 10], [BOX.x1 - lw - 10, M.t + 10], [BOX.x1 - lw - 10, BOX.y1 - lh - 10]]
      : [[BOX.x1 - lw - 10, BOX.y1 - lh - lowH], [BOX.x1 - lw - 10, M.t + 10], [M.l + 10, BOX.y1 - lh - lowH], [M.l + 10, M.t + 10]];
    const legendAt = out.push('') - 1;

    /* --- user points & processes --- */
    const g = [`<g id="${idp}user-layer">`];
    const segPix = [];   // drawn process lines in view units (obstacles for labels and the legend)
    /** Shorten a polyline at its end by `rest` px. */
    const shortenEnd = (sc, rest) => {
      while (sc.length > 1 && rest > 0) {
        const e = sc[sc.length - 1], q = sc[sc.length - 2];
        const d = Math.hypot(e[0] - q[0], e[1] - q[1]);
        if (d > rest) { const k = (d - rest) / d; sc[sc.length - 1] = [q[0] + (e[0] - q[0]) * k, q[1] + (e[1] - q[1]) * k]; rest = 0; }
        else { sc.pop(); rest -= d; }
      }
    };
    g.push('<defs>' + colors.map((c, k) => `<marker id="${idp}arrow-${k}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" fill="${c}"/></marker>`).join('') + '</defs>');
    // decorative stones (easter egg): filled outlines through their points
    g.push(`<g clip-path="url(#${clipId}-box)">`);   // process lines end at the plot frame
    for (const st of opts.stones || []) {
      if (st.length < 3) continue;
      g.push(`<path class="stone" d="${pathOf(st.map(i => m.xy(pts[i].t, pts[i].W)))}Z"/>`);
    }
    for (const sg of segs) {
      if (sg.adp) {
        // coil given by its apparatus dew point: dashed continuation of the coil line to the ADP
        const ext = P.processPath(pts[sg.b], sg.adp, p).map(q => m.xy(q.t, q.W));
        const [ax, ay] = m.xy(sg.adp.t, sg.adp.W);
        segPix.push(ext);
        g.push(`<path class="adp-line" stroke="${sg.color}" d="${pathOf(ext)}"/>` +
          `<circle class="adp-pt" cx="${ax.toFixed(1)}" cy="${ay.toFixed(1)}" r="3.5" stroke="${sg.color}"/>` +
          `<text class="adp-lbl" x="${(ax + 6).toFixed(1)}" y="${(ay + 12).toFixed(1)}" fill="${sg.color}">ADP</text>`);
      }
      // path that never crosses the saturation curve (straight where possible)
      const sc = P.processPath(pts[sg.a], pts[sg.b], p, sg.rhLim).map(q => m.xy(q.t, q.W));
      segPix.push(sc.slice());
      const hit = sg.drag && sc.length > 1 ? pathOf(sc) : '';   // a wide invisible line to grab the segment with the mouse
      shortenEnd(sc, 8);   // the arrow stops at the point's circle
      if (sc.length < 2) continue;
      const dash = dashOf(Number.isInteger(sg.dash) ? sg.dash : sg.seq);
      g.push(`<path class="proc" stroke="${sg.color}"${dash ? ` stroke-dasharray="${dash}"` : ''} stroke-linejoin="round" marker-end="url(#${idp}arrow-${colors.indexOf(sg.color)})" d="${pathOf(sc)}"/>`);
      if (hit) g.push(`<path class="seg-hit" data-a="${sg.a}" data-b="${sg.b}" d="${hit}"/>`);
    }
    // mixing: dashed arrows from both streams to the mixture (a straight line in h–x)
    for (const mx of mixes) {
      for (const s0 of [mx.a, mx.b]) {
        const sc = P.processPath(pts[s0], pts[mx.m], p).map(q => m.xy(q.t, q.W));
        segPix.push(sc.slice());
        shortenEnd(sc, 8);
        if (sc.length < 2) continue;
        g.push(`<path class="mix-line" stroke="${mx.color}" marker-end="url(#${idp}arrow-${colors.indexOf(mx.color)})" d="${pathOf(sc)}"/>`);
      }
    }
    g.push('</g>');
    let outside = 0;
    const shown = [];   // points inside the chart: {i, x, y}
    pts.forEach((pt, i) => {
      const [x, y] = m.xy(pt.t, pt.W);
      // a point outside the chart range is not drawn (it is still in the tables); the title counts it
      if (!(x >= BOX.x0 - 0.5 && x <= BOX.x1 + 0.5 && y >= BOX.y0 - 0.5 && y <= BOX.y1 + 0.5)) { if (!pt.deco) outside++; return; }
      shown.push({ i, x, y });
    });
    const ptCircles = shown.map(({ x, y }) => ({ x0: x - 8, x1: x + 8, y0: y - 8, y1: y + 8 }));
    const ptLabels = [];
    // label positions around a point: right above first, then the other sides
    const SPOTS = [[9, -8, 'start'], [11, 5, 'start'], [9, 19, 'start'], [0, -13, 'middle'], [0, 25, 'middle'], [-9, -8, 'end'], [-11, 5, 'end'], [-9, 19, 'end']];
    for (const { i, x, y } of shown) {
      const pt = pts[i];
      if (pt.deco) { g.push(`<circle class="pt" data-idx="${i}" cx="${r1(x)}" cy="${r1(y)}" r="3.5" fill="#5d5448"/>`); continue; }
      const c = POINT_COLORS[i % POINT_COLORS.length];
      const txt = pt.name || String(i + 1);
      let best = null;
      SPOTS.forEach(([dx, dy, anchor], k) => {
        const b = textBox(x + dx, y + dy, 0, txt, 14, anchor, 0, true);
        let sc = k * 0.2;
        if (b.x0 < BOX.x0 || b.x1 > BOX.x1 || b.y0 < BOX.y0 || b.y1 > BOX.y1) sc += 100;
        for (const o of ptLabels) if (overlap(o, b)) sc += 50;
        ptCircles.forEach((o, n) => { if (shown[n].i !== i && overlap(o, b)) sc += 40; });
        for (const pl of segPix) if (polyHits(pl, b)) sc += 10;
        for (const r of dirRays) if (polyHits(r.line, b)) sc += 3;
        for (const f of fixed) if (overlap(f, b)) sc += 5;
        if (!best || sc < best.sc) best = { sc, dx, dy, anchor, b };
      });
      ptLabels.push(best.b);
      g.push(`<circle class="pt-hit" data-idx="${i}" cx="${r1(x)}" cy="${r1(y)}" r="13"/>`);
      g.push(`<circle class="pt" data-idx="${i}" cx="${r1(x)}" cy="${r1(y)}" r="6.5" fill="${c}"/>`);
      g.push(`<text class="pt-lbl" x="${r1(x + best.dx)}" y="${r1(y + best.dy)}" text-anchor="${best.anchor}" fill="${c}">${esc(txt)}</text>`);
    }
    g.push('</g>');
    out.push(g.join(''));

    /* --- legend: the corner that covers the fewest points, labels and process lines --- */
    let bestL = null;
    legCands.forEach(([lx, ly], k) => {
      const b = { x0: lx - 4, x1: lx + lw + 4, y0: ly - 4, y1: ly + lh + 4 };
      let sc = k * 0.5;
      for (const o of ptCircles) if (overlap(o, b)) sc += 20;
      for (const o of ptLabels) if (overlap(o, b)) sc += 20;
      for (const pl of segPix) if (polyHits(pl, b)) sc += 6;
      for (const r of dirRays) if (polyHits(r.line, b)) sc += 3;
      for (const f of fixed) if (overlap(f, b)) sc += 4;
      for (const L of labels) if (L.prio <= 3 && overlap(L.box, b)) sc += 2;   // φ, h and saturation labels it would hide
      if (!bestL || sc < bestL.sc) bestL = { sc, lx, ly, b };
    });
    out[legendAt] = legendSvg(bestL.lx, bestL.ly);

    /* --- direction ray labels: beside each ray; one that would overlap moves further back along its ray --- */
    const taken = [bestL.b, ...ptLabels, ...ptCircles];
    const dirOut = [];
    for (const { e, d, items, names } of [...dirRays].sort((a, b) => (a.e.y - b.e.y) || (a.e.x - b.e.x))) {
      const anchor = d[0] > 0.7 ? 'end' : 'start';
      let best = null;
      for (let k = 0; k < 24 && !best; k++) {
        for (const side of [1, -1]) {
          const back = 24 + k * 15;
          const lx = e.x - d[0] * back - side * d[1] * 7, ly = e.y - d[1] * back + side * d[0] * 7 + 4;
          const t0 = textBox(lx, ly, 0, names, 12, anchor, 0, true);
          const r = { x0: t0.x0 - 3, x1: t0.x1 + 3, y0: t0.y0 - 2, y1: t0.y1 + 2 };   // room for the white halo
          if (r.x0 < BOX.x0 + 2 || r.x1 > BOX.x1 - 2 || r.y0 < BOX.y0 + 2 || r.y1 > BOX.y1 - 2 || taken.some(o => overlap(o, r))) continue;
          best = { lx, ly, r };
          break;
        }
      }
      if (!best) continue;   // no free place: the ray's hover text and the legend still name it
      taken.push(best.r);
      dirOut.push(`<text class="lbl dir-lbl" x="${r1(best.lx)}" y="${r1(best.ly)}" text-anchor="${anchor}" style="fill:${items[0].color}">${esc(names)}</text>`);
    }
    out[dirAt] = dirOut.join('');

    /* --- line labels: drawn only where they overlap nothing more important (lower prio first) --- */
    const blockers = fixed.concat(taken);
    const kept = [];
    out[labelsAt] = labels.sort((a, b) => a.prio - b.prio).filter(L => {
      if (blockers.some(o => overlap(o, L.box)) || kept.some(o => overlap(o, L.box))) return false;
      kept.push(L.box);
      return true;
    }).map(L => L.svg).join('');
    if (outside) {
      const i = out.findIndex(x => typeof x === 'string' && x.startsWith('<text class="title"'));
      if (i >= 0) out[i] = out[i].replace('</text>', `<tspan class="out-note"> · ${esc(tr('outOfRange', { n: outside }))}</tspan></text>`);
    }

    svg.setAttribute('viewBox', `0 0 ${VW} ${VH}`);
    svg.innerHTML = out.join('\n');
    m.box = BOX;
    return m;
  }

  /** Colours of process sequences (lines and arrows). */
  const SEQ_COLORS = ['#222222', '#c2185b', '#00838f', '#6a1b9a', '#e65100', '#2e7d32', '#1565c0', '#795548'];

  root.PsyChart = { render, POINT_COLORS, SEQ_COLORS, SEQ_DASH, VW, VH };
})(typeof globalThis !== 'undefined' ? globalThis : this);
