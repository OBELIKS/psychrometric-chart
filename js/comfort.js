/*
 * Thermal comfort zones for the psychrometric chart and the h–x diagram.
 *
 * All zones are drawn against dry-bulb temperature, assuming operative temperature = air
 * temperature (mean radiant temperature = air temperature), as on published charts.
 *
 *  - ASHRAE 55 (PMV): PMV between −0,5 and +0,5 (ISO 7730 / Fanger), 1,1 met, air speed 0,1 m/s,
 *    0,5 clo (summer) and 1,0 clo (winter); humidity ratio ≤ 0,012 kg/kg, no lower humidity limit.
 *  - Classic comfort field (DIN 1946-2 style "Behaglichkeitsfeld"): 20–26 °C, φ 30–65 %,
 *    x ≤ 11,5 g/kg.
 *  - EN 16798-1 (offices, sedentary): operative temperature ranges per category for the heating
 *    and cooling seasons, with the humidity range for rooms with humidification/dehumidification
 *    and x ≤ 12 g/kg.
 */
(function (root) {
  'use strict';
  const P = typeof module === 'object' && module.exports ? require('./psychro.js') : root.Psychro;

  /**
   * Predicted mean vote (ISO 7730:2005 annex D algorithm).
   * ta, tr [°C], vel [m/s], pa water vapour partial pressure [Pa], met [met], clo [clo], wme [met].
   */
  function pmv(ta, tr, vel, pa, met, clo, wme = 0) {
    const icl = 0.155 * clo, m = met * 58.15, w = wme * 58.15, mw = m - w;
    const fcl = icl <= 0.078 ? 1 + 1.29 * icl : 1.05 + 0.645 * icl;
    const hcf = 12.1 * Math.sqrt(vel);
    const taa = ta + 273, tra = tr + 273;
    const tcla = taa + (35.5 - ta) / (3.5 * icl + 0.1);
    const p1 = icl * fcl, p2 = p1 * 3.96, p3 = p1 * 100, p4 = p1 * taa;
    const p5 = 308.7 - 0.028 * mw + p2 * Math.pow(tra / 100, 4);
    let xn = tcla / 100, xf = tcla / 50, hc = hcf, n = 0;
    while (Math.abs(xn - xf) > 0.00015) {
      xf = (xf + xn) / 2;
      const hcn = 2.38 * Math.pow(Math.abs(100 * xf - taa), 0.25);
      hc = Math.max(hcf, hcn);
      xn = (p5 + p4 * hc - p2 * Math.pow(xf, 4)) / (100 + p3 * hc);
      if (++n > 150) return NaN;
    }
    const tcl = 100 * xn - 273;
    const hl1 = 3.05 * 0.001 * (5733 - 6.99 * mw - pa);
    const hl2 = mw > 58.15 ? 0.42 * (mw - 58.15) : 0;
    const hl3 = 1.7 * 0.00001 * m * (5867 - pa);
    const hl4 = 0.0014 * m * (34 - ta);
    const hl5 = 3.96 * fcl * (Math.pow(xn, 4) - Math.pow(tra / 100, 4));
    const hl6 = fcl * hc * (tcl - ta);
    const ts = 0.303 * Math.exp(-0.036 * m) + 0.028;
    return ts * (mw - hl1 - hl2 - hl3 - hl4 - hl5 - hl6);
  }

  const ASHRAE = { met: 1.1, vel: 0.1, Wmax: 0.012, pmv: 0.5 };
  const DIN = { t: [20, 26], rh: [0.30, 0.65], Wmax: 0.0115 };
  /** EN 16798-1, offices: heating / cooling season operative temperature ranges and φ range per category. */
  const EN = {
    I: { heat: [21, 23], cool: [23.5, 25.5], rh: [0.30, 0.50] },
    II: { heat: [20, 24], cool: [23, 26], rh: [0.25, 0.60] },
    III: { heat: [19, 25], cool: [22, 27], rh: [0.20, 0.70] },
  };
  const EN_WMAX = 0.012;

  /** Outline of a zone t1…t2, φ1…φ2, x ≤ Wmax as [{t, W}] (isotherms are straight on both charts). */
  function boxZone(t1, t2, rh1, rh2, Wmax, p) {
    const N = 24, out = [];
    for (let i = 0; i <= N; i++) { const t = t1 + (t2 - t1) * i / N; out.push({ t, W: Math.min(P.wFromRH(t, rh1, p), Wmax) }); }
    for (let i = N; i >= 0; i--) { const t = t1 + (t2 - t1) * i / N; out.push({ t, W: Math.min(P.wFromRH(t, rh2, p), Wmax) }); }
    return out;
  }

  /** ASHRAE 55 zone for a clothing level: dry-bulb limits where PMV = ∓0,5 for x from 0 to 0,012. */
  function pmvZone(clo, p) {
    const N = 16, left = [], right = [];
    for (let i = 0; i <= N; i++) {
      const W = ASHRAE.Wmax * i / N, pa = P.pwFromW(W, p);
      const f = target => P.bisect(t => pmv(t, t, ASHRAE.vel, pa, ASHRAE.met, clo) - target, 0, 45, 1e-6);
      left.push({ t: f(-ASHRAE.pmv), W });
      right.push({ t: f(ASHRAE.pmv), W });
    }
    return left.concat(right.reverse()).filter(q => isFinite(q.t));
  }

  /**
   * Comfort zones to draw. which = {ashrae, din, en} (booleans), enCat = 'I' | 'II' | 'III'.
   * Returns [{id, label (i18n key), params, color, pts: [{t, W}]}].
   */
  function zones(p, which, enCat) {
    const out = [];
    if (which.din) {
      out.push({ id: 'din', label: 'zDin', color: '#2e9d4f', pts: boxZone(DIN.t[0], DIN.t[1], DIN.rh[0], DIN.rh[1], DIN.Wmax, p) });
    }
    if (which.en) {
      const c = EN[enCat] || EN.II;
      out.push({ id: 'enHeat', label: 'zEnHeat', params: { c: enCat }, color: '#d35400', pts: boxZone(c.heat[0], c.heat[1], c.rh[0], c.rh[1], EN_WMAX, p) });
      out.push({ id: 'enCool', label: 'zEnCool', params: { c: enCat }, color: '#1f78b4', pts: boxZone(c.cool[0], c.cool[1], c.rh[0], c.rh[1], EN_WMAX, p) });
    }
    if (which.ashrae) {
      out.push({ id: 'ashWinter', label: 'zAshWinter', params: { clo: 1.0 }, color: '#7b4fa8', pts: pmvZone(1.0, p) });
      out.push({ id: 'ashSummer', label: 'zAshSummer', params: { clo: 0.5 }, color: '#c48a00', pts: pmvZone(0.5, p) });
    }
    return out;
  }

  const api = { pmv, zones, ASHRAE, DIN, EN, EN_WMAX };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.Comfort = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
