/*
 * Room needs (no page code): the supply air and outdoor air a room needs, by several methods at once.
 * Every ticked need gives an airflow; the largest one sets the supply air, the largest outdoor (or extract) one the outdoor air.
 * The rates per room type are typical values to start from: every one can be changed.
 */
(function (root) {
  'use strict';
  const P = typeof module !== 'undefined' && module.exports ? require('./psychro.js') : root.Psychro;
  const coded = (code, msg) => { const e = new Error(msg); e.code = code; return e; };

  /** Needs in the order of the list. */
  const NEEDS = ['pool', 'pb', 'co2', 'si', 'ach', 'load', 'moist', 'ext'];
  const STDS = ['EN', 'ASHRAE', 'own'], CATS = ['I', 'II', 'III'], EMIS = ['very', 'low', 'non'];
  /** EN 16798-1, non-adapted people: l/s per person, and l/s per m² by emissions of the building. */
  const EN_P = { I: 10, II: 7, III: 4 };
  const EN_A = { very: { I: 0.5, II: 0.35, III: 0.2 }, low: { I: 1, II: 0.7, III: 0.4 }, non: { I: 2, II: 1.4, III: 0.8 } };
  /** EN 16798-1: CO₂ above outdoors [ppm]. */
  const EN_CO2 = { I: 550, II: 800, III: 1350 };
  /** Slovenian ventilation regulation: m³/h per person, m³/h per m², air changes per hour. */
  const SI_MIN = { person: 15, area: 1.5, ach: 0.5 };
  /** VDI 2089: water transfer coefficient β [m/h]. */
  const BETA = { covered: 0.7, unused: 7, private: 21, deep: 28, shallow: 40, wave: 50 };
  const POOLS = Object.keys(BETA);

  /**
   * Room types: people n, area a [m²], height hr [m], t [°C], rh; per person: gen CO₂ [l/h], ws sensible [W], wm moisture [g/h];
   * ow other sensible loads [W/m²]; ash: ASHRAE 62.1 [l/s per person, l/s per m²]; on: needs ticked at first.
   */
  const TYPES = {
    office: { n: 10, a: 100, hr: 3, gen: 20, ws: 75, wm: 80, ow: 35, ash: [2.5, 0.3], on: ['pb', 'co2', 'si', 'load'] },
    meeting: { n: 12, a: 30, hr: 3, gen: 20, ws: 70, wm: 65, ow: 35, ash: [2.5, 0.3], on: ['pb', 'co2', 'si', 'load'] },
    classroom: { n: 25, a: 60, hr: 3, gen: 20, ws: 70, wm: 65, ow: 35, ash: [5, 0.6], on: ['pb', 'co2', 'si', 'load'] },
    restaurant: { n: 50, a: 100, hr: 3, gen: 20, ws: 80, wm: 115, ow: 40, ash: [3.8, 0.9], on: ['pb', 'co2', 'si', 'load', 'moist'] },
    shop: { n: 20, a: 150, hr: 3.5, gen: 25, ws: 75, wm: 80, ow: 40, ash: [3.8, 0.6], on: ['pb', 'si', 'load'] },
    gym: { n: 20, a: 150, hr: 4, t: 21, gen: 60, ws: 200, wm: 400, ow: 25, ash: [10, 0.3], on: ['pb', 'co2', 'si', 'load', 'moist'] },
    home: { n: 4, a: 100, hr: 2.6, t: 22, gen: 18, ws: 70, wm: 60, ow: 25, ash: [2.5, 0.3], on: ['pb', 'si', 'ext'] },
    pool: { n: 40, a: 400, hr: 5, t: 30, gen: 25, ws: 0, wm: 0, ow: 0, ash: [0, 2.4], on: ['pool', 'pb', 'si'] },
    custom: { n: 10, a: 50, hr: 3, gen: 20, ws: 75, wm: 80, ow: 0, ash: [2.5, 0.3], on: ['pb'] },
  };
  /** Allowed range of every number (SI or the unit named above). */
  const LIMITS = {
    n: [0, 100000], a: [0.1, 1e6], hr: [0.5, 100], t: [-20, 60], rh: [0.01, 1], xr: [0.0005, 0.1],
    rp: [0, 1000], ra: [0, 1000], ppm: [50, 10000], gen: [0, 1000], ach: [0, 1000],
    ws: [0, 5000], ow: [-5000, 5000], ok: [-1e5, 1e5], dt: [0.5, 60], wm: [0, 5000], mw: [0, 100], xs: [0, 0.1],
    ext: [0, 1000], pa: [0, 1e5], tw: [0, 60], xo: [0, 0.1],
  };

  /** Rates of the chosen standard (own: unchanged). */
  function setRates(r) {
    if (r.std === 'EN') { r.rp = EN_P[r.cat]; r.ra = EN_A[r.emi][r.cat]; }
    if (r.std === 'ASHRAE') { [r.rp, r.ra] = TYPES[r.type].ash; }
    return r;
  }
  /** A room of a type with its typical values. */
  function preset(type) {
    const d = TYPES[type];
    const on = {};
    for (const k of NEEDS) on[k] = d.on.includes(k);
    return setRates({
      type, n: d.n, a: d.a, hr: d.hr, t: d.t || 24, rh: 0.5, xr: 0.0143, on,
      std: 'EN', cat: 'II', emi: 'low', rp: 7, ra: 0.7, ppm: 800, gen: d.gen, ach: 2, achKind: 'outdoor',
      ws: d.ws, ou: 'm2', ow: d.ow, ok: d.ow * d.a / 1000, dt: 8, wm: d.wm, mw: 0, xs: 0.007,
      ext: type === 'home' ? 100 / 3600 : 0, pk: 'deep', pa: 250, tw: 28, xo: 0.009, touched: {},
    });
  }
  /** A complete room from saved data of any kind. */
  function clean(s) {
    s = s && typeof s === 'object' ? s : {};
    const r = preset(Object.keys(TYPES).includes(s.type) ? s.type : 'office');
    for (const k of Object.keys(LIMITS)) if (inRange(k, s[k])) r[k] = s[k];
    const pick = (k, list) => { if (list.includes(s[k])) r[k] = s[k]; };
    pick('std', STDS); pick('cat', CATS); pick('emi', EMIS); pick('achKind', ['outdoor', 'supply']); pick('ou', ['m2', 'tot']); pick('pk', POOLS);
    if (s.on && typeof s.on === 'object') for (const k of NEEDS) if (typeof s.on[k] === 'boolean') r.on[k] = s.on[k];
    if (s.touched && typeof s.touched === 'object') for (const k of ['n', 'a', 'hr']) if (s.touched[k] === true) r.touched[k] = true;
    return r;
  }
  const inRange = (k, v) => typeof v === 'number' && isFinite(v) && v >= LIMITS[k][0] && v <= LIMITS[k][1];
  /** Another room type: its typical values, but the size and the people you typed stay. */
  function changeType(r, type) {
    const x = preset(type);
    for (const k of Object.keys(r.touched)) { x[k] = r[k]; x.touched[k] = true; }
    x.ok = x.ow * x.a / 1000;
    return x;
  }

  /** Water evaporating from a pool [kg/s] (VDI 2089): β·A·(p_water − p_air)/(R_D·T), T the mean of water and air. */
  function evaporation(kind, area, tw, t, W, p) {
    const pw = P.state(t, W, p).pw;
    return Math.max(0, BETA[kind] / 3600 * area * (P.pws(tw) - pw) / (461.5 * (273.15 + (tw + t) / 2)));
  }
  /** Humidity ratio wanted in the room (pool halls are given by x). */
  const roomW = (r, p) => (r.type === 'pool' ? r.xr : P.wFromRH(r.t, r.rh, p));

  /**
   * All needs of room r at pressure p [Pa]. Airflows in m³/s, at the state of the supply air. Returns
   *   needs   [{id, on, kind: 'outdoor' | 'supply' | 'extract', v, err}] of this room type (v NaN when off or not possible),
   *   supply, outdoor, share, bySupply, byOutdoor (ids of the needs that set them),
   *   qs [kW], mw [kg/s] loads of the room (people always count, the others when their need is ticked),
   *   evap [kg/s], m dry-air mass flow [kg/s], sup {t, W} supply air that gives the wanted room state (null: not possible).
   */
  function calculate(r, p) {
    const W = roomW(r, p), on = k => r.on[k] && (k !== 'pool' || r.type === 'pool');
    const room = { t: r.t, W };
    if (W > P.wsat(r.t, p) * (1 + 1e-9)) throw coded('errRnFog', 'The wanted room air is above saturation.');
    const evap = r.type === 'pool' ? evaporation(r.pk, r.pa, r.tw, r.t, W, p) : 0;
    const other = r.ou === 'm2' ? r.ow * r.a / 1000 : r.ok;
    const qs = r.n * r.ws / 1000 + (on('load') ? other : 0);
    const mw = r.n * r.wm / 3.6e6 + (on('moist') ? r.mw : 0) + (on('pool') ? evap : 0);
    const tSup = on('load') && qs ? r.t - Math.sign(qs) * r.dt : r.t;
    const vAt = x => P.specVolume(tSup, x, p);
    /** Volume flow that carries the moisture load M away with supply air of humidity ratio x. */
    const dry = (M, x) => {
      if (!M) return 0;
      if (!(W - x > 1e-5)) throw coded('errRnX', 'The supply air must be drier than the room.');
      return M / (W - x) * vAt(x);
    };
    const calc = {
      pool: () => dry(mw, r.xo),
      pb: () => (r.n * r.rp + r.a * r.ra) / 1000,
      co2: () => r.n * r.gen / 3.6e6 / (r.ppm * 1e-6),
      si: () => Math.max(SI_MIN.person * r.n, SI_MIN.area * r.a, SI_MIN.ach * r.a * r.hr) / 3600,
      ach: () => r.ach * r.a * r.hr / 3600,
      load: () => {
        if (!qs) return 0;
        let m = 0, x = W;
        for (let i = 0; i < 20; i++) { m = Math.abs(qs) / ((1.006 + 1.86 * (W + x) / 2) * r.dt); x = Math.max(0, W - mw / m); }
        return m * vAt(x);
      },
      moist: () => dry(mw, r.xs),
      ext: () => r.ext,
    };
    const kinds = { pool: 'outdoor', pb: 'outdoor', co2: 'outdoor', si: 'outdoor', ach: r.achKind, load: 'supply', moist: 'supply', ext: 'extract' };
    const out = { needs: [], supply: 0, outdoor: 0, bySupply: null, byOutdoor: null, qs, mw, evap, room, m: NaN, sup: null };
    for (const id of NEEDS) {
      if (id === 'pool' && r.type !== 'pool') continue;
      const nd = { id, on: on(id), kind: kinds[id], v: NaN, err: null };
      if (nd.on) {
        try { nd.v = calc[id](); } catch (e) { nd.err = e; }
        if (nd.v > out.supply) { out.supply = nd.v; out.bySupply = id; }
        // extract air leaves the building: outdoor air must replace it
        if (nd.kind !== 'supply' && nd.v > out.outdoor) { out.outdoor = nd.v; out.byOutdoor = id; }
      }
      out.needs.push(nd);
    }
    out.share = out.supply > 0 ? out.outdoor / out.supply : NaN;
    if (out.supply > 0) {
      // the supply air state and the mass flow depend on each other through the specific volume
      let s = { t: tSup, W };
      try {
        for (let i = 0; i < 50; i++) {
          out.m = out.supply / P.specVolume(s.t, s.W, p);
          s = P.roomState(room, { qs: -qs, mw: -mw }, out.m, p);
        }
        if (P.liquid(s.t, s.W, p) < 5e-6) out.sup = { t: s.t, W: s.W };
      } catch (e) { /* no supply air gives the wanted room state at this airflow */ }
      if (!out.sup) out.m = out.supply / P.specVolume(tSup, Math.min(W, P.wsat(tSup, p)), p);
    }
    return out;
  }

  /** Slovenian minimum: which of its three rules decides. */
  function siRule(r) {
    const v = [['person', SI_MIN.person * r.n], ['area', SI_MIN.area * r.a], ['ach', SI_MIN.ach * r.a * r.hr]];
    return v.reduce((a, b) => (b[1] > a[1] ? b : a))[0];
  }

  const api = { NEEDS, STDS, CATS, EMIS, POOLS, TYPES, LIMITS, EN_CO2, SI_MIN, BETA, preset, clean, inRange, changeType, setRates, evaporation, siRule, calculate };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.RoomNeeds = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
