/* Application state, UI wiring and persistence. */
(function () {
  'use strict';
  const P = window.Psychro;
  const Comfort = window.Comfort;
  const RN = window.RoomNeeds;
  const { QUANTITIES, PRESETS, Units } = window.PsyUnits;
  const Chart = window.PsyChart;
  const I18n = window.I18n;
  const tr = I18n.tr;
  const STORE_KEY = 'psychro-chart-v2';
  const OLD_KEY = 'psychro-chart-v1';   // saves of version 1.1 and older: read once, never written (kept as they were)
  const VERSION = '1.11.0';   // keep equal to "version" in package.json (checked by the tests)
  const $ = id => document.getElementById(id);

  /* ---------- state ----------
   * points: [{id, name, t, W, step?}]  (SI). Points made by a process step keep their recipe
 *         step = {from: point id, type, key, val (SI), rhMax} and are recalculated when the
 *         point they start from changes. Points without a step start a sequence.
   * seqs:   [{id, name, pts:[point ids in process order], flow:{val, kind, ref}}]
   *         flow.val in m³/s (kind 'vol') or kg/s dry air (kind 'mass'); ref = position in pts
   *         of the point at which a volume flow is converted to mass flow.
   * A point can belong to several sequences (e.g. the same outdoor air for summer and winter).
   */
  const newFlow = () => ({ val: 1000 / 3600, kind: 'vol', ref: 0 });
  const DEFAULTS = {
    lang: (navigator.language || '').toLowerCase().startsWith('sl') ? 'sl' : 'en',
    chart: 'hx',   // Mollier h–x diagram first (a saved choice is kept)
    units: Object.assign({}, PRESETS.SI),
    numFmt: 'de-DE',
    pMode: 'alt',
    altitude: 0,
    p: 101325,
    range: { tMin: -10, tMax: 50, Wmax: 0.030 },
    lines: {
      psy: { rh: true, enth: true, wb: true, vol: true, fog: false, scale: false, dir: false, cAsh: true, cDin: false, cEn: false },
      hx: { rh: true, enth: true, wb: false, vol: true, fog: true, scale: true, dir: true, cAsh: false, cDin: true, cEn: false },
    },
    points: [],
    seqs: [],
    nextId: 1,
    nextSeqId: 2,
    connect: true,
    clickAdd: false,   // off by default: a click on the chart while looking at it should not add a point
    enCat: 'II',
    printWhat: 'current',   // PDF printout: 'current' chart or 'both'
    printOrient: 'landscape',   // PDF printout: A4 'landscape' (one chart per page) or 'portrait'
    coilRhMax: 1,   // max. φ at the cooling coil outlet for new sequences (1 = ideal, saturated)
    mixUnit: 'm³/h',   // unit of the two air flows in the mixing form
    project: '',    // project name
    doc: { no: '', client: '', by: '', checked: '' },   // printout header: project no., client, prepared by, checked by
  };

  let S = load();

  /* printout header & footer: company data, kept in this browser for all projects (not part of a project or of undo) */
  const CO_KEY = 'psychro-company';
  const CO_FIELDS = ['name', 'address', 'contact', 'footer'];
  function cleanCompany(c) {
    const o = {};
    c = c && typeof c === 'object' ? c : {};
    for (const k of CO_FIELDS) o[k] = typeof c[k] === 'string' ? c[k].slice(0, 500) : '';
    // a logo is a small image stored as a data URL
    o.logo = typeof c.logo === 'string' && /^data:image\/(png|jpeg|gif|webp|svg\+xml);base64,/.test(c.logo) && c.logo.length < 300000 ? c.logo : '';
    return o;
  }
  let CO = (() => { try { return cleanCompany(JSON.parse(localStorage.getItem(CO_KEY) || '{}')); } catch (e) { return cleanCompany({}); } })();
  function saveCompany() {
    try { localStorage.setItem(CO_KEY, JSON.stringify(CO)); return true; } catch (e) { return false; }
  }
  const companyEmpty = c => !CO_FIELDS.some(k => c[k]) && !c.logo;
  let U = new Units(S.units);
  I18n.lang = S.lang;
  let mapping = null;

  function load() {
    try { return normalize(JSON.parse(localStorage.getItem(STORE_KEY) || localStorage.getItem(OLD_KEY) || 'null')); } catch (e) { return normalize(null); }
  }
  /** A complete, valid state from saved data (local storage or a project file), migrating older formats. */
  function normalize(s) {
    const d = JSON.parse(JSON.stringify(DEFAULTS));
    try {
      if (s && typeof s === 'object') {
        Object.assign(d, s);
        d.units = Object.assign({}, DEFAULTS.units, s.units);
        d.range = Object.assign({}, DEFAULTS.range, s.range);
        d.lines = { psy: Object.assign({}, DEFAULTS.lines.psy, s.lines && s.lines.psy), hx: Object.assign({}, DEFAULTS.lines.hx, s.lines && s.lines.hx) };
        d.points = Array.isArray(s.points) ? s.points.filter(q => q && isFinite(q.t) && isFinite(q.W)) : [];
        // give every point an id (older saves had none)
        let next = Math.max(0, ...d.points.map(q => (Number.isInteger(q.id) ? q.id : 0))) + 1;
        d.points.forEach(q => { if (!Number.isInteger(q.id)) q.id = next++; });
        d.nextId = Math.max(next, s.nextId || 0);
        const ids = new Set(d.points.map(q => q.id));
        // a mixture recipe needs both streams and a known flow unit, otherwise the point stays a fixed point
        d.points.forEach(q => {
          const x = q.mix;
          if (x && !(ids.has(x.a) && ids.has(x.b) && QUANTITIES.flow.units[x.unit] && x.va >= 0 && x.vb >= 0 && x.va + x.vb > 0)) delete q.mix;
          // heat recovery was a target of heating up to version 1.7: now it is a process of its own
          if (q.step && q.step.type === 'heat' && q.step.key === 'hrEff') q.step.type = 'hr';
        });
        if (Array.isArray(s.seqs) && s.seqs.length) {
          d.seqs = s.seqs.map(q => ({
            id: q.id, name: q.name || '',
            pts: Array.isArray(q.pts) ? q.pts.filter(id => ids.has(id)) : [],
            flow: Object.assign(newFlow(), q.flow),
            rhMax: validRh(q.rhMax) ? q.rhMax : firstCoolRh(d.points, q.pts, validRh(s.coilRhMax) ? s.coilRhMax : 1),
            egg: !!q.egg,
            // type of the sequence (colour of its lines): 'auto' = detected from its steps
            type: ['heat', 'cool', 'coolDehum', 'dehum', 'hum', 'heatHum', 'vent', 'other'].includes(q.type) ? q.type : 'auto',
          }));
        } else {
          // older save: all points formed one chain with one airflow
          d.seqs = [{ id: 1, name: '', pts: d.points.map(q => q.id), flow: Object.assign(newFlow(), s.flow),
            rhMax: firstCoolRh(d.points, d.points.map(q => q.id), validRh(s.coilRhMax) ? s.coilRhMax : 1) }];
        }
        d.nextSeqId = Math.max(s.nextSeqId || 0, ...d.seqs.map(q => q.id + 1));
        delete d.flow;
        delete d.activeSeq;
        // properties entered for a state: two different ones of t, φ, x, h, t_wb, t_dp
        const KEYS = ['t', 'RH', 'W', 'h', 'twb', 'tdp'];
        d.points.forEach(q => { if (!(Array.isArray(q.keys) && q.keys.length === 2 && q.keys.every(k => KEYS.includes(k)) && q.keys[0] !== q.keys[1])) delete q.keys; });
        restructure(d);
      }
    } catch (e) { /* ignore corrupt storage */ }
    // settings from a file can be anything: fall back to defaults where they are not valid
    const D = DEFAULTS, ok = (v, list) => list.includes(v);
    for (const q of Object.keys(D.units)) if (!(QUANTITIES[q] && QUANTITIES[q].units[d.units[q]])) d.units[q] = D.units[q];
    if (!ok(d.lang, ['en', 'sl'])) d.lang = D.lang;
    if (!ok(d.chart, ['psy', 'hx'])) d.chart = D.chart;
    if (!ok(d.pMode, ['alt', 'p'])) d.pMode = D.pMode;
    if (!ok(d.numFmt, ['de-DE', 'en-US'])) d.numFmt = D.numFmt;
    if (!ok(d.enCat, ['I', 'II', 'III'])) d.enCat = D.enCat;
    if (!ok(d.printWhat, ['current', 'both'])) d.printWhat = D.printWhat;
    if (!ok(d.printOrient, ['landscape', 'portrait'])) d.printOrient = D.printOrient;
    if (!(isFinite(d.altitude) && d.altitude > -500 && d.altitude < 11000)) d.altitude = D.altitude;
    if (!(isFinite(d.p) && d.p > 20000 && d.p < 200000)) d.p = D.p;
    const r = d.range;
    if (!(isFinite(r.tMin) && isFinite(r.tMax) && r.tMax - r.tMin >= 5 && isFinite(r.Wmax) && r.Wmax > 0)) d.range = Object.assign({}, D.range);
    d.project = typeof d.project === 'string' ? d.project.slice(0, 200) : '';
    const doc = s && typeof s === 'object' && s.doc && typeof s.doc === 'object' ? s.doc : {};
    d.doc = {};
    for (const k of Object.keys(D.doc)) d.doc[k] = typeof doc[k] === 'string' ? doc[k].slice(0, 200) : '';
    if (!validRh(d.coilRhMax)) d.coilRhMax = 1;
    if (!QUANTITIES.flow.units[d.mixUnit]) d.mixUnit = D.mixUnit;
    return d;
  }
  /** Max. φ at the coil outlet: a fraction in (0, 1]. */
  function validRh(v) { return typeof v === 'number' && v > 0 && v <= 1; }
  /** Older saves kept max. φ per cooling step: take the first one found in a sequence. */
  function firstCoolRh(points, ids, dflt) {
    for (const id of ids) {
      const pt = points.find(x => x.id === id);
      if (pt && pt.step && pt.step.type === 'cool' && validRh(pt.step.rhMax)) return pt.step.rhMax;
    }
    return dflt;
  }
  function save() {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(S)); } catch (e) { /* storage unavailable */ }
    track();
  }

  /* ---------- undo / redo (in memory, this session) ---------- */
  /* PATTERN: row-list – history is tracked in save(): every change of the state JSON (minus VIEW_KEYS) becomes an undo step. */
  // view preferences are not project changes: switching language or chart tab is not undone
  const VIEW_KEYS = { lang: 0, chart: 0, numFmt: 0, printWhat: 0, printOrient: 0 };
  const histKey = st => JSON.stringify(Object.assign({}, st, VIEW_KEYS));
  const hist = { undo: [], redo: [], last: null, restoring: false, max: 50 };
  /** Called on every save: remember the previous state when the project changed. */
  function track() {
    const k = histKey(S);
    if (hist.last === null || hist.restoring) { hist.last = k; updateUndoButtons(); return; }
    if (k === hist.last) return;
    hist.undo.push(hist.last);
    if (hist.undo.length > hist.max) hist.undo.shift();
    hist.redo = [];
    hist.last = k;
    updateUndoButtons();
  }
  function updateUndoButtons() {
    const u = document.getElementById('btn-undo'), r = document.getElementById('btn-redo');
    if (u) u.disabled = !hist.undo.length;
    if (r) r.disabled = !hist.redo.length;
  }
  /** Replace the project with a remembered state, keeping the view preferences. */
  function restoreState(k) {
    const keep = { lang: S.lang, chart: S.chart, numFmt: S.numFmt, printWhat: S.printWhat, printOrient: S.printOrient };
    hist.restoring = true;
    S = normalize(Object.assign(JSON.parse(k), keep));
    U = new Units(S.units);
    recalcAll();
    applyLanguage();
    refresh();
    hist.restoring = false;
  }
  function undo() {
    if (!hist.undo.length) return;
    const prev = hist.undo.pop();
    hist.redo.push(hist.last);
    restoreState(prev);
    msg('chart-msg', tr('msgUndone'), true);
  }
  function redo() {
    if (!hist.redo.length) return;
    const next = hist.redo.pop();
    hist.undo.push(hist.last);
    restoreState(next);
    msg('chart-msg', tr('msgRedone'), true);
  }
  const pressure = () => (S.pMode === 'alt' ? P.pressureFromAltitude(S.altitude) : S.p);

  /* ---------- number formatting / parsing ---------- */
  const fmtCache = {};
  function fmt(v, d) {
    if (!isFinite(v)) return '–';
    if (Math.abs(v) < 0.5 * Math.pow(10, -d)) v = 0;
    const key = S.numFmt + d;
    if (!fmtCache[key]) fmtCache[key] = new Intl.NumberFormat(S.numFmt, { minimumFractionDigits: d, maximumFractionDigits: d });
    return fmtCache[key].format(v);
  }
  /**
   * Reads a number in the chosen number format. Format 1.234,56: "1.234,5", "1234,5", "1.500" (= 1500) and also
   * "21.5" (a point that is not followed by groups of exactly three digits is read as a decimal point).
   * Format 1,234.56: "1,234.5", "1,500" (= 1500), "21.5" and also "21,5".
   */
  function parseNum(s) {
    s = String(s).trim().replace(/[\s\u00a0\u202f]/g, '');
    if (s === '') return NaN;
    const [group, dec] = S.numFmt === 'de-DE' ? ['.', ','] : [',', '.'];
    const grouped = group === '.' ? /^[-+]?[1-9]\d{0,2}(\.\d{3})+$/ : /^[-+]?[1-9]\d{0,2}(,\d{3})+$/;
    if (s.includes(dec) || grouped.test(s)) s = s.split(group).join('');   // drop thousands separators
    s = s.replace(',', '.');
    return /^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(s) ? parseFloat(s) : NaN;
  }

  /** Number for an input box: chosen decimal sign, no grouping, trailing zeros removed. */
  function fmtInput(v, d) {
    let s = (Math.abs(v) < 0.5 * Math.pow(10, -d) ? 0 : v).toFixed(d);
    if (s.includes('.')) s = s.replace(/0+$/, '').replace(/\.$/, '');
    return S.numFmt === 'de-DE' ? s.replace('.', ',') : s;
  }
  const errText = e => (e && e.code ? tr(e.code) : (e && e.message) || String(e));

  /* ---------- property metadata ---------- */
  const PROPS = {
    t: { lk: 'pT', q: 'temp' },
    RH: { lk: 'pRH', q: null },
    W: { lk: 'pW', q: 'hum' },
    h: { lk: 'pH', q: 'enth' },
    twb: { lk: 'pTwb', q: 'temp' },
    tdp: { lk: 'pTdp', q: 'temp' },
  };
  const QTY_KEY = { temp: 'qTemp', hum: 'qHum', enth: 'qEnth', vol: 'qVol', dens: 'qDens', press: 'qPress', len: 'qLen', power: 'qPower', water: 'qWater' };
  /** Targets each process step accepts. */
  const STEP_KEYS = { cool: ['t', 'W', 'RH', 'adpBf', 'adpT'], heat: ['t', 'RH'], hr: ['hrEff'], steam: ['W', 'RH'], adiabatic: ['t', 'W', 'RH'], fan: ['fanDp', 'fanDt'], room: ['roomQs'] };
  const STEP_HINT = { cool: 'hintCool', heat: 'hintHeat', hr: 'hintHr', steam: 'hintSteam', adiabatic: 'hintAdiabatic', fan: 'hintFan', room: 'hintRoom' };
  /** Unit of a fan's pressure rise (stored in Pa) – inches of water with the IP pressure units. */
  const dpUnit = () => (['psi', 'inHg'].includes(U.sym('press')) ? { sym: 'inH₂O', f: 1 / 249.089, d: 2 } : { sym: 'Pa', f: 1, d: 0 });
  /** Unit of a temperature difference (stored in K). */
  const dtUnit = () => ({ sym: U.sym('temp') === '°F' ? '°F' : 'K', f: U.toDelta('temp', 1), d: 1 });
  /** Targets used only in the process step form: coil model (bypass factor, or outlet t, with an ADP), heat recovery, fan, room. u: own unit. */
  const STEP_EXTRA = { adpBf: { lk: 'kAdpBf', q: null, frac: true }, adpT: { lk: 'kAdpT', q: 'temp' }, hrEff: { lk: 'kHrEff', q: null },
    fanDp: { lk: 'kFanDp', u: dpUnit }, fanDt: { lk: 'kFanDt', u: dtUnit }, roomQs: { lk: 'kRoomQs', q: 'power' } };
  const isAdpKey = k => k === 'adpBf' || k === 'adpT';
  const propDef = key => PROPS[key] || STEP_EXTRA[key];
  const unitOf = key => { const d = propDef(key); return d.u ? d.u().sym : d.q ? U.sym(d.q) : (d.frac ? '–' : '%'); };
  const toDisp = (key, si) => { const d = propDef(key); return d.u ? si * d.u().f : d.q ? U.to(d.q, si) : (d.frac ? si : si * 100); };
  const fromDisp = (key, v) => { const d = propDef(key); return d.u ? v / d.u().f : d.q ? U.from(d.q, v) : (d.frac ? v : v / 100); };
  const decOf = key => { const d = propDef(key); return d.u ? d.u().d : d.q ? U.decimals(d.q) : (d.frac ? 2 : 1); };

  const esc = s => String(s).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
  const escAttr = s => esc(s).replace(/"/g, '&quot;');

  /* ---------- points & sequences helpers ---------- */
  const isType = (pt, type) => !!pt.step && pt.step.type === type;
  const idxOf = id => S.points.findIndex(q => q.id === id);
  const name = i => S.points[i].name || String(i + 1);
  const nameById = id => name(idxOf(id));
  const seqById = id => S.seqs.find(q => q.id === id);
  const seqName = q => q.name || tr('seqDefault', { n: S.seqs.indexOf(q) + 1 });
  /** Types of a sequence and the colour of their process lines (contrast ≥ 3:1 on white, apart from the chart's own line colours). */
  const SEQ_TYPES = { heat: '#c62828', cool: '#0288d1', coolDehum: '#3949ab', dehum: '#00897b', hum: '#2e7d32', heatHum: '#e65100', vent: '#616161', other: '#8e24aa' };
  /** Type detected from the processes of a sequence (mixing, fan and room only count when there is nothing else). */
  function autoType(q) {
    const c = new Set();
    let mixing = false;
    for (let k = 1; k < q.pts.length; k++) {
      const a = S.points[idxOf(q.pts[k - 1])], b = S.points[idxOf(q.pts[k])];
      if (!a || !b) continue;
      if (b.mix || isType(b, 'fan') || isType(b, 'room')) { mixing = true; continue; }
      c.add(P.classify(a, b));
    }
    const has = (...k) => k.some(x => c.has(x));
    const H = has('heat', 'heatHum'), Hu = has('steam', 'adiabatic', 'heatHum', 'coolHum'), C = has('cool', 'coolHum', 'coolDehum');
    if (has('coolDehum', 'dehum')) return C ? 'coolDehum' : 'dehum';
    if (H && Hu) return 'heatHum';
    if (Hu) return 'hum';
    if (H && C) return 'other';
    if (H) return 'heat';
    if (C) return 'cool';
    return mixing ? 'vent' : 'other';
  }
  const seqType = q => (q.type && SEQ_TYPES[q.type] ? q.type : autoType(q));
  const seqTypeName = q => tr('st_' + seqType(q));
  const seqColor = q => SEQ_TYPES[seqType(q)];
  /** Line style: sequences of the same type are numbered 0, 1, 2 … (solid, dashed, dotted …). */
  const seqDash = q => { const t = seqType(q); return S.seqs.filter(x => !x.egg && seqType(x) === t).indexOf(q); };

  function newSeq(pts, rhMax) {
    const q = { id: S.nextSeqId++, name: '', pts: pts || [], flow: newFlow(), rhMax: validRh(rhMax) ? rhMax : S.coilRhMax };
    q.flow.kind = U.def('flow').kind;
    if (q.flow.kind === 'mass') q.flow.val = q.flow.val / 0.83;
    S.seqs.push(q);
    return q;
  }

  /** Line segments for the chart: consecutive points of every sequence. */
  function segments() {
    const out = [];
    for (const q of S.seqs.filter(x => !x.egg)) {
      const c = seqColor(q), dash = seqDash(q);
      for (let k = 1; k < q.pts.length; k++) {
        const a = idxOf(q.pts[k - 1]), b = idxOf(q.pts[k]);
        if (a < 0 || b < 0 || a === b) continue;
        // a cooling step is drawn under its sequence's max. φ, every other line under saturation
        const st = S.points[b].step;
        const own = st && st.type === 'cool' && st.from === q.pts[k - 1];
        const rhLim = own && !isAdpKey(st.key) ? seqRh(q) : 1;
        // a coil given by its ADP: draw the coil line on to the ADP
        const adp = own && isAdpKey(st.key) && isFinite(st.adp) ? { t: st.adp, W: P.wsat(st.adp, pressure()) } : null;
        // the line can be moved by the mouse, except the first one of a sequence (it starts at the free start point) and one that starts at a mixing point
        out.push({ a, b, color: c, rhLim, adp, seq: S.seqs.indexOf(q), dash, drag: k >= 2 && !S.points[a].mix });
      }
    }
    return out;
  }

  /** Dry-air mass flow of a sequence [kg/s], or NaN when it cannot be determined. */
  function massFlow(q) {
    const f = q.flow;
    if (!(f.val > 0)) return NaN;
    if (f.kind === 'mass') return f.val;
    const ref = S.points[idxOf(q.pts[Math.min(f.ref, q.pts.length - 1)])];
    if (!ref) return NaN;
    return f.val / P.specVolume(ref.t, ref.W, pressure());
  }

  /* ---------- render ---------- */
  /** Render options for a chart type ('psy' or 'hx'). */
  function chartOpts(type) {
    const lines = S.lines[type];
    return {
      type, p: pressure(),
      tMin: S.range.tMin, tMax: S.range.tMax, Wmax: S.range.Wmax,
      units: U, fmt, tr, lines, project: S.project,
      footer: `${tr('appTitle')} · ${tr('footVersion', { v: VERSION })} · ${tr('methodShort')}`,
      points: S.points, segments: segments(), connect: S.connect,
      seqLegend: S.seqs.filter(q => !q.egg).map(q => ({ seq: S.seqs.indexOf(q), name: `${seqName(q)} – ${seqTypeName(q)}`, color: seqColor(q), dash: seqDash(q) })),
      mixes: S.connect ? S.points.map((pt, m) => {
        if (!pt.mix) return null;
        const a = idxOf(pt.mix.a), b = idxOf(pt.mix.b), q = seqOfPoint(pt.id);
        return a < 0 || b < 0 ? null : { a, b, m, color: q ? seqColor(q) : '#555555' };
      }).filter(Boolean) : [],
      stones: S.seqs.filter(q => q.egg).map(q => q.pts.map(idxOf).filter(i => i >= 0)),
      comfort: Comfort.zones(pressure(), { ashrae: lines.cAsh, din: lines.cDin, en: lines.cEn }, S.enCat),
    };
  }
  function renderChart() {
    const svg = $('chart');
    mapping = Chart.render(svg, chartOpts(S.chart));
    svg.setAttribute('aria-label', tr(S.chart === 'hx' ? 'cHx' : 'cPsy'));
    svg.classList.toggle('click-add', S.clickAdd);
    kbShow();
  }

  function renderTables() {
    const p = pressure();
    const head = $('pts-table').tHead, body = $('pts-table').tBodies[0];
    const cols = [
      ['t', 't', 'temp'], ['φ', 'RH', null], ['x', 'W', 'hum'], ['h', 'h', 'enth'],
      ['t<sub>wb</sub>', 'twb', 'temp'], ['t<sub>dp</sub>', 'tdp', 'temp'], ['v', 'v', 'vol'], ['ρ', 'rho', 'dens'], ['p<sub>w</sub>', 'pw', 'press'],
    ];
    head.innerHTML = `<tr><th>#</th><th>${esc(tr('name'))}</th><th>${esc(tr('tblSeqCol'))}</th>` +
      cols.map(([n, , q]) => `<th>${n} [${q ? U.sym(q) : '%'}]</th>`).join('') + '</tr>';
    body.innerHTML = S.points.map((pt, i) => {
      if (pt.deco) return '';
      const s = P.state(pt.t, pt.W, p);
      const c = Chart.POINT_COLORS[i % Chart.POINT_COLORS.length];
      const q = seqOfPoint(pt.id);
      const cells = cols.map(([, k, qq]) => `<td>${qq ? fmt(U.to(qq, s[k]), U.decimals(qq)) : fmt(s.RH * 100, 1)}</td>`).join('');
      return `<tr data-idx="${i}"${ptErr.has(pt.id) ? ' class="stale"' : ''}><td><button type="button" class="small link" data-act="open" title="${escAttr(tr('openPt'))}" aria-label="${escAttr(tr('aOpenPt', { n: name(i) }))}">` +
        `<span class="swatch" style="background:${c}"></span>${esc(name(i))}</button></td>` +
        `<td>${ptErr.has(pt.id) ? `<span class="warn" title="${escAttr(ptErr.get(pt.id))}">⚠ ${esc(tr('notCalc'))}</span> ` : ''}${esc(pt.name || '')}${s.liq >= FOG_MIN ? ` <span class="fog-note">${esc(fogTxt(s))}</span>` : ''}</td>` +
        `<td>${q ? esc(seqName(q)) + (pt.aux ? ' – ' + esc(tr('mixStreamShort')) : '') : ''}</td>${cells}</tr>`;
    }).join('');
    $('no-points').hidden = S.points.some(pt => !pt.deco);
    renderResults();
  }

  /** Results under the chart: per sequence its air flow and the process table (read only; edited in the side list). */
  function renderResults() {
    $('seq-wrap').innerHTML = S.seqs.filter(q => !q.egg).map(q => {
      const m = massFlow(q);
      const info = [];
      if (q.flow.val > 0) info.push(`${tr('airflowTitle')} ${fmt(U.to('flow', q.flow.val), U.decimals('flow'))} ${U.sym('flow')}`);
      info.push(isFinite(m) ? tr('massFlowInfo', { m: fmt(m, 4), mh: fmt(m * 3600, 0) }) : tr('noFlowInfo'));
      info.push(`${tr('seqRhMax')} ${fmt(seqRh(q) * 100, 0)} %`);
      info.unshift(`${tr('seqTypeLbl')}: ${seqTypeName(q)}`);
      // the table can be wider than the box: the box scrolls and so must be reachable by keyboard
      return `<div class="seq-block" style="--seq:${seqColor(q)};--seq-style:${seqDash(q) > 0 ? 'dashed' : 'solid'}" role="region" tabindex="0" aria-label="${escAttr(seqName(q))}"><h2 class="seq-title">${esc(seqName(q))}</h2><p class="hint">${esc(info.join(' · '))}</p>` +
        (q.pts.length > 1 ? processTable(q, m) : `<p class="hint">${esc(tr('seqNoSteps'))}</p>`) + '</div>';
    }).join('');
  }

  /** Steps shown by their own name in the tables, not by what the air does (and never a cooling coil). */
  const isNamed = b => ['hr', 'fan', 'room'].some(x => isType(b, x));
  const procName = (a, b) => tr(isNamed(b) ? TYPE_LABEL[b.step.type] : 'k_' + P.classify(a, b));
  /** Does a → b have a coil ADP? Only a cooling & dehumidifying process that is not heat recovery, a room or mixing. */
  const isCoil = (a, b) => !b.mix && !isNamed(b) && P.classify(a, b) === 'coolDehum';
  /** ADP and bypass factor cells of a process a → b (only for cooling & dehumidifying). */
  function adpCells(a, b) {
    if (!isCoil(a, b)) return '<td></td><td></td>';
    const c = P.coilADP(a, b, pressure());
    if (!c) return `<td title="${escAttr(tr('adpNone'))}">–</td><td title="${escAttr(tr('adpNone'))}">–</td>`;
    return `<td>${fmt(U.to('temp', c.t), 1)}</td><td>${fmt(c.bf, 2)}</td>`;
  }
  function processTable(q, m) {
    const hasFlow = isFinite(m), p = pressure();
    const pu = U.sym('power'), pd = U.decimals('power');
    const pairs = [];
    for (let k = 1; k < q.pts.length; k++) pairs.push([S.points[idxOf(q.pts[k - 1])], S.points[idxOf(q.pts[k])]]);
    const hasCoil = pairs.some(([a, b]) => isCoil(a, b));
    let html = `<table><caption class="sr-only">${esc(tr('tblProcess', { s: seqName(q) }))}</caption><thead><tr><th>${esc(tr('process'))}</th><th>${esc(tr('kindCol'))}</th><th>Δt [${U.sym('temp')}]</th><th>Δx [${U.sym('hum')}]</th><th>Δh [${U.sym('enth')}]</th>` +
      `<th title="${escAttr(tr('shrTitle'))}">SHR</th><th title="${escAttr(tr('ratioTitle'))}">Δh/Δx [${U.sym('enth')}]</th>` +
      (hasCoil ? `<th title="${escAttr(tr('adpTitle'))}">ADP [${U.sym('temp')}]</th><th title="${escAttr(tr('bfTitle'))}">BF</th>` : '') +
      (hasFlow ? `<th title="${escAttr(tr('qTitle'))}">${esc(tr('qTot'))} [${pu}]</th><th>${esc(tr('qSens'))} [${pu}]</th>` +
        `<th>${esc(tr('qLat'))} [${pu}]</th><th title="${escAttr(tr('qTitle'))}">${esc(tr('water'))} [${U.sym('water')}]</th>` : '') + '</tr></thead><tbody>';
    const row = (label, kind, dt, dW, dh, dhs, cls, coil, noQ) => {
      const shr = Math.abs(dh) > 1e-9 ? dhs / dh : NaN;
      const ratio = Math.abs(dW) > 1e-9 ? dh / dW : NaN;
      let r = `<tr class="${cls || ''}"><td>${label}</td><td class="kind">${kind}</td>` +
        `<td>${fmt(U.toDelta('temp', dt), 1)}</td><td>${fmt(U.toDelta('hum', dW), U.decimals('hum'))}</td>` +
        `<td>${fmt(U.toDelta('enth', dh), U.decimals('enth'))}</td><td>${fmt(shr, 2)}</td>` +
        `<td>${isFinite(ratio) ? fmt(U.toDelta('enth', ratio), 0) : (Math.abs(dh) > 1e-9 ? (dh > 0 ? '+∞' : '−∞') : '–')}</td>` +
        (hasCoil ? coil || '<td></td><td></td>' : '');
      if (hasFlow && noQ) r += '<td>–</td><td>–</td><td>–</td><td>–</td>';
      else if (hasFlow) {
        const [qh, qs, qw] = cls === 'total' ? [qDh, qDhs, qDW] : [dh, dhs, dW];
        r += `<td>${fmt(U.to('power', m * qh), pd)}</td><td>${fmt(U.to('power', m * qs), pd)}</td>` +
          `<td>${fmt(U.to('power', m * (qh - qs)), pd)}</td><td>${fmt(U.to('water', m * qw), U.decimals('water'))}</td>`;
      }
      return r + '</tr>';
    };
    // mixing is adiabatic: no heat or water flow; the loads of a room are not a power of the unit: the totals of Q leave both out
    const hasRoom = pairs.some(([, b]) => isType(b, 'room'));
    let sDt = 0, sDW = 0, sDh = 0, sDhs = 0, n = 0, qDh = 0, qDhs = 0, qDW = 0;
    for (let k = 1; k < q.pts.length; k++) {
      const [a, b] = pairs[k - 1];
      const dt = b.t - a.t, dW = b.W - a.W;
      const dh = P.hTotal(b.t, b.W, p) - P.hTotal(a.t, a.W, p);
      const dhs = (1.006 + 1.86 * (a.W + b.W) / 2) * dt;
      const mixing = !!b.mix;
      sDt += dt; sDW += dW; sDh += dh; sDhs += dhs; n++;
      if (!mixing && !isType(b, 'room')) { qDh += dh; qDhs += dhs; qDW += dW; }
      const bad = ptErr.has(b.id) ? `<span class="warn" title="${escAttr(ptErr.get(b.id))}">⚠ </span>` : '';
      html += row(`${bad}${esc(nameById(q.pts[k - 1]))} → ${esc(nameById(q.pts[k]))}`, esc(mixing ? tr('btnMix') : procName(a, b)), dt, dW, dh, dhs, '',
        hasCoil && !mixing ? adpCells(a, b) : '', mixing);
    }
    if (n > 1) html += row(esc(tr('total')), '', sDt, sDW, sDh, sDhs, 'total');
    // the energy balance convention, visible on screen and in the printout
    return html + '</tbody></table>' + (hasFlow ? `<p class="hint q-note">${esc(tr('qNote') + (hasRoom && n > 1 ? ' ' + tr('qNoteRoom') : ''))}</p>` : '');
  }

  function refresh() {
    renderChart();
    renderTables();
    renderList();
    save();
  }

  /* ---------- language ---------- */
  function applyLanguage() {
    I18n.lang = S.lang;
    document.documentElement.lang = S.lang;
    updateTitle();
    I18n.apply(document);
    $('lang').value = S.lang;
    buildUnitSelects();
    syncControls();
    $('app-foot').textContent = `${tr('appTitle')} · ${tr('footVersion', { v: VERSION })} · ${tr('lblMethod')}: ${tr('method')}`;
  }

  function updateTitle() {
    document.title = (S.project ? S.project + ' – ' : '') + tr('appTitle') + ' · h-x';
  }

  /* ---------- project: name, export, import ---------- */
  /** File name base from the project name (letters, digits, - and _ only). */
  function fileSlug(dflt) {
    const s = (S.project || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '');
    return s || dflt;
  }
  const PROJECT_APP = 'psychrometric-chart';
  function exportProject() {
    // the company data goes along, so the printout header can be restored on another computer
    const data = { app: PROJECT_APP, format: 2, saved: new Date().toISOString(), project: S, company: CO };
    download(new Blob([JSON.stringify(data, null, 1)], { type: 'application/json' }), fileSlug('psychrometric-project') + '.json');
    msg('proj-msg', tr('projExported'), true);
  }
  /** Replace the current project with the one in a project file (text). Language stays as chosen. */
  function importProject(text, fileName) {
    let src, co = null;
    try {
      const data = JSON.parse(text);
      if (data && data.app === PROJECT_APP && data.company) co = cleanCompany(data.company);
      src = data && data.app === PROJECT_APP ? data.project : data;
      if (!src || typeof src !== 'object' || !Array.isArray(src.points)) throw new Error('format');
    } catch (e) { msg('proj-msg', tr('projBadFile', { f: fileName })); return; }
    const lang = S.lang;
    S = normalize(src);
    S.lang = lang;
    if (!S.project) S.project = fileName.replace(/\.json$/i, '');
    // company data of the file only when this browser has none yet (never replaces your own)
    if (co && !companyEmpty(co) && companyEmpty(CO)) { CO = co; saveCompany(); }
    U = new Units(S.units);
    S.seqs.forEach(q => { q.flow.kind = U.def('flow').kind; });
    recalcAll();
    open.clear();
    applyLanguage();
    refresh();
    msg('proj-msg', tr('projImported', { n: S.points.length, s: S.seqs.length }), true);
  }

  /* ---------- print / PDF ---------- */
  const today = () => { const d = new Date(); return `${String(d.getDate()).padStart(2, '0')}.${String(d.getMonth() + 1).padStart(2, '0')}.${d.getFullYear()}`; };
  /** Build the print-only view: header, chart(s), point table and process tables. */
  function buildPrintView() {
    const p = pressure();
    const pTxt = `p = ${fmt(U.to('press', p), U.decimals('press'))} ${U.sym('press')}` +
      (S.pMode === 'alt' ? ` (${tr('altitude')} ${fmt(U.to('len', S.altitude), 0)} ${U.sym('len')})` : '');
    const types = S.printWhat === 'both' ? ['hx', 'psy'] : [S.chart];
    // paper orientation: an @page rule after the style sheet (also used when printing with Ctrl+P)
    let ps = $('page-style');
    if (!ps) { ps = document.createElement('style'); ps.id = 'page-style'; document.head.appendChild(ps); }
    // footer on every page (page margin boxes): free text, project, page number and date
    const css = v => '"' + String(v).replace(/[\\"]/g, '\\$&').replace(/[\r\n]+/g, ' ') + '"';
    const projTxt = [S.project, S.doc.no].filter(Boolean).join(' · ');
    const box = 'font: 8pt Arial, Helvetica, sans-serif; color: #444;';
    ps.textContent = `@page { size: A4 ${S.printOrient}; margin: 15mm 15mm 18mm;` +
      ` @bottom-left { content: ${css(CO.footer)}; ${box} text-align: left; vertical-align: middle; }` +
      ` @bottom-center { content: ${css(projTxt)}; ${box} vertical-align: middle; }` +
      ` @bottom-right { content: ${css(tr('pageOf', { d: today() }))} counter(page) " / " counter(pages); ${box} text-align: right; vertical-align: middle; } }`;
    const hasCo = !!(CO.name || CO.address || CO.contact || CO.logo);
    $('print-view').classList.toggle('pv-portrait', S.printOrient === 'portrait');
    $('print-view').classList.toggle('pv-has-co', hasCo);
    const ml = t => esc(t).replace(/\n/g, '<br>');
    const kv = [['docNo', S.doc.no], ['docClient', S.doc.client], ['docBy', S.doc.by], ['docChecked', S.doc.checked], ['printDate', today()]]
      .filter(([, v]) => v).map(([k, v]) => `<tr><th>${esc(tr(k))}</th><td>${esc(v)}</td></tr>`).join('');
    let html = '<div class="pv-head">' +
      (hasCo ? `<div class="pv-co">${CO.logo ? `<img class="pv-logo" src="${escAttr(CO.logo)}" alt="">` : ''}<div>` +
        (CO.name ? `<div class="pv-coname">${esc(CO.name)}</div>` : '') + (CO.address ? `<div>${ml(CO.address)}</div>` : '') +
        (CO.contact ? `<div>${ml(CO.contact)}</div>` : '') + '</div></div>' : '') +
      `<div class="pv-proj"><h1>${esc(S.project || tr('appTitle'))}</h1><table class="pv-kv">${kv}</table></div>` +
      `<div class="pv-meta">${esc(pTxt)} · ${esc(tr('lblMethod'))}: ${esc(tr('method'))} · ${esc(tr('lblVersion'))}: ${VERSION}</div></div>`;
    types.forEach((type, k) => {
      html += `<div class="pv-chart${k ? ' pv-break' : ''}"><svg id="pv-${type}" xmlns="http://www.w3.org/2000/svg"></svg></div>`;
    });
    // points
    const cols = [['t', 't', 'temp'], ['φ', 'RH', null], ['x', 'W', 'hum'], ['h', 'h', 'enth'],
      ['t<sub>wb</sub>', 'twb', 'temp'], ['t<sub>dp</sub>', 'tdp', 'temp'], ['v', 'v', 'vol'], ['ρ', 'rho', 'dens']];
    if (S.points.length) {
      html += `<h2 class="pv-break">${esc(tr('printPoints'))}</h2><table><thead><tr><th>#</th><th>${esc(tr('name'))}</th>` +
        cols.map(([n, , q]) => `<th>${n} [${q ? U.sym(q) : '%'}]</th>`).join('') + '</tr></thead><tbody>' +
        S.points.map((pt, i) => {
          const st = P.state(pt.t, pt.W, p);
          return `<tr><td>${i + 1}</td><td>${esc(pt.name || '')}${st.liq >= FOG_MIN ? ` (${esc(fogTxt(st))})` : ''}</td>` +
            cols.map(([, k, q]) => `<td>${q ? fmt(U.to(q, st[k]), U.decimals(q)) : fmt(st.RH * 100, 1)}</td>`).join('') + '</tr>';
        }).join('') + '</tbody></table>';
    }
    // sequences
    for (const q of S.seqs) {
      if (q.egg || q.pts.length < 2) continue;
      const m = massFlow(q);
      const info = [`${tr('printChain')}: ${q.pts.map(nameById).join(' → ')}`];
      if (q.flow.val > 0) info.push(`${tr('airflowTitle')} ${fmt(U.to('flow', q.flow.val), U.decimals('flow'))} ${U.sym('flow')}`);
      if (isFinite(m)) info.push(tr('massFlowInfo', { m: fmt(m, 4), mh: fmt(m * 3600, 0) }));
      info.push(`${tr('seqRhMax')} ${fmt(seqRh(q) * 100, 0)} %`);
      info.unshift(`${tr('seqTypeLbl')}: ${seqTypeName(q)}`);
      html += `<div class="pv-seq"><h2>${esc(seqName(q))}</h2><p>${esc(info.join(' · '))}</p>${processTable(q, m)}</div>`;
    }
    $('print-view').innerHTML = html;
    for (const type of types) {
      const svg = $('pv-' + type);
      Chart.render(svg, Object.assign(chartOpts(type), { idPrefix: 'pv-' }));
      svg.setAttribute('viewBox', `0 0 ${Chart.VW} ${Chart.VH}`);
    }
  }
  function printView() {
    buildPrintView();
    window.print();
  }
  /* PDF file directly (no print dialog): the libraries are loaded on the first use only */
  const PDF_LIBS = ['vendor/jspdf.umd.min.js', 'vendor/svg2pdf.umd.min.js', 'vendor/jspdf.plugin.autotable.min.js', 'vendor/pdf-fonts.js', 'pdf.js'];
  let pdfLibs = null;
  function loadPdfLibs() {
    if (!pdfLibs) {
      pdfLibs = PDF_LIBS.reduce((pr, f) => pr.then(() => new Promise((res, rej) => {
        const s = document.createElement('script');
        s.src = `js/${f}?v=${VERSION}`;
        s.onload = res;
        s.onerror = () => rej(new Error(f));
        document.head.appendChild(s);
      })), Promise.resolve()).catch(e => { pdfLibs = null; throw e; });
    }
    return pdfLibs;
  }
  async function exportPdf() {
    const btn = $('btn-pdf');
    if (btn.disabled) return;
    btn.disabled = true;
    btn.textContent = tr('pdfBusy');
    try {
      await loadPdfLibs();
      buildPrintView();
      await PdfExport.create({
        view: $('print-view'), orient: S.printOrient,
        title: S.project || tr('appTitle'), author: CO.name || tr('appTitle'),
        footer: { left: CO.footer, center: [S.project, S.doc.no].filter(Boolean).join(' · '), right: tr('pageOf', { d: today() }) },
        fileName: fileSlug('psychrometric-chart') + '.pdf',
      });
    } catch (e) {
      alert(tr('pdfErr', { e: e && e.message ? e.message : String(e) }));
    } finally {
      $('print-view').innerHTML = '';
      btn.disabled = false;
      btn.textContent = tr('pdfBtn');
    }
  }

  /* ---------- controls: units ---------- */
  function buildUnitSelects() {
    $('unit-selects').innerHTML = Object.entries(QUANTITIES).filter(([q]) => q !== 'flow').map(([q, def]) =>
      `<div class="unit-row"><span>${esc(tr(QTY_KEY[q]))}</span><select data-q="${q}" aria-label="${escAttr(tr('aUnit', { q: tr(QTY_KEY[q]) }))}">` +
      Object.keys(def.units).map(u => `<option${u === S.units[q] ? ' selected' : ''}>${u}</option>`).join('') +
      '</select></div>').join('');
  }

  function changeUnits(newSel) {
    S.units = Object.assign({}, S.units, newSel);
    U = new Units(S.units);
    const newKind = U.def('flow').kind;
    for (const q of S.seqs) {
      if (q.flow.kind !== newKind && q.flow.val > 0) {
        // convert volume ↔ mass flow at the reference point (or a typical 0,83 m³/kg)
        const ref = S.points[idxOf(q.pts[Math.min(q.flow.ref, q.pts.length - 1)])];
        const v = ref ? P.specVolume(ref.t, ref.W, pressure()) : 0.83;
        q.flow.val = newKind === 'mass' ? q.flow.val / v : q.flow.val * v;
      }
      q.flow.kind = newKind;
    }
    buildUnitSelects();
    syncControls();
    refresh();
  }

  let projMsgTimer = 0;
  /** Fields that a message of each section is about (marked invalid when it is an error). */
  const MSG_FIELDS = {
    'p-msg': ['p-val'], 'range-msg': ['r-tmin', 'r-tmax', 'r-wmax'],
  };
  const NO_FOCUS = { 'p-msg': 1, 'range-msg': 1 };   // these fire on "change" (leaving the field): never pull focus back
  /** aria-describedby of a field: an error message id (or none) plus the field's own description (data-desc). */
  function describedBy(el, msgId) {
    const v = [msgId, el.dataset.desc].filter(Boolean).join(' ');
    if (v) el.setAttribute('aria-describedby', v); else el.removeAttribute('aria-describedby');
  }
  function setInvalid(id, on) {
    const fields = (MSG_FIELDS[id] || []).map($).filter(el => el && !el.closest('[hidden]'));
    fields.forEach(el => { el.removeAttribute('aria-invalid'); describedBy(el, ''); });
    if (!on) return;
    // mark the fields whose text is not a number; if all are numbers, the problem is the combination: mark all
    let bad = fields.filter(el => !isFinite(parseNum(el.value)));
    if (!bad.length) bad = fields;
    bad.forEach(el => { el.setAttribute('aria-invalid', 'true'); describedBy(el, id); });
    if (!NO_FOCUS[id] && bad.length && !isFinite(parseNum(bad[0].value))) bad[0].focus({ preventScroll: true });   // only when the cause is clearly this field
  }
  /** Show a message. Announcements go to two fixed regions: errors to the alert region, the rest politely. */
  function msg(id, text, ok) {
    const el = $(id);
    el.textContent = text || '';
    el.classList.toggle('ok', !!ok);
    setInvalid(id, !!text && !ok);
    if (text && ok) $('sr-alert').textContent = '';   // no stale error text left for screen reader users to find
    if (text) {
      const region = $(ok ? 'sr-status' : 'sr-alert');
      region.textContent = '';
      setTimeout(() => { region.textContent = text; }, 50);   // clear first so that the same text is announced again
    }
    if (id === 'proj-msg') { clearTimeout(projMsgTimer); projMsgTimer = setTimeout(() => { el.textContent = ''; }, 6000); }
  }

  /* ---------- points, sequences and steps ----------
   * Every point belongs to one sequence. A sequence starts with a state (its start point); each further point is a
   * process step from the point before it (pt.step), a mixing step with a second air stream (pt.mix), or a fixed state
   * (neither). The second stream of a mixing step is a point of another sequence or the step's own point (pt.aux = id
   * of the mixing point). Start and fixed points remember which two properties were entered (pt.keys).
   */
  const ptById = id => S.points[idxOf(id)];
  /** Add a point (the caller puts it into a sequence). */
  function addPoint(t, W, nm) {
    const pt = { id: S.nextId++, name: nm || '', t, W };
    S.points.push(pt);
    return pt;
  }
  /** Kind of a point in its sequence: its process type, 'mix', or 'state' (start point or fixed state). */
  const kindOf = pt => (pt.mix ? 'mix' : pt.step ? pt.step.type : 'state');
  /** The mixing point a point belongs to as its own second stream, or null. */
  const auxOwner = pt => (pt && pt.aux ? ptById(pt.aux) || null : null);
  /** The own second stream of a mixing point, or null. */
  const ownAux = pt => { const b = pt && pt.mix ? ptById(pt.mix.b) : null; return b && b.aux === pt.id ? b : null; };

  /* ---------- structure (works on any state object, also while loading) ---------- */
  /** Points in sequence order (a mixing step's own stream just before it), menhir stones last; unused points are dropped. */
  function orderPoints(st) {
    const byId = new Map(st.points.map(p => [p.id, p]));
    const out = [], seen = new Set();
    const push = p => { if (p && !seen.has(p.id)) { seen.add(p.id); out.push(p); } };
    for (const q of st.seqs) {
      if (q.egg) continue;
      for (const id of q.pts) {
        const p = byId.get(id);
        if (p && p.mix) { const b = byId.get(p.mix.b); if (b && b.aux === p.id) push(b); }
        push(p);
      }
    }
    for (const q of st.seqs) if (q.egg) q.pts.forEach(id => push(byId.get(id)));
    st.points = out;
  }
  /** Each step starts at the point before it; a start point has no recipe. */
  function relink(st) {
    const byId = new Map(st.points.map(p => [p.id, p]));
    for (const q of st.seqs) {
      if (q.egg) continue;
      q.pts.forEach((id, k) => {
        const p = byId.get(id);
        if (!p) return;
        if (!k) { delete p.step; delete p.mix; return; }
        if (p.step) p.step.from = q.pts[k - 1];
        if (p.mix) p.mix.a = q.pts[k - 1];
      });
    }
  }
  /**
   * Make saved data fit the sequence rows (also older saves): a point used by several sequences is copied, a step that
   * did not start at the point before it becomes a fixed state, a mixture that started a sequence starts at a copy of its
   * first stream, a second stream that is in no sequence becomes the mixing step's own point, and any other point that is
   * in no sequence gets a sequence of its own. Coordinates are always kept.
   */
  function restructure(d) {
    const byId = new Map(d.points.map(p => [p.id, p]));
    const out = [], taken = new Set(), auxTaken = new Set(), seqs = [];
    let next = d.nextId;
    const copy = src => { const c = JSON.parse(JSON.stringify(src)); c.id = next++; return c; };
    for (const q of d.seqs) {
      if (q.egg) {   // menhir: its decorative points only
        q.pts = q.pts.filter(id => byId.has(id) && byId.get(id).deco);
        q.pts.forEach(id => { if (!taken.has(id)) { taken.add(id); out.push(byId.get(id)); } });
        if (q.pts.length) seqs.push(q);
        continue;
      }
      const pts = [];
      let prev = null;   // saved id of the point before
      for (const id of q.pts) {
        const src = byId.get(id);
        if (!src || src.aux || src.deco) continue;
        const m = src.mix;
        if (!pts.length && m && byId.has(m.a) && m.a !== id) {
          const s = copy(byId.get(m.a));
          delete s.step; delete s.mix; delete s.aux; delete s.keys;
          s.name = '';
          out.push(s); pts.push(s.id); prev = m.a;
        }
        const p = taken.has(id) ? copy(src) : src;
        taken.add(id);
        delete p.aux;
        if (pts.length) {
          if (p.step && p.step.from !== prev) delete p.step;
          if (p.mix) {
            const x = p.mix;
            if (x.b === prev && x.a !== prev) Object.assign(x, { a: x.b, b: x.a, va: x.vb, vb: x.va });
            if (x.a !== prev || x.b === id) delete p.mix; else delete p.step;
          }
        }
        out.push(p); pts.push(p.id);
        prev = id;
      }
      q.pts = pts;
      if (pts.length) seqs.push(q);
    }
    for (const p of out.slice()) {
      if (!p.mix) continue;
      const b = byId.get(p.mix.b);
      if (!b || b.deco) { delete p.mix; continue; }
      if (taken.has(b.id)) continue;   // a point of a sequence
      const a = auxTaken.has(b.id) ? copy(b) : b;
      auxTaken.add(b.id);
      delete a.step; delete a.mix;
      a.aux = p.id;
      p.mix.b = a.id;
      out.push(a);
    }
    const rh = validRh(d.coilRhMax) ? d.coilRhMax : 1;
    for (const p of d.points) {
      if (taken.has(p.id) || auxTaken.has(p.id) || p.deco) continue;
      delete p.step; delete p.mix; delete p.aux;
      out.push(p);
      seqs.push({ id: d.nextSeqId++, name: '', pts: [p.id], flow: newFlow(), rhMax: rh });
    }
    d.points = out;
    d.seqs = seqs;
    d.nextId = next;
    relink(d);
    orderPoints(d);
  }

  /* ---------- mixing ---------- */
  /** Dry-air mass flow [kg/s] of a mixing stream: a value in `unit`; volume flows are converted at the stream's state. */
  function mixMass(pt, val, unit) {
    const u = QUANTITIES.flow.units[unit];
    const si = val / u.f;   // m³/s or kg/s
    return u.kind === 'vol' ? si / P.specVolume(pt.t, pt.W, pressure()) : si;
  }
  /** The value in `unit` of a dry-air mass flow m [kg/s] of a stream (inverse of mixMass). */
  function mixVal(pt, m, unit) {
    const u = QUANTITIES.flow.units[unit];
    return (u.kind === 'vol' ? m * P.specVolume(pt.t, pt.W, pressure()) : m) * u.f;
  }
  /** Mixture of a recipe {a, b (point ids), va, vb, unit}: {t, W, h, fog}, or null when a stream is missing. */
  function mixResult(mx) {
    const A = S.points[idxOf(mx.a)], B = S.points[idxOf(mx.b)];
    if (!A || !B) return null;
    return P.mix(A, B, mixMass(A, mx.va, mx.unit), mixMass(B, mx.vb, mx.unit), pressure());
  }

  /* ---------- recalculation ---------- */
  const codeErr = code => Object.assign(new Error(code), { code });
  /** Steps that cannot be calculated: point id → error text. Such a point keeps its last state. */
  const ptErr = new Map();
  /** The sequence a point belongs to (an own mixing stream: the sequence of its mixing step). */
  const seqOfPoint = id => { const o = auxOwner(ptById(id)); const k = o ? o.id : id; return S.seqs.find(q => q.pts.includes(k)); };
  /** Max. φ for the cooling steps of sequence q (no sequence → the default). */
  const seqRh = q => (q && validRh(q.rhMax) ? q.rhMax : S.coilRhMax);
  /** New state of a step or mixing point from the point before it in sequence q. Throws coded errors. */
  function calcPoint(pt, prev, q) {
    if (pt.mix) {
      const r = mixResult(pt.mix);
      if (!r) throw codeErr('errNumbers');
      return r;
    }
    const st = pt.step;
    if (!isFinite(st.val)) throw codeErr('errNumbers');
    return P.processStep(st.type, prev, st.key, st.val, pressure(), Object.assign({ rhMax: seqRh(q), adp: st.adp, tRef: st.tRef, eta: st.eta },
      st.type === 'hr' ? hrOpts(st, q) : {}, st.type === 'room' ? Object.assign(roomLoad(st), { m: massFlow(q) }) : {}));
  }
  /* ---------- room: loads, and the supply air or airflow for a wanted room state ---------- */
  /** Loads of a room step: qs [kW] with ql [kW] or mw [kg/s]. */
  const roomLoad = st => (st.lkind === 'water' ? { qs: st.val, mw: st.lat } : { qs: st.val, ql: st.lat });
  /** Airflow of sequence q (SI, in its own kind: volume at the reference point, or dry-air mass) for the mass flow m. */
  function flowFor(q, m, pt, room) {
    if (U.def('flow').kind === 'mass') return m;
    const ref = ptById(q.pts[Math.min(q.flow.ref, q.pts.length - 1)]), s = ref === pt ? room : ref;
    return m * P.specVolume(s.t, s.W, pressure());
  }
  /** For the wanted room state of a room step after point prev: sup = supply air needed at the airflow of q; m, flow, room = airflow needed with the present supply air (null: not possible). */
  function roomNeeds(pt, prev, q) {
    const st = pt.step, L = roomLoad(st), p = pressure(), r = { sup: null, m: NaN };
    if (!isFinite(st.tRoom)) return r;
    if (validRh(st.rhRoom)) {
      try {
        const neg = { qs: -L.qs, ql: -L.ql, mw: -L.mw };
        const s = P.roomState({ t: st.tRoom, W: P.wFromRH(st.tRoom, st.rhRoom, p) }, neg, massFlow(q), p);
        if (P.liquid(s.t, s.W, p) < FOG_MIN) r.sup = s;
      } catch (e) { /* not possible */ }
    }
    try {
      const m = P.roomFlow(prev, st.tRoom, L);
      r.room = P.roomState(prev, L, m, p);
      r.m = m;
      r.flow = flowFor(q, m, pt, r.room);
    } catch (e) { /* not possible */ }
    return r;
  }
  /** Take the airflow needed for the wanted room temperature as the airflow of the sequence. */
  function useRoomFlow(pt, q) {
    const prev = ptById(q.pts[q.pts.indexOf(pt.id) - 1]);
    // the supply air and the reference point can depend on the airflow (heat recovery, room): a few rounds
    for (let i = 0; i < 8; i++) {
      const r = roomNeeds(pt, prev, q);
      if (!isFinite(r.m)) return;
      const d = U.decimals('flow'), v = +U.to('flow', r.flow).toFixed(d);
      q.flow.kind = U.def('flow').kind;
      q.flow.val = v > 0 ? U.from('flow', v) : r.flow;
      recalcAll();
    }
  }
  /** Text of the row: room SHR, supply air and airflow needed for the wanted room state. */
  function roomText(pt, prev, q) {
    const st = pt.step, r = roomNeeds(pt, prev, q), p = pressure(), out = [];
    const T = t => `${fmt(U.to('temp', t), 1)} ${U.sym('temp')}`, X = W => `${fmt(U.to('hum', W), U.decimals('hum'))} ${U.sym('hum')}`;
    const F = s => fmt(P.state(s.t, s.W, p).RH * 100, 0);
    if (!isFinite(st.tRoom)) return { text: tr('roomNoWish'), can: false };
    const m = massFlow(q);
    if (isFinite(m) && validRh(st.rhRoom)) {
      out.push(r.sup ? tr('roomSupply', { t: T(r.sup.t), f: F(r.sup), x: X(r.sup.W) }) : tr('roomSupplyNo'));
    }
    if (!isFinite(r.m) && Math.abs(st.val) < 1e-9 && Math.abs(prev.t - st.tRoom) < 0.05) return { text: out.join(' '), can: false };   // no sensible load: t is right at any airflow
    out.push(isFinite(r.m) ? tr('roomFlow', { r: T(st.tRoom), v: `${fmt(U.to('flow', r.flow), U.decimals('flow'))} ${U.sym('flow')}`, f: F(r.room) })
      : tr('roomFlowNo', { r: T(st.tRoom) }));
    return { text: out.join(' '), can: isFinite(r.m) };
  }
  /** Fan: temperature rise, power taken up and specific fan power. */
  function fanText(pt, prev, q) {
    const st = pt.step, m = massFlow(q), u = dtUnit(), p = pressure();
    if (ptErr.has(pt.id)) return '';
    let s = tr('fanRise', { t: `${fmt((pt.t - prev.t) * u.f, 2)} ${u.sym}` });
    if (isFinite(m)) { const w = m * (P.hTotal(pt.t, pt.W, p) - P.hTotal(prev.t, prev.W, p)); s += ' ' + tr('fanPower', { w: `${fmt(U.to('power', w), U.decimals('power'))} ${U.sym('power')}` }); }
    if (st.key === 'fanDp') s += ' ' + tr('fanSfp', { w: fmt(st.val / st.eta, 0) });
    return s;
  }
  /* ---------- heat recovery: the other air stream (extract air) and the airflows ---------- */
  const HR_HX = ['counter', 'cross', 'wheel'];
  /** Extract air state of a heat recovery step {t, W}. */
  const hrOther = st => ({ t: st.tRef, W: P.wFromRH(st.tRef, isFinite(st.rhRef) ? st.rhRef : 0.4, pressure()) });
  /** Dry-air mass flow of the extract air [kg/s], or NaN when not given (then it equals the supply). */
  function hrExtractMass(st) {
    if (!(st.eFlow > 0)) return NaN;
    const o = hrOther(st);
    return st.eKind === 'mass' ? st.eFlow : st.eFlow / P.specVolume(o.t, o.W, pressure());
  }
  /** Options of P.heatRecovery for a step of sequence q. Throws when unequal flows cannot be used. */
  function hrOpts(st, q) {
    const mE = hrExtractMass(st), mS = massFlow(q);
    if (st.basis === 'equal' && isFinite(mE) && !isFinite(mS)) throw codeErr('errHrFlow');
    return { xRef: hrOther(st).W, etaX: st.etaX || 0, basis: st.basis || 'real', hx: HR_HX.includes(st.hx) ? st.hx : 'cross', mS, mE };
  }
  /** Liquid water [kg/kg] from which a state is shown as fog (smaller amounts are rounding at the saturation curve). */
  const FOG_MIN = 5e-6;
  /** Note for a fog state: its liquid water. */
  const fogTxt = s => tr('fogNote', { w: fmt(U.to('hum', s.liq), U.decimals('hum')) + ' ' + U.sym('hum') });
  /** Condensate of a heat recovery stream: as a water flow with the dry-air mass flow m [kg/s], else per kg of dry air. */
  const hrWater = (c, m) => isFinite(m) ? fmt(U.to('water', c * m), U.decimals('water')) + ' ' + U.sym('water')
    : fmt(U.to('hum', c), U.decimals('hum')) + ' ' + U.sym('hum');
  /** Efficiencies at the real airflows and the leaving extract air of a heat recovery step from point prev (or null). */
  function hrInfo(pt, prev, q) {
    try {
      const st = pt.step, o = hrOpts(st, q);
      return Object.assign(P.heatRecovery(prev, st.val, hrOther(st), pressure(), o), { o });
    } catch (e) { return null; }
  }
  /**
   * Recalculate every step and mixing point. Returns warnings. Repeated while something still changes: mixtures with other
   * sequences, and loops (room air returned to a mixing step of its own sequence), which settle in the balanced state.
   */
  function recalcAll() {
    const MAX = 400;
    for (let pass = 0; pass <= MAX; pass++) {
      let changed = false;
      ptErr.clear();
      for (const q of S.seqs) {
        if (q.egg) continue;
        for (let k = 1; k < q.pts.length; k++) {
          const pt = ptById(q.pts[k]), prev = ptById(q.pts[k - 1]);
          if (!pt || !prev || !(pt.step || pt.mix)) continue;
          try {
            const r = calcPoint(pt, prev, q);
            if (Math.abs(r.t - pt.t) > 1e-9 || Math.abs(r.W - pt.W) > 1e-12) {
              if (pass === MAX && Math.abs(r.t - pt.t) > 1e-3) throw codeErr('errLoop');
              pt.t = r.t; pt.W = r.W; changed = true;
            }
          } catch (e) { ptErr.set(pt.id, errText(e)); }
        }
      }
      if (!changed) break;
    }
    return [...ptErr].map(([id, e]) => tr('warnRecalc', { n: nameById(id), e }));
  }
  /** After a change of the structure: steps follow the point before them, points in list order, all recalculated. */
  function restructured() {
    relink(S);
    orderPoints(S);
    return recalcAll();
  }
  /** Remove points (a mixing step takes its own stream along). Mixing steps elsewhere that used one keep a copy of it as their own stream. */
  function removePoints(gone) {
    for (const id of [...gone]) { const a = ownAux(ptById(id)); if (a) gone.add(a.id); }
    for (const pt of S.points.slice()) {
      if (!pt.mix || gone.has(pt.id) || !gone.has(pt.mix.b)) continue;
      const b = ptById(pt.mix.b);
      const c = addPoint(b.t, b.W, b.name);
      c.aux = pt.id;
      pt.mix.b = c.id;
    }
    S.points = S.points.filter(p => !gone.has(p.id));
    S.seqs.forEach(q => { q.pts = q.pts.filter(id => !gone.has(id)); });
    S.seqs = S.seqs.filter(q => q.pts.length);
  }

  /** A target that works from point `from`: heating +10 K, heat recovery 70 % (against 22 °C extract air), cooling to 14 °C (5 K lower from a cool point), steam +20 % φ, adiabatic to 90 % φ. */
  function suggestTarget(type, from) {
    const rh = P.state(from.t, from.W, pressure()).RH;
    if (type === 'heat') return { k: 't', v: Math.round(from.t + 10) };
    if (type === 'hr') return { k: 'hrEff', v: 0.7 };
    if (type === 'cool') return { k: 't', v: from.t > 19 ? 14 : Math.round(from.t - 5) };
    if (type === 'fan') return { k: 'fanDp', v: 1000 };
    if (type === 'steam') return { k: 'RH', v: Math.min(0.95, Math.round(rh * 100 + 20) / 100) };
    return { k: 'RH', v: rh < 0.85 ? 0.9 : 0.95 };
  }
  /** Give point pt (after point prev) a new process type with a suggested target. */
  function setKind(pt, type, prev) {
    const aux = ownAux(pt);
    if (type !== 'mix') {
      if (aux) S.points = S.points.filter(p => p !== aux);
      delete pt.mix;
    }
    delete pt.step;
    if (type === 'state') { pt.keys = ['t', 'RH']; return; }
    delete pt.keys;
    if (type === 'mix') {
      if (pt.mix) return;
      // the second stream: a typical extract (return) air state, 22 °C and 50 %, entered in the step
      const b = addPoint(22, P.wFromRH(22, 0.5, pressure()), '');
      b.aux = pt.id;
      pt.mix = { a: prev.id, b: b.id, va: 1000, vb: 1000, unit: QUANTITIES.flow.units[S.mixUnit] ? S.mixUnit : 'm³/h' };
      return;
    }
    if (type === 'room') {
      // cooling (24 °C, 50 %) or heating (22 °C, 40 %); a sensible load that suits the airflow, a quarter of it latent
      const q = seqOfPoint(pt.id), m = q ? massFlow(q) : NaN, warm = prev.t >= 24;
      const tRoom = warm ? 22 : 24, r1 = v => Math.round(v * 10) / 10;
      const qs = (isFinite(m) && r1(m * 1.02 * (tRoom - prev.t))) || (warm ? -5 : 5);
      pt.step = { from: prev.id, type, key: 'roomQs', val: qs, lkind: 'power', lat: r1(Math.abs(qs) / 4), tRoom, rhRoom: warm ? 0.4 : 0.5 };
      return;
    }
    const sg = suggestTarget(type, prev);
    pt.step = { from: prev.id, type, key: sg.k, val: sg.v };
    // the other air stream: typical extract air 22 °C / 40 %, sensible only, efficiency at the real airflows
    if (type === 'hr') Object.assign(pt.step, { tRef: 22, rhRef: 0.4, etaX: 0, basis: 'real', hx: 'cross' });
    if (type === 'fan') pt.step.eta = 0.6;
  }

  /* ---------- sequence list (side panel) ---------- */
  /** Rows whose details are shown: 's<sequence id>' (sequence settings) or 'p<point id>' (start point or step). */
  const open = new Set();
  const PROC_TYPES = ['heat', 'cool', 'hr', 'steam', 'adiabatic', 'mix', 'fan', 'room', 'state'];
  const TYPE_LABEL = { heat: 'btnHeat', cool: 'btnCool', hr: 'btnHr', steam: 'btnSteam', adiabatic: 'btnAdiabatic', mix: 'btnMix', fan: 'btnFan', room: 'btnRoom', state: 'btnState' };
  const TYPE_SUB = { heat: 'subHeat', cool: 'subCool', hr: 'subHr', steam: 'subSteam', adiabatic: 'subAdiabatic', mix: 'subMix', fan: 'subFan', room: 'subRoom', state: 'subState' };
  const TYPE_TITLE = { heat: 'ptHeat', cool: 'ptCool', hr: 'ptHr', steam: 'ptSteam', adiabatic: 'ptAdiabatic', mix: 'ptMix', fan: 'ptFan', room: 'ptRoom', state: 'ptState' };
  const KEY_SYM = { t: 't', RH: 'φ', W: 'x', adpBf: 'BF', adpT: 't', hrEff: 'η', fanDp: 'Δp', fanDt: 'Δt', roomQs: 'Q_s' };
  const label = pt => name(idxOf(pt.id));
  const badge = pt => `<span class="badge" style="--pc:${Chart.POINT_COLORS[idxOf(pt.id) % Chart.POINT_COLORS.length]}">${esc(label(pt))}</span>`;
  const valTxt = (k, v) => { const u = unitOf(k); return fmt(toDisp(k, v), decOf(k)) + (u === '–' ? '' : ' ' + u); };
  /** Latent load of a room step: quantity (power or water flow) and its number. */
  const latQ = st => (st.lkind === 'water' ? 'water' : 'power');
  const latTxt = st => fmt(U.to(latQ(st), st.lat), U.decimals(latQ(st)));
  const fid = (key, f) => `f-${key}-${f}`;
  const fld = (body, f) => body.querySelector(`[data-f="${f}"]`);
  /** Short state of a point: t · φ · x. */
  function stateSum(pt) {
    const s = P.state(pt.t, pt.W, pressure());
    return `${fmt(U.to('temp', s.t), 1)} ${U.sym('temp')} · ${fmt(s.RH * 100, 0)} % · ${fmt(U.to('hum', s.W), U.decimals('hum'))} ${U.sym('hum')}`;
  }
  /** What a step does, e.g. "Heating · t = 22 °C". */
  function stepText(pt) {
    const kind = kindOf(pt);
    if (kind === 'state') return tr('btnState');
    if (kind === 'mix') {
      const x = pt.mix, b = ptById(x.b);
      return tr('descMix', { p: b ? label(b) : '?', a: fmt(x.va, x.va % 1 ? 2 : 0), b: fmt(x.vb, x.vb % 1 ? 2 : 0), u: x.unit });
    }
    const st = pt.step;
    let t = `${tr(TYPE_LABEL[kind])} · ${KEY_SYM[st.key]} = ${valTxt(st.key, st.val)}`;
    if (isAdpKey(st.key)) t += ` · ADP ${valTxt('adpT', st.adp)}`;
    if (kind === 'hr' && st.etaX > 0) t += ` · η_x = ${fmt(st.etaX * 100, 0)} %`;
    if (st.key === 'fanDp') t += ` · η = ${fmt(st.eta * 100, 0)} %`;
    if (kind === 'room') t += ` · ${st.lkind === 'water' ? 'ṁ_w' : 'Q_l'} = ${latTxt(st)} ${U.sym(latQ(st))}`;
    if (st.key === 'hrEff') t += ` · ${tr('stepTref')} ${valTxt('adpT', st.tRef)}`;
    return t;
  }
  /** Title and second line of a point row. */
  function ptInfo(pt, k) {
    const err = ptErr.get(pt.id);
    return {
      title: `${badge(pt)} <b>${esc(k ? stepText(pt) : tr('startLbl'))}</b>` + (pt.name ? ` <span class="pname">${esc(pt.name)}</span>` : ''),
      sub: err ? `⚠ ${esc(err)}` : esc(stateSum(pt)), err: !!err,
    };
  }
  function seqInfo(q) {
    const flow = q.flow.val > 0 ? `${fmt(U.to('flow', q.flow.val), U.decimals('flow'))} ${U.sym('flow')}` : tr('noFlowShort');
    return { title: `<b>${esc(seqName(q))}</b>`, sub: esc(`${seqTypeName(q)} · ${tr('stepsCount')}: ${q.pts.length - 1} · ${flow}`), err: false };
  }
  const COPY_ICON = '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="5.5" y="5.5" width="8" height="8" rx="1"/><path d="M3.5 10.5h-1v-8h8v1"/></svg>';
  /* PATTERN: row-list – see docs/PATTERN-row-list.md. Rendering: icon button, row head, item row, group row, list. */
  /** Icon button: action, glyph, tooltip, accessible name. */
  const ib = (act, glyph, title, aria, cls, off) =>
    `<button type="button" class="icon${cls ? ' ' + cls : ''}" data-act="${act}" title="${escAttr(title)}" aria-label="${escAttr(aria)}"${off ? ' disabled' : ''}>${glyph}</button>`;
  function rowHead(key, info, buttons, rowName) {
    const on = open.has(key);
    return `<div class="row-head"><button type="button" class="icon exp" data-act="toggle" aria-expanded="${on}" aria-controls="body-${key}" ` +
      `title="${escAttr(tr(on ? 'rowClose' : 'rowOpen'))}" aria-label="${escAttr(tr('aRowToggle', { r: rowName }))}">▸</button>` +
      `<span class="row-title" data-act="toggle"><span class="row-t">${info.title}</span><span class="sub${info.err ? ' err' : ''}">${info.sub}</span></span>` +
      `<span class="row-btns">${buttons}</span></div>`;
  }
  const field = (key, f, lbl, control, title) =>
    `<div class="field"><label for="${fid(key, f)}"${title ? ` title="${escAttr(title)}"` : ''}>${esc(lbl)}</label>${control}</div>`;
  /** Property select, value and unit (two make an air state, one a step target). */
  function pairHTML(key, fk, fv, k, v, keys, aria) {
    return `<div class="pair"><select data-f="${fk}" aria-label="${escAttr(tr('aPropOf', { r: aria }))}">` +
      keys.map(x => `<option value="${x}"${x === k ? ' selected' : ''}>${esc(tr(propDef(x).lk))}</option>`).join('') + '</select>' +
      `<input type="text" inputmode="decimal" data-f="${fv}" id="${fid(key, fv)}" value="${isFinite(v) ? fmtInput(toDisp(k, v), decOf(k)) : ''}" aria-label="${escAttr(`${aria}: ${tr(propDef(k).lk)}`)}">` +
      `<span class="unit">${esc(unitOf(k))}</span></div>`;
  }
  /** Two properties of an air state, shown as entered (pt.keys) with the point's current values. */
  function statePairs(key, pt, pre, aria) {
    const s = P.state(pt.t, pt.W, pressure()), all = Object.keys(PROPS);
    let ks = pt.keys || ['t', 'RH'];
    // a fog state is defined only by t and x or by x and h (φ, t_wb and t_dp end at saturation)
    if (s.liq >= FOG_MIN && !(ks.includes('W') && (ks.includes('t') || ks.includes('h')))) ks = ['t', 'W'];
    return pairHTML(key, pre + 'ka', pre + 'va', ks[0], s[ks[0]], all, aria + ' 1') + pairHTML(key, pre + 'kb', pre + 'vb', ks[1], s[ks[1]], all, aria + ' 2');
  }
  const unitRow = (key, f, lbl, val, unit, title) =>
    `<div class="pair"><label for="${fid(key, f)}"${title ? ` title="${escAttr(title)}"` : ''}>${esc(lbl)}</label>` +
    `<input type="text" inputmode="decimal" data-f="${f}" id="${fid(key, f)}" value="${val}"><span class="unit">${esc(unit)}</span></div>`;
  const nameField = (key, pt) => field(key, 'pname', tr('ptNameLbl'),
    `<input type="text" data-f="pname" id="${fid(key, 'pname')}" maxlength="40" value="${escAttr(pt.name || '')}" placeholder="${escAttr(label(pt))}">`);
  const outLines = key => `<p class="preview" data-out="state"></p><p class="msg" data-msg id="msg-${key}"></p>`;

  function seqBody(q, key) {
    const units = Object.keys(QUANTITIES.flow.units).map(u => `<option${u === S.units.flow ? ' selected' : ''}>${u}</option>`).join('');
    const ref = Math.min(q.flow.ref, q.pts.length - 1);
    const refOpts = q.pts.map((id, k) => `<option value="${k}"${k === ref ? ' selected' : ''}>${esc(tr('point'))} ${esc(nameById(id))}</option>`).join('');
    const flowTxt = q.flow.val > 0 ? fmtInput(U.to('flow', q.flow.val), U.decimals('flow')) : '';
    const types = `<option value="auto"${!q.type || q.type === 'auto' ? ' selected' : ''}>${esc(tr('seqTypeAuto', { t: tr('st_' + autoType(q)) }))}</option>` +
      Object.keys(SEQ_TYPES).map(t => `<option value="${t}"${q.type === t ? ' selected' : ''}>${esc(tr('st_' + t))}</option>`).join('');
    return field(key, 'sname', tr('seqNameLbl'), `<input type="text" data-f="sname" id="${fid(key, 'sname')}" maxlength="80" value="${escAttr(q.name)}" placeholder="${escAttr(seqName(q))}">`) +
      field(key, 'stype', tr('seqTypeLbl'), `<select data-f="stype" id="${fid(key, 'stype')}">${types}</select>`, tr('seqTypeTitle')) +
      `<div class="field"><label for="${fid(key, 'flow')}" title="${escAttr(tr('airflowHint'))}">${esc(tr('airflowTitle'))}</label><div class="flow-row">` +
      `<input type="text" inputmode="decimal" data-f="flow" id="${fid(key, 'flow')}" value="${flowTxt}">` +
      `<select data-f="funit" aria-label="${escAttr(tr('aFlowUnit'))}">${units}</select></div></div>` +
      (q.flow.kind === 'vol' ? field(key, 'fref', tr('flowAtLbl'), `<select data-f="fref" id="${fid(key, 'fref')}">${refOpts}</select>`) : '') +
      `<p class="hint" data-out="mflow"></p>` +
      field(key, 'rhmax', tr('seqRhMax'), `<select data-f="rhmax" id="${fid(key, 'rhmax')}">${rhMaxOptions(seqRh(q))}</select>`, tr('seqRhMaxTitle')) +
      `<p class="msg" data-msg id="msg-${key}"></p>`;
  }
  function startBody(pt, key) {
    const others = S.points.filter(p => p !== pt && !p.deco);
    return `<div class="field"><span class="flabel">${esc(tr('stateLbl'))}</span>${statePairs(key, pt, '', tr('startLbl'))}</div>` +
      (others.length ? field(key, 'copy', tr('copyFrom'), `<select data-f="copy" id="${fid(key, 'copy')}"><option value="">–</option>` +
        others.map(p => `<option value="${p.id}">${esc(tr('point'))} ${esc(label(p))} (${esc(seqName(seqOfPoint(p.id)))})</option>`).join('') + '</select>') : '') +
      nameField(key, pt) + outLines(key);
  }
  function mixFields(pt, key) {
    const x = pt.mix, b = ptById(x.b), own = !!b && b.aux === pt.id;
    const cands = S.points.filter(p => p !== pt && !p.deco && !p.aux);
    let h = field(key, 'other', tr('mixOther'), `<select data-f="other" id="${fid(key, 'other')}"><option value="own"${own ? ' selected' : ''}>${esc(tr('mixOwn'))}</option>` +
      cands.map(p => `<option value="${p.id}"${!own && p.id === x.b ? ' selected' : ''}>${esc(tr('point'))} ${esc(label(p))} (${esc(seqName(seqOfPoint(p.id)))})</option>`).join('') + '</select>');
    if (own) h += `<div class="field"><span class="flabel">${esc(tr('mixOwnState', { p: label(b) }))}</span>${statePairs(key, b, 'o', tr('mixOther'))}</div>`;
    const units = Object.keys(QUANTITIES.flow.units).map(u => `<option${u === x.unit ? ' selected' : ''}>${u}</option>`).join('');
    const num = v => fmtInput(v, v % 1 ? 3 : 0);
    return h + unitRow(key, 'ma', tr('mixThis'), num(x.va), x.unit) + unitRow(key, 'mb', tr('mixOtherFlow'), num(x.vb), x.unit) +
      field(key, 'munit', tr('mixUnit'), `<select data-f="munit" id="${fid(key, 'munit')}">${units}</select>`) + `<p class="hint">${esc(tr('mixHint'))}</p>`;
  }
  /** Heat recovery: humidity of the other air stream, humidity efficiency, rating basis, exchanger, extract airflow. */
  function hrFields(q, st, key) {
    const opt = (v, cur, lk) => `<option value="${v}"${v === cur ? ' selected' : ''}>${esc(tr(lk))}</option>`;
    const basis = st.basis === 'equal' ? 'equal' : 'real';
    const mE = hrExtractMass(st), o = hrOther(st);
    const eTxt = isFinite(mE) ? fmtInput(U.to('flow', U.def('flow').kind === 'mass' ? mE : mE * P.specVolume(o.t, o.W, pressure())), U.decimals('flow')) : '';
    return unitRow(key, 'rhref', tr('hrRhRef'), fmtInput((isFinite(st.rhRef) ? st.rhRef : 0.4) * 100, 0), '%', tr('hrRhRefTitle')) +
      unitRow(key, 'etax', tr('hrEtaX'), fmtInput((st.etaX || 0) * 100, 1), '%', tr('hrEtaXTitle')) +
      field(key, 'basis', tr('hrBasis'), `<select data-f="basis" id="${fid(key, 'basis')}">${opt('real', basis, 'hrBasisReal')}${opt('equal', basis, 'hrBasisEqual')}</select>`, tr('hrBasisTitle')) +
      (basis === 'equal' ? field(key, 'hx', tr('hrHx'), `<select data-f="hx" id="${fid(key, 'hx')}">` +
        HR_HX.map(x => opt(x, HR_HX.includes(st.hx) ? st.hx : 'cross', 'hx_' + x)).join('') + '</select>', tr('hrHxTitle')) : '') +
      `<div class="pair"><label for="${fid(key, 'eflow')}" title="${escAttr(tr('hrEFlowTitle'))}">${esc(tr('hrEFlow'))}</label>` +
      `<input type="text" inputmode="decimal" data-f="eflow" id="${fid(key, 'eflow')}" value="${eTxt}" placeholder="${escAttr(tr('hrEFlowSame'))}"><span class="unit">${esc(U.sym('flow'))}</span></div>` +
      `<p class="hint" data-out="hr"></p>`;
  }
  /** Room: latent or moisture load, the wanted room state, what is needed for it. */
  function roomFields(st, key) {
    const u = latQ(st), num = isFinite(st.lat) ? fmtInput(U.to(u, st.lat), U.decimals(u)) : '';
    return `<div class="pair"><select data-f="lkind" aria-label="${escAttr(tr('roomLatKind'))}">` +
      ['power', 'water'].map(k => `<option value="${k}"${k === u ? ' selected' : ''}>${esc(tr('roomLat_' + k))}</option>`).join('') + '</select>' +
      `<input type="text" inputmode="decimal" data-f="lat" id="${fid(key, 'lat')}" value="${num}" aria-label="${escAttr(tr('roomLat_' + u))}"><span class="unit">${esc(U.sym(u))}</span></div>` +
      unitRow(key, 'troom', tr('roomT'), isFinite(st.tRoom) ? fmtInput(U.to('temp', st.tRoom), 1) : '', U.sym('temp'), tr('roomWishTitle')) +
      unitRow(key, 'rhroom', tr('roomRh'), validRh(st.rhRoom) ? fmtInput(st.rhRoom * 100, 0) : '', '%', tr('roomWishTitle')) +
      `<p class="hint" data-out="room"></p><button type="button" class="small" data-act="room-flow">${esc(tr('roomUseFlow'))}</button>`;
  }
  function stepBody(q, pt, key) {
    const kind = kindOf(pt);
    let h = `<fieldset class="proc-types"><legend>${esc(tr('stepType'))}</legend>` + PROC_TYPES.map(t =>
      `<label class="seg-btn" title="${escAttr(tr(TYPE_TITLE[t]))}"><input type="radio" name="type-${pt.id}" data-f="type" value="${t}"${t === kind ? ' checked' : ''}>` +
      `<span>${esc(tr(TYPE_LABEL[t]))}</span><small>${esc(tr(TYPE_SUB[t]))}</small></label>`).join('') + '</fieldset>';
    if (kind === 'state') h += `<div class="field"><span class="flabel">${esc(tr('stateLbl'))}</span>${statePairs(key, pt, '', tr('btnState'))}</div>`;
    else if (kind === 'mix') h += mixFields(pt, key);
    else {
      const st = pt.step;
      h += `<div class="field"><span class="flabel">${esc(tr(kind === 'room' ? 'roomLoads' : kind === 'fan' ? 'fanLbl' : 'targetLbl'))}</span>${pairHTML(key, 'key', 'val', st.key, st.val, STEP_KEYS[kind], tr('targetLbl'))}</div>`;
      if (kind === 'cool' && isAdpKey(st.key)) h += unitRow(key, 'adp', tr('stepAdp'), isFinite(st.adp) ? fmtInput(U.to('temp', st.adp), 1) : '', U.sym('temp'), tr('adpTitle'));
      if (st.key === 'hrEff') h += unitRow(key, 'tref', tr('stepTref'), isFinite(st.tRef) ? fmtInput(U.to('temp', st.tRef), 1) : '', U.sym('temp'), tr('trefTitle'));
      if (kind === 'hr') h += hrFields(q, st, key);
      if (st.key === 'fanDp') h += unitRow(key, 'feta', tr('fanEta'), isFinite(st.eta) ? fmtInput(st.eta * 100, 1) : '', '%', tr('fanEtaTitle'));
      if (kind === 'fan') h += '<p class="hint" data-out="fan"></p>';
      if (kind === 'room') h += roomFields(st, key);
      if (kind === 'cool' && !isAdpKey(st.key)) h += field(key, 'rhmax', tr('stepRhMax'), `<select data-f="rhmax" id="${fid(key, 'rhmax')}">${rhMaxOptions(seqRh(q))}</select>`, tr('seqRhMaxTitle'));
    }
    h += nameField(key, pt) + outLines(key);
    if (STEP_HINT[kind]) h += `<details class="hint-box"><summary>${esc(tr('hintSummary'))}</summary><p class="hint">${esc(tr(STEP_HINT[kind]))}</p></details>`;
    return h;
  }
  function ptRow(q, pt, k) {
    if (!pt) return '';
    const key = 'p' + pt.id, L = label(pt), last = k === q.pts.length - 1;
    let btns = '';
    if (k) btns += ib('up', '↑', tr('moveUp'), tr('aMoveUp', { n: L }), '', k <= 1) + ib('down', '↓', tr('moveDown'), tr('aMoveDown', { n: L }), '', last);
    btns += ib('add-after', '+', tr('addStepAfter'), tr('aAddStepAfter', { n: L }));
    if (k) btns += ib('del-step', '✕', tr('delStep'), tr('aDelStep', { n: L }), 'danger');
    return `<li class="pt-row${k ? '' : ' start'}" data-row="${key}" data-pt="${pt.id}" data-k="${k}">` +
      rowHead(key, ptInfo(pt, k), btns, `${tr('point')} ${L}`) +
      `<div class="row-body" id="body-${key}"${open.has(key) ? '' : ' hidden'}>${k ? stepBody(q, pt, key) : startBody(pt, key)}</div></li>`;
  }
  function seqRow(q) {
    const key = 's' + q.id, sn = seqName(q);
    if (q.egg) {
      return `<li class="seq-row egg" data-seq="${q.id}" data-row="${key}" style="--seq:#5d5448"><div class="row-head"><span class="row-title"><span class="row-t"><b>${esc(sn)}</b></span></span>` +
        `<span class="row-btns">${ib('del-seq', '✕', tr('delSeqBtn'), tr('aDelSeq', { s: sn }), 'danger')}</span></div></li>`;
    }
    const btns = ib('add-step', '+', tr('addStepTitle'), tr('aAddStep', { s: sn })) + ib('copy-seq', COPY_ICON, tr('copySeqBtn'), tr('aCopySeq', { s: sn })) + ib('del-seq', '✕', tr('delSeqBtn'), tr('aDelSeq', { s: sn }), 'danger');
    return `<li class="seq-row" data-seq="${q.id}" data-row="${key}" style="--seq:${seqColor(q)};--seq-style:${seqDash(q) > 0 ? 'dashed' : 'solid'}">` + rowHead(key, seqInfo(q), btns, sn) +
      `<div class="row-body" id="body-${key}"${open.has(key) ? '' : ' hidden'}>${seqBody(q, key)}</div>` +
      `<ol class="step-list" aria-label="${escAttr(tr('aSeqPoints', { s: sn }))}">${q.pts.map((id, k) => ptRow(q, ptById(id), k)).join('')}</ol></li>`;
  }
  function renderList() {
    $('seq-list').innerHTML = S.seqs.length ? S.seqs.map(seqRow).join('') : `<li class="seq-empty">${esc(tr('seqEmptyList'))}</li>`;
    updateRowsInfo();
  }
  /** Update the computed text of all rows in place (while typing, without rebuilding the inputs). */
  function updateRowsInfo() {
    const p = pressure();
    document.querySelectorAll('#seq-list [data-row]').forEach(row => {
      const key = row.dataset.row;
      const head = row.querySelector(':scope > .row-head'), body = row.querySelector(':scope > .row-body');
      if (!head || row.classList.contains('egg')) return;
      let info;
      if (key[0] === 's') {
        const q = seqById(+key.slice(1));
        if (!q) return;
        info = seqInfo(q);
        row.style.setProperty('--seq', seqColor(q));   // the type (and so the colour) can change while typing
        row.style.setProperty('--seq-style', seqDash(q) > 0 ? 'dashed' : 'solid');
        const m = massFlow(q), mf = body && body.querySelector('[data-out="mflow"]');
        if (mf) mf.textContent = isFinite(m) ? tr('massFlowInfo', { m: fmt(m, 4), mh: fmt(m * 3600, 0) }) : tr('noFlowInfo');
      } else {
        const pt = ptById(+row.dataset.pt);
        if (!pt) return;
        info = ptInfo(pt, +row.dataset.k);
        const out = body && body.querySelector('[data-out="state"]');
        if (out) {
          const s = P.state(pt.t, pt.W, p);
          out.innerHTML = `t = <b>${fmt(U.to('temp', s.t), 1)}</b> ${U.sym('temp')} · φ = <b>${fmt(s.RH * 100, 1)}</b> % · ` +
            `x = <b>${fmt(U.to('hum', s.W), U.decimals('hum'))}</b> ${U.sym('hum')} · h = <b>${fmt(U.to('enth', s.h), U.decimals('enth'))}</b> ${U.sym('enth')}` +
            (s.liq >= FOG_MIN ? ` · ${esc(fogTxt(s))}` : '');
          out.classList.toggle('stale', ptErr.has(pt.id));
        }
        const hrOut = body && body.querySelector('[data-out="hr"]');
        if (hrOut) {
          const q = seqOfPoint(pt.id), prev = q && ptById(q.pts[q.pts.indexOf(pt.id) - 1]), r = prev && hrInfo(pt, prev, q);
          let txt = '';
          if (r) {
            const rhO = P.state(r.out.t, r.out.W, p).RH;   // 100 % in fog
            txt = tr('hrReal', { t: fmt(r.etaT * 100, 1), x: fmt(r.etaX * 100, 1) }) + ' ' +
              tr('hrOut', { t: fmt(U.to('temp', r.out.t), 1) + ' ' + U.sym('temp'), f: fmt(Math.min(rhO, 9.99) * 100, 0), x: fmt(U.to('hum', r.out.W), U.decimals('hum')) + ' ' + U.sym('hum') }) +
              (r.condS >= FOG_MIN ? ' ' + tr('hrCondS', { w: hrWater(r.condS, r.o.mS) }) : '') +
              (r.condE >= FOG_MIN ? ' ' + tr('hrCond', { w: hrWater(r.condE, isFinite(r.o.mE) ? r.o.mE : r.o.mS) }) : '') +
              (r.out.t < 0 ? ' ' + tr('hrFrost') : '');
          }
          hrOut.textContent = txt;
        }
        const extra = body && body.querySelector('[data-out="fan"], [data-out="room"]');
        if (extra) {
          const q = seqOfPoint(pt.id), prev = ptById(q.pts[q.pts.indexOf(pt.id) - 1]);
          if (extra.dataset.out === 'fan') extra.textContent = fanText(pt, prev, q);
          else {
            const r = roomText(pt, prev, q);
            extra.textContent = r.text;
            body.querySelector('[data-act="room-flow"]').disabled = !r.can;
          }
        }
        const m = body && body.querySelector('[data-msg]');
        if (m && !m.dataset.input) m.textContent = ptErr.get(pt.id) || '';
      }
      head.querySelector('.row-t').innerHTML = info.title;
      const sub = head.querySelector('.sub');
      sub.innerHTML = info.sub;
      sub.classList.toggle('err', info.err);
    });
  }
  /** Show or hide a row's details without rebuilding the list. */
  function toggleRow(key, on) {
    const row = document.querySelector(`#seq-list [data-row="${key}"]`);
    if (!row) return;
    if (on === undefined) on = !open.has(key);
    if (on) open.add(key); else open.delete(key);
    const body = $('body-' + key), btn = row.querySelector(':scope > .row-head .exp');
    if (body) body.hidden = !on;
    if (btn) { btn.setAttribute('aria-expanded', String(on)); btn.title = tr(on ? 'rowClose' : 'rowOpen'); }
  }
  /** Put the focus on an element of a row after the list was rebuilt (and show the row). */
  function focusRow(key, sel) {
    const row = document.querySelector(`#seq-list [data-row="${key}"]`);
    if (!row) return;
    const el = (sel && row.querySelector(sel)) || row.querySelector('.exp') || row.querySelector('button');
    if (el) el.focus({ preventScroll: true });
    const still = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
    row.scrollIntoView({ behavior: still ? 'auto' : 'smooth', block: 'nearest' });
  }

  /* ---------- reading a row ---------- */
  /* PATTERN: row-list – applyRow takes typed values while typing (throws a coded error, changes nothing); onListChange handles choices. */
  function readPair(body, fk, fv) {
    const k = fld(body, fk).value, v = parseNum(fld(body, fv).value);
    return { k, v: isFinite(v) ? fromDisp(k, v) : NaN };
  }
  /** The air state of two property fields: {t, W, keys}; throws coded errors. */
  function solvePair(body, pre) {
    const A = readPair(body, pre + 'ka', pre + 'va'), B = readPair(body, pre + 'kb', pre + 'vb');
    if (!isFinite(A.v) || !isFinite(B.v)) throw codeErr('errNumbers');
    const r = P.solve(A.k, A.v, B.k, B.v, pressure());
    return { t: r.t, W: r.W, keys: [A.k, B.k] };
  }
  const numOf = (body, f) => { const v = parseNum(fld(body, f).value); if (!isFinite(v)) throw codeErr('errNumbers'); return v; };
  /** Take the values typed in a row into the project. Throws a coded error (and changes nothing) when a value is not usable. */
  function applyRow(row) {
    const key = row.dataset.row, body = row.querySelector(':scope > .row-body');
    if (key[0] === 's') {
      const q = seqById(+key.slice(1));
      const raw = fld(body, 'flow').value.trim(), v = raw === '' ? 0 : parseNum(raw);
      if (!(v >= 0)) throw codeErr('errFlow');
      q.name = fld(body, 'sname').value.trim();
      q.flow.val = U.from('flow', v);
      q.flow.kind = U.def('flow').kind;
      return;
    }
    const pt = ptById(+row.dataset.pt);
    const kind = row.dataset.k === '0' ? 'state' : kindOf(pt);
    if (kind === 'state') {
      const r = solvePair(body, '');
      Object.assign(pt, { t: r.t, W: r.W, keys: r.keys });
    } else if (kind === 'mix') {
      const va = numOf(body, 'ma'), vb = numOf(body, 'mb');
      if (!(va >= 0 && vb >= 0 && va + vb > 0)) throw codeErr('msgMixFlows');
      const b = ownAux(pt);
      const r = b ? solvePair(body, 'o') : null;
      if (b) Object.assign(b, { t: r.t, W: r.W, keys: r.keys });
      Object.assign(pt.mix, { va, vb });
    } else {
      const st = pt.step, r = readPair(body, 'key', 'val');
      if (!isFinite(r.v)) throw codeErr('errNumbers');
      const adp = fld(body, 'adp') ? U.from('temp', numOf(body, 'adp')) : NaN;
      const tRef = fld(body, 'tref') ? U.from('temp', numOf(body, 'tref')) : NaN;
      let hr = null;
      if (kind === 'hr') {
        const rh = numOf(body, 'rhref'), ex = numOf(body, 'etax'), raw = fld(body, 'eflow').value.trim(), ef = raw === '' ? 0 : parseNum(raw);
        if (!(rh > 0 && rh <= 100)) throw codeErr('errRH');
        if (!(ex >= 0 && ex <= 100)) throw codeErr('errEffX');
        if (!(ef >= 0)) throw codeErr('errFlow');
        hr = { rhRef: rh / 100, etaX: ex / 100, eFlow: U.from('flow', ef), eKind: U.def('flow').kind };
      }
      let more = null;
      if (fld(body, 'feta')) {
        const e = numOf(body, 'feta');
        if (!(e > 0 && e <= 100)) throw codeErr('errEff');
        more = { eta: e / 100 };
      }
      if (kind === 'room') {
        // the wanted room state may be left empty
        const opt = f => (fld(body, f).value.trim() === '' ? null : numOf(body, f)), t = opt('troom'), rh = opt('rhroom');
        if (rh !== null && !(rh > 0 && rh <= 100)) throw codeErr('errRH');
        more = { lat: U.from(latQ(st), numOf(body, 'lat')), tRoom: t === null ? undefined : U.from('temp', t), rhRoom: rh === null ? undefined : rh / 100 };
      }
      st.key = r.k; st.val = r.v;
      if (more) Object.assign(st, more);
      if (isFinite(adp)) st.adp = adp; else delete st.adp;
      if (isFinite(tRef)) st.tRef = tRef; else delete st.tRef;
      if (hr) Object.assign(st, hr);
    }
    pt.name = fld(body, 'pname').value.trim();
  }
  /** Message under a row's fields: an input error (kept while it lasts) or the step's calculation error. */
  function rowMsg(row, text, target) {
    const body = row.querySelector(':scope > .row-body'), m = body && body.querySelector('[data-msg]');
    if (!m) return;
    body.querySelectorAll('[aria-invalid]').forEach(el => { el.removeAttribute('aria-invalid'); el.removeAttribute('aria-describedby'); });
    if (text) m.dataset.input = '1'; else delete m.dataset.input;
    const calc = row.dataset.pt ? ptErr.get(+row.dataset.pt) : '';
    m.textContent = text || calc || '';
    const bad = text ? target : calc ? body.querySelector('[data-f="val"], [data-f="ma"]') : null;
    if (bad && bad.type === 'text') { bad.setAttribute('aria-invalid', 'true'); bad.setAttribute('aria-describedby', m.id); }
  }

  /* ---------- list actions ---------- */
  /* PATTERN: row-list – add, copy, delete, move; one delegated click listener; call restructured() after every change. */
  function addSequence(t, W) {
    const pt = addPoint(t, W, '');
    pt.keys = ['t', 'RH'];
    const q = newSeq([pt.id]);
    restructured();
    open.add('p' + pt.id);
    msg('seq-msg', tr('msgSeqAdded', { s: seqName(q) }), true);
    refresh();
    focusRow('p' + pt.id, '[data-f="va"]');
  }
  /** Copy sequence q with all its points (and the own second streams of its mixing steps) to a new sequence at the end. */
  function copySequence(q) {
    const map = new Map(), copies = [];
    const dup = id => {
      const src = ptById(id), c = JSON.parse(JSON.stringify(src));
      c.id = S.nextId++;
      map.set(id, c.id);
      copies.push(c);
      return c;
    };
    for (const id of q.pts) { const a = ownAux(ptById(id)); if (a) dup(a.id); dup(id); }
    for (const c of copies) {
      if (c.aux) c.aux = map.get(c.aux);
      if (c.step) c.step.from = map.get(c.step.from);
      if (c.mix) { c.mix.a = map.get(c.mix.a); if (map.has(c.mix.b)) c.mix.b = map.get(c.mix.b); }   // a stream of another sequence stays shared
    }
    S.points.push(...copies);
    const n = newSeq(q.pts.map(id => map.get(id)), q.rhMax);
    n.flow = JSON.parse(JSON.stringify(q.flow));
    n.type = q.type;
    if (q.name) {
      const used = new Set(S.seqs.map(x => x.name));
      n.name = tr('copyName', { s: q.name });
      for (let k = 2; used.has(n.name); k++) n.name = tr('copyNameN', { s: q.name, n: k });
    }
    const w = restructured();
    open.add('s' + n.id);
    msg('seq-msg', [tr('msgSeqCopied', { s: seqName(q), c: seqName(n) })].concat(w).join(' '), !w.length);
    refresh();
    focusRow('s' + n.id);
  }
  /** Add a process step after position k of sequence q. */
  function addStep(q, k) {
    const prev = ptById(q.pts[k]);
    const pt = addPoint(prev.t, prev.W, '');
    setKind(pt, prev.t < 18 ? 'heat' : 'cool', prev);
    q.pts.splice(k + 1, 0, pt.id);
    const w = restructured();
    open.add('p' + pt.id);
    msg('seq-msg', [tr('msgStepAdded2', { n: label(pt), s: seqName(q) })].concat(w).join(' '), !w.length);
    refresh();
    focusRow('p' + pt.id, '[data-f="type"]:checked');
  }
  function onListClick(e) {
    const btn = e.target.closest('[data-act]');
    if (!btn || btn.disabled) return;
    const row = btn.closest('[data-row]'), key = row.dataset.row, act = btn.dataset.act;
    if (act === 'toggle') { toggleRow(key); return; }
    const q = seqById(+btn.closest('.seq-row').dataset.seq);
    if (!q) return;
    if (act === 'add-step') { addStep(q, q.pts.length - 1); return; }
    if (act === 'add-after') { addStep(q, +row.dataset.k); return; }
    if (act === 'copy-seq') { copySequence(q); return; }
    if (act === 'del-seq') {
      if (!confirmClick(btn, tr('delArmed'), '✕', tr('aDelSeqConfirm', { s: seqName(q) }))) return;
      const sn = seqName(q), i = S.seqs.indexOf(q);
      removePoints(new Set(q.pts));
      S.seqs = S.seqs.filter(x => x !== q);
      const w = restructured();
      msg('seq-msg', [tr('msgSeqDeleted', { s: sn })].concat(w).join(' '), !w.length);
      refresh();
      const nq = S.seqs[Math.min(i, S.seqs.length - 1)];
      if (nq) focusRow('s' + nq.id); else $('btn-add-seq').focus();
      return;
    }
    const pt = ptById(+row.dataset.pt), k = +row.dataset.k;
    if (act === 'room-flow') {
      useRoomFlow(pt, q);
      msg('seq-msg', tr('msgRoomFlow', { s: seqName(q), v: `${fmt(U.to('flow', q.flow.val), U.decimals('flow'))} ${U.sym('flow')}` }), true);
      refresh();
      focusRow(key, '[data-act="room-flow"]');
      return;
    }
    if (act === 'del-step') {
      const L = label(pt);
      removePoints(new Set([pt.id]));
      const w = restructured();
      msg('seq-msg', [tr('msgStepDeleted', { n: L })].concat(w).join(' '), !w.length);
      refresh();
      focusRow('p' + q.pts[Math.min(k, q.pts.length - 1)]);
      return;
    }
    if (act === 'up' || act === 'down') {
      const j = act === 'up' ? k - 1 : k + 1;
      if (j < 1 || j >= q.pts.length) return;
      [q.pts[k], q.pts[j]] = [q.pts[j], q.pts[k]];
      const w = restructured();
      msg('seq-msg', [tr('msgMoved', { n: label(pt) })].concat(w).join(' '), !w.length);
      refresh();
      const moved = j === 1 || j === q.pts.length - 1 ? (act === 'up' ? 'down' : 'up') : act;
      focusRow('p' + pt.id, `[data-act="${moved}"]`);
    }
  }
  /** Typing in a row: take the values, recalculate and redraw at once (the list keeps its inputs). */
  function onListInput(e) {
    if (e.target.type !== 'text') return;
    const row = e.target.closest('[data-row]');
    if (!row) return;
    let err = '';
    try { applyRow(row); } catch (ex) { err = errText(ex); }
    recalcAll();
    renderChart();
    renderTables();
    updateRowsInfo();
    rowMsg(row, err, e.target);   // other rows show their own calculation errors (⚠ in their title)
  }
  /** A choice in a row (process, property, stream, unit …): apply it and rebuild the list. */
  function onListChange(e) {
    const el = e.target, f = el.dataset.f, row = el.closest('[data-row]');
    if (!row || !f) return;
    if (el.type === 'text') { save(); return; }
    const key = row.dataset.row, body = row.querySelector(':scope > .row-body');
    const pt = row.dataset.pt ? ptById(+row.dataset.pt) : null;
    const q = pt ? seqOfPoint(pt.id) : seqById(+key.slice(1));
    const prev = pt ? ptById(q.pts[q.pts.indexOf(pt.id) - 1]) : null;
    const p = pressure();
    const keysOf = (target, a, b) => {
      // two different properties: choosing the one already used in the other field swaps them
      const old = target.keys || ['t', 'RH'], nk = [fld(body, a).value, fld(body, b).value];
      if (nk[0] === nk[1]) nk[f.endsWith('ka') ? 1 : 0] = old[f.endsWith('ka') ? 0 : 1];
      target.keys = nk;
    };
    if (f === 'type') setKind(pt, el.value, prev);
    else if (f === 'key') {
      // a new target starts from the step's current result, so the point does not jump
      const st = pt.step, k = el.value, s = P.state(pt.t, pt.W, p);
      st.key = k;
      if (k === 'fanDt') st.val = Math.max(0, pt.t - prev.t);
      else if (k === 'fanDp') { if (!(st.eta > 0)) st.eta = 0.6; st.val = fanDpFor(st, prev, pt.t); }
      else if (PROPS[k]) st.val = s[k];
      else if (k === 'hrEff') { st.val = 0.7; if (!isFinite(st.tRef)) st.tRef = 22; }
      else {
        if (!isFinite(st.adp)) st.adp = Math.round(Math.min(10, P.dewPoint(prev.W, p) - 3));
        st.val = k === 'adpBf' ? 0.1 : Math.max(st.adp + 1, Math.min(prev.t, pt.t));
      }
    } else if (f === 'ka' || f === 'kb') keysOf(pt, 'ka', 'kb');
    else if (f === 'oka' || f === 'okb') keysOf(ownAux(pt), 'oka', 'okb');
    else if (f === 'other') {
      const cur = ptById(pt.mix.b), aux = ownAux(pt);
      if (el.value === 'own') {
        if (!aux) { const b = addPoint(cur.t, cur.W, ''); b.aux = pt.id; pt.mix.b = b.id; }
      } else {
        if (aux) S.points = S.points.filter(x => x !== aux);
        pt.mix.b = +el.value;
      }
    } else if (f === 'munit') {
      // keep the mixing ratio of dry air: convert both values to the new unit
      const x = pt.mix, A = ptById(x.a), B = ptById(x.b);
      if (A && B) { x.va = mixVal(A, mixMass(A, x.va, x.unit), el.value); x.vb = mixVal(B, mixMass(B, x.vb, x.unit), el.value); }
      x.unit = el.value;
      S.mixUnit = el.value;
    } else if (f === 'funit') { changeUnits({ flow: el.value }); focusRow(key, '[data-f="funit"]'); return; }
    else if (f === 'fref') q.flow.ref = +el.value;
    else if (f === 'lkind') {
      // the same load in the other quantity: Q_l = ṁ_w·(2501 + 1,86·t̄)
      const st = pt.step, r = 2501 + 1.86 * (prev.t + pt.t) / 2, kind = el.value === 'water' ? 'water' : 'power';
      if (kind !== latQ(st)) { const d = U.decimals(kind); st.lkind = kind; st.lat = U.from(kind, +U.to(kind, kind === 'water' ? st.lat / r : st.lat * r).toFixed(d)); }
    } else if (f === 'basis') pt.step.basis = el.value === 'equal' ? 'equal' : 'real';
    else if (f === 'hx') pt.step.hx = HR_HX.includes(el.value) ? el.value : 'cross';
    else if (f === 'stype') q.type = el.value;
    else if (f === 'rhmax') { q.rhMax = +el.value / 100; S.coilRhMax = q.rhMax; }
    else if (f === 'copy') { const src = ptById(+el.value); if (src) { pt.t = src.t; pt.W = src.W; } }
    else return;
    const w = restructured();
    msg('seq-msg', w.join(' '));
    refresh();
    focusRow(key, f === 'type' ? '[data-f="type"]:checked' : `[data-f="${f}"]`);
  }
  /** A point clicked in the chart or the table: show its row (a mixing stream: its mixing step). */
  function revealPoint(i) {
    const pt = S.points[i];
    if (!pt || pt.deco) return;
    const key = 'p' + (auxOwner(pt) || pt).id;
    open.add(key);
    renderList();
    focusRow(key);
    const row = document.querySelector(`#seq-list [data-row="${key}"]`);
    if (row) { row.classList.remove('flash'); void row.offsetWidth; row.classList.add('flash'); }
  }

  /** Choices for the max. φ at the cooling coil outlet, [%, label key or ''] – suggested values marked. */
  const RH_MAX_CHOICES = [[100, 'rhIdeal'], [98, ''], [97, ''], [96, ''], [95, 'rhTypical'], [94, ''], [93, ''],
    [92, ''], [91, ''], [90, 'rhConservative'], [88, ''], [85, ''], [80, '']];
  function rhMaxOptions(rh, short) {
    const cur = Math.round(rh * 1000) / 10;
    const list = RH_MAX_CHOICES.slice();
    // keep a value saved earlier that is not in the list (older versions had a free input)
    if (!list.some(([v]) => v === cur)) { list.push([cur, '']); list.sort((a, b) => b[0] - a[0]); }
    return list.map(([v, k]) =>
      `<option value="${v}"${v === cur ? ' selected' : ''}>${fmt(v, Number.isInteger(v) ? 0 : 1)} %${k && !short ? ' – ' + esc(tr(k)) : ''}</option>`).join('');
  }

  /* ---------- controls: pressure, range, lines ---------- */
  /** Fields of the printout header & footer section. */
  function syncDoc() {
    document.querySelectorAll('[data-co]').forEach(el => { if (el !== document.activeElement) el.value = CO[el.dataset.co]; });
    document.querySelectorAll('[data-doc]').forEach(el => { if (el !== document.activeElement) el.value = S.doc[el.dataset.doc]; });
    const img = $('co-logo-img');
    img.hidden = !CO.logo;
    if (CO.logo) img.src = CO.logo; else img.removeAttribute('src');
    $('btn-logo-rm').hidden = !CO.logo;
    $('btn-logo').textContent = tr(CO.logo ? 'coLogoChange' : 'coLogoPick');
    $('sum-doc').textContent = CO.name || tr('docNotSet');
  }
  function syncControls() {
    syncDoc();
    document.querySelectorAll('.tabs button').forEach(b => {
      const on = b.dataset.chart === S.chart;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
      b.tabIndex = on ? 0 : -1;   // one tab stop; arrow keys move between the tabs
    });
    $('chart-panel').setAttribute('aria-labelledby', 'tab-' + S.chart);
    $('p-mode').value = S.pMode;
    if (S.pMode === 'alt') {
      $('p-label').textContent = tr('altitude');
      $('p-unit').textContent = U.sym('len');
      $('p-val').value = fmtInput(U.to('len', S.altitude), 0);
    } else {
      $('p-label').textContent = tr('pressure');
      $('p-unit').textContent = U.sym('press');
      $('p-val').value = fmtInput(U.to('press', S.p), U.decimals('press'));
    }
    updatePressureInfo();
    $('r-tmin').value = fmtInput(U.to('temp', S.range.tMin), 1);
    $('r-tmax').value = fmtInput(U.to('temp', S.range.tMax), 1);
    $('r-wmax').value = fmtInput(U.to('hum', S.range.Wmax), U.decimals('hum'));
    document.querySelectorAll('.u-temp').forEach(e => { e.textContent = U.sym('temp'); });
    document.querySelectorAll('.u-hum').forEach(e => { e.textContent = U.sym('hum'); });
    const lines = S.lines[S.chart];
    document.querySelectorAll('[data-line]').forEach(cb => { cb.checked = !!lines[cb.dataset.line]; });
    $('en-cat').value = S.enCat;
    $('project-name').value = S.project || '';
    $('print-what').value = S.printWhat === 'both' ? 'both' : 'current';
    $('print-orient').value = S.printOrient;
    document.querySelectorAll('.hx-only').forEach(e => { e.hidden = S.chart !== 'hx'; });
    $('vol-label').textContent = tr(S.chart === 'hx' ? 'lnDens' : 'lnVol');
    $('opt-connect').checked = S.connect;
    $('opt-click').checked = S.clickAdd;
    $('num-fmt').value = S.numFmt;
    $('sum-range').textContent = `${fmt(U.to('temp', S.range.tMin), 0)} … ${fmt(U.to('temp', S.range.tMax), 0)} ${U.sym('temp')}`;
    const preset = Object.keys(PRESETS).find(n => Object.keys(PRESETS[n]).every(k => S.units[k] === PRESETS[n][k]));
    $('sum-units').textContent = `${tr(preset ? 'sum' + preset : 'sumMixed')}, ${S.numFmt === 'de-DE' ? '1.234,56' : '1,234.56'}`;
    // the unit preset that matches the current units is shown as pressed (none when units are mixed)
    document.querySelectorAll('[data-preset]').forEach(b => {
      const pr = PRESETS[b.dataset.preset];
      b.setAttribute('aria-pressed', Object.keys(pr).every(k => S.units[k] === pr[k]) ? 'true' : 'false');
    });
  }
  function updatePressureInfo() {
    const p = pressure();
    $('sum-p').textContent = `${fmt(U.to('press', p), U.decimals('press'))} ${U.sym('press')}`;
    $('p-info').textContent = S.pMode === 'alt'
      ? `p = ${fmt(U.to('press', p), U.decimals('press'))} ${U.sym('press')}`
      : tr('altInfo', { z: `${fmt(U.to('len', P.altitudeFromPressure(p)), 0)} ${U.sym('len')}` });
  }

  function applyRange() {
    const tMin = U.from('temp', parseNum($('r-tmin').value));
    const tMax = U.from('temp', parseNum($('r-tmax').value));
    const Wmax = U.from('hum', parseNum($('r-wmax').value));
    const tBoil = P.tsatFromP(pressure());
    let err = '';
    if (![tMin, tMax, Wmax].every(isFinite)) err = 'errRangeNum';
    else if (tMax - tMin < 5) err = 'errRangeSpan';
    else if (tMin < -60) err = 'errRangeTmin';
    else if (tMax > Math.min(120, tBoil + 20)) err = 'errRangeTmax';
    else if (Wmax <= 0.001 || Wmax > 0.5) err = 'errRangeW';
    msg('range-msg', err ? tr(err) : '');
    if (err) return;
    S.range = { tMin, tMax, Wmax };
    refresh();
  }

  /* ---------- zoom and pan (the chart range; x always starts at 0) ---------- */
  const rnd = (v, k) => Math.round(v / k) * k;
  /** Set the chart range, kept inside the limits the range form allows. */
  function setRange(tMin, tMax, Wmax) {
    const lo = -60, hi = Math.min(120, P.tsatFromP(pressure()) + 20);
    const span = Math.max(5, Math.min(tMax - tMin, hi - lo));
    tMin = Math.min(Math.max(tMin, lo), hi - span);
    S.range = { tMin: rnd(tMin, 0.1), tMax: rnd(tMin + span, 0.1), Wmax: rnd(Math.min(0.5, Math.max(0.002, Wmax)), 0.0001) };
    msg('range-msg', '');
    syncControls();
    refresh();
  }
  /** f < 1 zooms in, f > 1 out: around the middle of the temperature range, x from 0. */
  function zoom(f) {
    const r = S.range, c = (r.tMin + r.tMax) / 2, h = (r.tMax - r.tMin) / 2 * f;
    setRange(c - h, c + h, r.Wmax * f);
  }
  const resetView = () => setRange(DEFAULTS.range.tMin, DEFAULTS.range.tMax, DEFAULTS.range.Wmax);

  /* ---------- chart interaction ---------- */
  function svgPoint(evt) {
    const svg = $('chart');
    const pt = svg.createSVGPoint();
    pt.x = evt.clientX; pt.y = evt.clientY;
    return pt.matrixTransform(svg.getScreenCTM().inverse());
  }
  function dataAt(evt) {
    if (!mapping) return null;
    const sp = svgPoint(evt);
    const b = mapping.box;
    if (sp.x < b.x0 || sp.x > b.x1 || sp.y < b.y0 || sp.y > b.y1) return null;
    const d = mapping.inv(sp.x, sp.y);
    if (!isFinite(d.t) || !isFinite(d.W) || d.W < 0) return null;
    return d;
  }

  function showTooltip(evt, d) {
    const tip = $('tooltip');
    if (!d) { tip.hidden = true; return; }
    const p = pressure();
    let html;
    if (d.W > P.wsat(d.t, p)) {
      // fog region: d.t already lies on the fog isotherm (the chart mappings are fog-aware)
      const s = P.state(d.t, d.W, p);
      html = `<b>${esc(tr('fogRegion'))}</b><br>t = <b>${fmt(U.to('temp', s.t), 1)}</b> ${U.sym('temp')} &nbsp; φ = 100 %<br>x = ${fmt(U.to('hum', s.W), U.decimals('hum'))} ${U.sym('hum')}` +
        `<br>h = ${fmt(U.to('enth', s.h), U.decimals('enth'))} ${U.sym('enth')}<br>${esc(tr('liquid'))}: <b>${fmt(U.to('hum', s.liq), U.decimals('hum'))}</b> ${U.sym('hum')}`;
      if (d.note) html += `<br><b class="tip-warn">${esc(d.note)}</b>`;
    } else {
      const s = P.state(d.t, d.W, p);
      html = `t = <b>${fmt(U.to('temp', s.t), 1)}</b> ${U.sym('temp')} &nbsp; φ = <b>${fmt(s.RH * 100, 1)}</b> %<br>` +
        `x = ${fmt(U.to('hum', s.W), U.decimals('hum'))} ${U.sym('hum')}<br>` +
        `h = ${fmt(U.to('enth', s.h), U.decimals('enth'))} ${U.sym('enth')}<br>` +
        `t<sub>wb</sub> = ${fmt(U.to('temp', s.twb), 1)} &nbsp; t<sub>dp</sub> = ${fmt(U.to('temp', s.tdp), 1)} ${U.sym('temp')}<br>` +
        `v = ${fmt(U.to('vol', s.v), U.decimals('vol'))} ${U.sym('vol')} &nbsp; ρ = ${fmt(U.to('dens', s.rho), U.decimals('dens'))} ${U.sym('dens')}`;
      if (d.note) html += `<br><b class="tip-warn">${esc(d.note)}</b>`;
    }
    tip.innerHTML = html;
    tip.hidden = false;
    const wrap = $('chart').parentElement.getBoundingClientRect();
    const box = $('chart').parentElement;
    let x = evt.clientX - wrap.left + box.scrollLeft + 16, y = evt.clientY - wrap.top + box.scrollTop + 16;
    if (x - box.scrollLeft + tip.offsetWidth > wrap.width - 4) x = evt.clientX - wrap.left + box.scrollLeft - tip.offsetWidth - 12;
    if (y + tip.offsetHeight > wrap.height - 4) y = evt.clientY - wrap.top - tip.offsetHeight - 12;
    x = Math.max(box.scrollLeft + 4, Math.min(x, box.scrollLeft + wrap.width - tip.offsetWidth - 4));   // stay inside the visible part of the chart box
    tip.style.left = x + 'px';
    tip.style.top = y + 'px';
  }

  let drag = null; // {idx, moved}
  let view = null;  // pan or rectangle zoom on the empty chart: {x, y (view units), cx, cy, range, rect, moved}
  let viewFrame = 0;
  let suppressClick = false;
  let pickedAt = -1e9;   // time of the last point picked by a click (its click event is then ignored)

  /** Pressure rise [Pa] of a fan step that heats the air from prev to temperature t. */
  function fanDpFor(st, prev, t) {
    const one = P.fanOutlet(prev, 1000, st.eta, pressure()) - prev.t;   // proportional to the pressure rise
    return Math.max(0, Math.round((t - prev.t) / one * 1000));
  }
  /**
   * Dragging a process step point: only its target changes (t, W, φ, bypass factor, heat recovery efficiency, fan rise, sensible room load), the point
   * stays on its process. val for the pointer position d (SI), or NaN when the target has no meaning there.
   */
  function dragTarget(pt, prev, q, d) {
    const st = pt.step, p = pressure(), Ws = P.wsat(d.t, p);
    switch (st.key) {
      case 't': case 'adpT': return d.t;
      case 'W': return Math.max(0, d.W);
      case 'RH': return Math.max(0.01, Math.min(1, P.relHum(d.t, Math.min(Math.max(0, d.W), Ws), p)));
      case 'fanDt': return Math.max(0, d.t - prev.t);
      case 'fanDp': return fanDpFor(st, prev, d.t);
      case 'roomQs': return massFlow(q) * (1.006 + 1.86 * (prev.W + pt.W) / 2) * (d.t - prev.t);   // the latent load stays
      case 'adpBf': {
        const A = P.adpPoint(prev, st.adp, p), h0 = P.enthalpy(prev.t, prev.W), t = Math.min(prev.t, Math.max(A.t, d.t));
        const bf = P.bisect(k => P.tFromHW(A.h + k * (h0 - A.h), A.W + k * (prev.W - A.W)) - t, 0, 1, 1e-12);
        return Math.min(0.99, Math.max(0, bf));
      }
      case 'hrEff': {
        if (!isFinite(st.tRef) || Math.abs(st.tRef - prev.t) < 1e-9) return NaN;
        if (st.type !== 'hr') return Math.min(1, Math.max(0.01, (d.t - prev.t) / (st.tRef - prev.t)));
        let o;
        try { o = hrOpts(st, q); } catch (e) { return NaN; }
        const tOf = v => P.heatRecovery(prev, v, hrOther(st), p, o).t, lo = tOf(0.01), hi = tOf(1);
        if ((d.t - lo) * (d.t - hi) > 0) return Math.abs(d.t - lo) < Math.abs(d.t - hi) ? 0.01 : 1;
        return P.bisect(v => tOf(v) - d.t, 0.01, 1, 1e-6);
      }
    }
    return NaN;
  }
  /** Set the target of a step to val; if the process cannot reach it, go as near as it can (bisection towards the old value). Returns false when nothing works. */
  function setStepTarget(pt, prev, q, val) {
    const st = pt.step, ok = v => { try { calcPoint(Object.assign({}, pt, { step: Object.assign({}, st, { val: v }) }), prev, q); return true; } catch (e) { return false; } };
    if (ok(val)) { st.val = val; return true; }
    let good = st.val, bad = val;
    if (!ok(good)) return false;
    for (let i = 0; i < 30; i++) { const m = (good + bad) / 2; if (ok(m)) good = m; else bad = m; }
    st.val = good;
    return true;
  }
  /** Round the target of a step to the number shown in its row (not a long fraction) if the process still works. */
  function tidyTarget(pt) {
    if (!pt || !pt.step) return;
    const st = pt.step, r = fromDisp(st.key, +toDisp(st.key, st.val).toFixed(decOf(st.key)));
    const q = seqOfPoint(pt.id), prev = ptById(q.pts[q.pts.indexOf(pt.id) - 1]);
    if (r !== st.val) { const old = st.val; st.val = r; try { calcPoint(pt, prev, q); } catch (e) { st.val = old; } }
  }
  /** Put a point at the wanted state: a step point only along its target, a fixed state freely (kept on or below saturation). */
  function placePoint(pt, want) {
    if (pt.mix) return false;   // a mixture follows its streams
    const q = seqOfPoint(pt.id);
    if (pt.step) {
      const prev = ptById(q.pts[q.pts.indexOf(pt.id) - 1]), v = dragTarget(pt, prev, q, want);
      return isFinite(v) && setStepTarget(pt, prev, q, v);
    }
    pt.t = want.t; pt.W = Math.max(0, want.W);   // also a fog state
    delete pt.keys;
    return true;
  }
  /**
   * Moving a line (from point A to point B) by the pointer, which has moved from d0 to d: A is moved as when it is dragged
   * (only along its target); B then goes where it keeps A→B in direction and length, as far as its own process allows.
   */
  function moveSegment(sd, d) {
    const A = ptById(sd.aId), B = ptById(sd.bId);
    if (!A || !B) return false;
    const dt = d.t - sd.d0.t, dW = d.W - sd.d0.W;
    const snap = [A, B].map(x => ({ x, t: x.t, W: x.W, val: x.step && x.step.val, keys: x.keys }));
    const okA = placePoint(A, { t: sd.A0.t + dt, W: sd.A0.W + dW });
    recalcAll();
    const okB = placePoint(B, { t: A.t + (sd.B0.t - sd.A0.t), W: A.W + (sd.B0.W - sd.A0.W) });
    recalcAll();
    // the line stops when one of its ends would leave the chart
    const r = S.range, out = x => x.t < r.tMin || x.t > r.tMax || x.W > r.Wmax;
    if (out(A) || out(B)) {
      for (const o of snap) { o.x.t = o.t; o.x.W = o.W; if (o.x.step) o.x.step.val = o.val; if (o.keys) o.x.keys = o.keys; }
      recalcAll();
      return false;
    }
    return okA || okB;
  }
  function setupChartEvents() {
    const svg = $('chart');
    svg.addEventListener('pointerdown', e => {
      const c = e.target.closest && e.target.closest('circle.pt, circle.pt-hit');
      const sh = !c && e.target.closest && e.target.closest('path.seg-hit');
      if (sh && e.button === 0) {
        const A = S.points[+sh.dataset.a], B = S.points[+sh.dataset.b], d0 = dataAt(e);
        if (A && B && d0) {
          drag = { seg: true, aId: A.id, bId: B.id, A0: { t: A.t, W: A.W }, B0: { t: B.t, W: B.W }, d0, idx: +sh.dataset.b, moved: false, x: e.clientX, y: e.clientY };
          svg.setPointerCapture(e.pointerId);
          e.preventDefault();
          return;
        }
      }
      if (!c) {
        // empty plot area: a drag pans the temperature range, Shift + drag zooms into a rectangle
        if (!mapping || e.button !== 0) return;
        const sp = svgPoint(e), b = mapping.box;
        if (sp.x < b.x0 || sp.x > b.x1 || sp.y < b.y0 || sp.y > b.y1) return;
        view = { x: sp.x, y: sp.y, cx: e.clientX, cy: e.clientY, range: Object.assign({}, S.range), rect: e.shiftKey, moved: false, id: e.pointerId };
        return;
      }
      const pd = S.points[+c.dataset.idx];
      if (!pd) return;
      drag = { idx: +c.dataset.idx, id: pd.id, moved: false, hadStep: !!(pd.step || pd.mix), byTarget: !!pd.step, x: e.clientX, y: e.clientY };
      svg.setPointerCapture(e.pointerId);
      e.preventDefault();
    });
    svg.addEventListener('pointermove', e => {
      if (view) {
        if (!view.moved && Math.hypot(e.clientX - view.cx, e.clientY - view.cy) < 4) return;
        if (!view.moved) { view.moved = true; svg.setPointerCapture(view.id); svg.classList.add('panning'); $('tooltip').hidden = true; }
        const sp = svgPoint(e), b = mapping.box;
        if (view.rect) {
          let r = svg.querySelector('#zoom-rect');
          if (!r) { r = document.createElementNS('http://www.w3.org/2000/svg', 'rect'); r.id = 'zoom-rect'; svg.appendChild(r); }
          const x = Math.max(b.x0, Math.min(b.x1, sp.x)), y = Math.max(b.y0, Math.min(b.y1, sp.y));
          r.setAttribute('x', Math.min(x, view.x)); r.setAttribute('y', Math.min(y, view.y));
          r.setAttribute('width', Math.abs(x - view.x)); r.setAttribute('height', Math.abs(y - view.y));
          view.x2 = x; view.y2 = y;
          return;
        }
        const r0 = view.range, span = r0.tMax - r0.tMin;
        const dt = S.chart === 'psy' ? -(sp.x - view.x) / (b.x1 - b.x0) * span : (sp.y - view.y) / (b.y1 - b.y0) * span;
        const lo = -60, hi = Math.min(120, P.tsatFromP(pressure()) + 20);
        const tMin = Math.min(Math.max(r0.tMin + dt, lo), hi - span);
        S.range = { tMin, tMax: tMin + span, Wmax: r0.Wmax };
        if (!viewFrame) viewFrame = requestAnimationFrame(() => { viewFrame = 0; renderChart(); });
        return;
      }
      const d = dataAt(e);
      if (drag) {
        // a click with a small jitter is a click (it picks the point), not a drag
        if (!drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 4) return;
        if (drag.seg) {
          if (d && moveSegment(drag, d)) { drag.moved = true; renderChart(); }
          const bp = ptById(drag.bId);
          showTooltip(e, d && bp && { t: bp.t, W: bp.W });
          return;
        }
        if (d && drag.byTarget) {
          // a process step point moves only along its target (t: with the pointer's temperature, φ: with its humidity …)
          const pt = ptById(drag.id), q = seqOfPoint(pt.id), prev = ptById(q.pts[q.pts.indexOf(pt.id) - 1]);
          const v = dragTarget(pt, prev, q, d);
          if (isFinite(v) && setStepTarget(pt, prev, q, v)) { drag.warn = recalcAll(); drag.moved = true; renderChart(); }
        } else if (d) {
          const pt = ptById(drag.id);
          pt.t = d.t;   // also in the fog region (a fog state)
          pt.W = Math.max(0, d.W);
          delete pt.keys;   // shown as t and φ from now on
          if (pt.step || pt.mix) {
            // moved by hand: a fixed state from now on (a mixing step's own second stream goes with its recipe)
            const aux = ownAux(pt);
            if (aux) S.points = S.points.filter(x => x !== aux);
            delete pt.step;
            delete pt.mix;
          }
          drag.idx = idxOf(pt.id);
          drag.warn = recalcAll();
          drag.moved = true;
          renderChart();
        }
        const dp = ptById(drag.id);
        showTooltip(e, d && { t: dp.t, W: dp.W, note: drag.sat ? tr('tipSat') : '' });
        return;
      }
      showTooltip(e, d);
    });
    const endDrag = e => {
      if (!drag) return;
      if (!drag.moved && e.type === 'pointerup') {
        // pointer capture sends the click to the chart, not to the point: pick the point here
        pickedAt = performance.now();
        const idx = drag.idx;   // (a click on a line opens the row of the point it leads to)
        drag = null;
        revealPoint(idx);
        return;
      }
      if (drag.moved && drag.seg) {
        suppressClick = true;
        const A = ptById(drag.aId), B = ptById(drag.bId);
        tidyTarget(A); tidyTarget(B);
        const w = recalcAll();
        msg('chart-msg', [tr('msgDragLine', { a: name(idxOf(drag.aId)), b: name(idxOf(drag.bId)) })].concat(w).join(' '), !w.length);
        restructured();
        refresh();
      } else if (drag.moved) {
        suppressClick = true;
        // tell the user what happened: a step point that is dragged keeps its place, not its recipe
        const pt = ptById(drag.id);
        let notes;
        if (drag.byTarget && pt && pt.step) {
          tidyTarget(pt);
          notes = [tr('msgDragTarget', { n: name(drag.idx), s: stepText(pt) })];
        } else notes = drag.hadStep ? [tr('msgDragFixed', { n: name(drag.idx) })] : [];
        if (drag.sat) notes.push(tr('msgDragSat', { n: name(drag.idx) }));
        msg('chart-msg', notes.concat(drag.warn || []).join(' '), !drag.sat && !(drag.warn && drag.warn.length));
        restructured();
        refresh();
      }
      drag = null;
    };
    const endView = e => {
      if (!view) return;
      const v = view;
      view = null;
      svg.classList.remove('panning');
      if (!v.moved) return;   // a plain click: handled by the click event
      suppressClick = true;
      const zr = svg.querySelector('#zoom-rect');
      if (zr) zr.remove();
      if (e.type === 'pointercancel') { S.range = v.range; renderChart(); return; }
      if (v.rect) {
        if (!(Math.abs(v.x2 - v.x) > 10 && Math.abs(v.y2 - v.y) > 10)) return;
        const b = mapping.box;
        if (S.chart === 'psy') {
          const t1 = mapping.inv(v.x, b.y1).t, t2 = mapping.inv(v.x2, b.y1).t;
          setRange(Math.min(t1, t2), Math.max(t1, t2), mapping.inv(b.x0, Math.min(v.y, v.y2)).W);
        } else {
          const t1 = mapping.inv(b.x0, v.y).t, t2 = mapping.inv(b.x0, v.y2).t;   // at x = 0 the isotherms meet the y axis
          setRange(Math.min(t1, t2), Math.max(t1, t2), mapping.inv(Math.max(v.x, v.x2), b.y1).W);
        }
        return;
      }
      setRange(S.range.tMin, S.range.tMax, S.range.Wmax);   // rounds, updates the range fields and saves
    };
    svg.addEventListener('pointerup', e => { endView(e); endDrag(e); });
    svg.addEventListener('pointercancel', e => { endView(e); endDrag(e); });
    svg.addEventListener('pointerleave', () => { if (!drag) $('tooltip').hidden = true; });
    svg.addEventListener('click', e => {
      if (suppressClick) { suppressClick = false; return; }
      if (performance.now() - pickedAt < 600) return;
      const c = e.target.closest && e.target.closest('circle.pt, circle.pt-hit');
      if (c) { revealPoint(+c.dataset.idx); return; }
      if (!S.clickAdd) return;
      addStartAt(dataAt(e));
    });
    setupKeyboardCursor();
  }
  function addStartAt(d) {
    if (!d) return;
    addSequence(d.t, d.W);
  }

  /* ---------- keyboard cursor: read the air properties anywhere in the chart without a mouse ---------- */
  let kbPos = null;   // {x, y} in chart (SVG) units, null = cursor hidden
  function kbData() {
    if (!kbPos || !mapping) return null;
    const b = mapping.box;
    if (kbPos.x < b.x0 || kbPos.x > b.x1 || kbPos.y < b.y0 || kbPos.y > b.y1) return null;
    const d = mapping.inv(kbPos.x, kbPos.y);
    return isFinite(d.t) && isFinite(d.W) && d.W >= 0 ? d : null;
  }
  function kbShow() {
    const svg = $('chart');
    let g = svg.querySelector('#kb-cursor');
    if (!kbPos || !mapping) { if (g) g.remove(); return; }
    if (!g) {
      g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
      g.id = 'kb-cursor';
      g.setAttribute('pointer-events', 'none');
      g.innerHTML = '<circle r="9" fill="none" stroke="#fff" stroke-width="4"/><circle r="9" fill="none" stroke="#000" stroke-width="1.8"/>' +
        '<path d="M-14 0H-4M4 0H14M0 -14V-4M0 4V14" stroke="#fff" stroke-width="4"/><path d="M-14 0H-4M4 0H14M0 -14V-4M0 4V14" stroke="#000" stroke-width="1.8"/>';
      svg.appendChild(g);
    }
    g.setAttribute('transform', `translate(${kbPos.x} ${kbPos.y})`);
    const m = svg.getScreenCTM();
    if (!m) return;
    const pt = svg.createSVGPoint();
    pt.x = kbPos.x; pt.y = kbPos.y;
    const sp = pt.matrixTransform(m);
    showTooltip({ clientX: sp.x, clientY: sp.y }, kbData());
  }
  function setupKeyboardCursor() {
    const panel = $('chart-panel');
    panel.addEventListener('keydown', e => {
      if (e.target !== panel || e.ctrlKey || e.metaKey || e.altKey) return;
      const step = e.shiftKey ? 40 : 10;
      const dir = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
      if (dir && mapping) {
        e.preventDefault();
        const b = mapping.box;
        if (!kbPos) {
          // start at a normal room state inside the chart (not in the fog region)
          const t0 = Math.max(S.range.tMin, Math.min(20, S.range.tMax)), W0 = 0.4 * P.wsat(t0, pressure());
          const [x0, y0] = mapping.xy(t0, W0);
          kbPos = { x: Math.max(b.x0, Math.min(b.x1, x0)), y: Math.max(b.y0, Math.min(b.y1, y0)) };
        } else kbPos = { x: Math.max(b.x0, Math.min(b.x1, kbPos.x + dir[0] * step)), y: Math.max(b.y0, Math.min(b.y1, kbPos.y + dir[1] * step)) };
        kbShow();
      } else if (e.key === '+' || e.key === '=' || e.key === '-' || e.key === '0') {
        e.preventDefault();
        if (e.key === '0') resetView(); else zoom(e.key === '-' ? 1.4 : 1 / 1.4);
      } else if (e.key === 'Enter' && kbPos && S.clickAdd) {
        e.preventDefault();
        addStartAt(kbData());
      } else if (e.key === 'Escape' && kbPos) {
        e.stopPropagation();
        kbPos = null;
        kbShow();
        $('tooltip').hidden = true;
      }
    });
    panel.addEventListener('blur', () => { if (kbPos) { kbPos = null; kbShow(); $('tooltip').hidden = true; } });
  }

  /* ---------- exports ---------- */
  function download(blob, filename) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }
  function svgString() {
    const svg = $('chart').cloneNode(true);
    svg.querySelectorAll('#preview-layer, #kb-cursor').forEach(n => n.remove());
    const foot = svg.querySelector('.foot');
    if (foot) foot.textContent += ' · ' + today();   // an exported picture says when it was made
    svg.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    svg.setAttribute('width', Chart.VW);
    svg.setAttribute('height', Chart.VH);
    return '<?xml version="1.0" encoding="UTF-8"?>\n' + new XMLSerializer().serializeToString(svg);
  }
  const fileBase = () => (S.project ? fileSlug('') + '-' : '') + (S.chart === 'hx' ? 'hx-diagram' : 'psychrometric-chart');

  function exportPNG() {
    const img = new Image();
    const url = URL.createObjectURL(new Blob([svgString()], { type: 'image/svg+xml;charset=utf-8' }));
    img.onload = () => {
      const k = 2;
      const c = document.createElement('canvas');
      c.width = Chart.VW * k; c.height = Chart.VH * k;
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, c.width, c.height);
      ctx.drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      c.toBlob(b => download(b, fileBase() + '.png'), 'image/png');
    };
    img.src = url;
  }

  function exportCSV() {
    const p = pressure();
    const sep = S.numFmt === 'de-DE' ? ';' : ',';
    const num = (v, d) => {
      const s = isFinite(v) ? (Math.abs(v) < 0.5 * Math.pow(10, -d) ? 0 : v).toFixed(d) : '';   // no "-0.00"
      return S.numFmt === 'de-DE' ? s.replace('.', ',') : s;
    };
    const q = s => '"' + String(s).replace(/"/g, '""') + '"';
    const cols = [['t', 't', 'temp'], ['phi', 'RH', null], ['x', 'W', 'hum'], ['h', 'h', 'enth'], ['t_wb', 'twb', 'temp'],
      ['t_dp', 'tdp', 'temp'], ['v', 'v', 'vol'], ['rho', 'rho', 'dens'], ['p_w', 'pw', 'press']];
    // header block: what was calculated, when, at which pressure and how
    const lines = [];
    const meta = (k, v) => lines.push(`${q(k)}${sep}${v}`);
    if (S.project) meta(tr('lblProject'), q(S.project));
    meta(tr('printDate'), q(today()));
    meta(tr('pressure'), `${num(U.to('press', p), U.decimals('press'))}${sep}${q(U.sym('press'))}`);
    if (S.pMode === 'alt') meta(tr('altitude'), `${num(U.to('len', S.altitude), 0)}${sep}${q(U.sym('len'))}`);
    meta(tr('lblMethod'), q(tr('method')));
    meta(tr('lblVersion'), q(VERSION));
    lines.push('');
    lines.push(['#', q(tr('name'))].concat(cols.map(([n, , qq]) => q(`${n} [${qq ? U.sym(qq) : '%'}]`)), q(`${tr('liquid')} [${U.sym('hum')}]`)).join(sep));
    S.points.forEach((pt, i) => {
      const s = P.state(pt.t, pt.W, p);
      const vals = cols.map(([, k, qq]) => (qq ? num(U.to(qq, s[k]), U.decimals(qq)) : num(s.RH * 100, 1)));
      // liquid water (ice) of a fog state, empty for unsaturated air
      lines.push([i + 1, q(pt.name || '')].concat(vals, s.liq >= FOG_MIN ? num(U.to('hum', s.liq), U.decimals('hum')) : '').join(sep));
    });
    // process tables: the same columns as on screen, with the air flow of each sequence
    const pu = U.sym('power'), pd = U.decimals('power');
    for (const sq of S.seqs) {
      if (sq.egg || sq.pts.length < 2) continue;
      const m = massFlow(sq);
      lines.push('');
      lines.push(q(seqName(sq)));
      meta(tr('seqTypeLbl'), q(seqTypeName(sq)));
      if (sq.flow.val > 0) meta(tr('airflowTitle'), `${num(U.to('flow', sq.flow.val), U.decimals('flow'))}${sep}${q(U.sym('flow'))}`);
      if (isFinite(m)) meta(tr('csvMassFlow'), `${num(m, 4)}${sep}${q('kg/s')}`);
      lines.push([q(tr('process')), q(tr('kindCol')), q(`Δt [${U.sym('temp')}]`), q(`Δx [${U.sym('hum')}]`), q(`Δh [${U.sym('enth')}]`),
        q('SHR'), q(`Δh/Δx [${U.sym('enth')}]`), q(`${tr('qTot')} [${pu}]`), q(`${tr('qSens')} [${pu}]`), q(`${tr('qLat')} [${pu}]`),
        q(`${tr('water')} [${U.sym('water')}]`), q(`ADP [${U.sym('temp')}]`), q('BF')].join(sep));
      for (let k = 1; k < sq.pts.length; k++) {
        const a = S.points[idxOf(sq.pts[k - 1])], b = S.points[idxOf(sq.pts[k])];
        const dt = b.t - a.t, dW = b.W - a.W;
        const dh = P.hTotal(b.t, b.W, p) - P.hTotal(a.t, a.W, p);
        const dhs = (1.006 + 1.86 * (a.W + b.W) / 2) * dt;   // as in the process table on screen
        const mixing = !!b.mix;   // adiabatic: no heat or water flow
        const c = isCoil(a, b) ? P.coilADP(a, b, p) : null;
        const pw = v => (isFinite(m) && !mixing ? num(U.to('power', m * v), pd) : '');
        lines.push([q(`${ptErr.has(b.id) ? '! ' : ''}${nameById(sq.pts[k - 1])} -> ${nameById(sq.pts[k])}`), q(mixing ? tr('btnMix') : procName(a, b)),
          num(U.toDelta('temp', dt), 1), num(U.toDelta('hum', dW), U.decimals('hum')), num(U.toDelta('enth', dh), U.decimals('enth')),
          Math.abs(dh) > 1e-9 ? num(dhs / dh, 2) : '', Math.abs(dW) > 1e-9 ? num(U.toDelta('enth', dh / dW), 0) : '',
          pw(dh), pw(dhs), pw(dh - dhs), isFinite(m) && !mixing ? num(U.to('water', m * dW), U.decimals('water')) : '',
          c ? num(U.to('temp', c.t), 1) : '', c ? num(c.bf, 2) : ''].join(sep));
      }
    }
    download(new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' }), fileSlug('psychrometric') + '-points.csv');
  }

  /* ---------- two-click confirmation (browser confirm() is blocked in some embeds) ---------- */
  const confirmTimers = new WeakMap();
  /** First click arms the button and shows `armedText`; a second click within 4 s returns true. */
  function confirmClick(btn, armedText, idleText, srText) {
    if (confirmTimers.has(btn)) {
      clearTimeout(confirmTimers.get(btn));
      confirmTimers.delete(btn);
      btn.textContent = idleText;
      return true;
    }
    btn.textContent = armedText;
    $('sr-status').textContent = srText || armedText;   // the changed button text alone is not announced
    confirmTimers.set(btn, setTimeout(() => { confirmTimers.delete(btn); btn.textContent = idleText; }, 4000));
    return false;
  }

  /* ---------- wiring ---------- */
  /* ---------- easter egg: type OBELIKS ---------- */
  /** Menhir outline, upright with height 1 – irregular stone, rounded top. */
  const MENHIR = [[-0.12, 0], [0.02, -0.015], [0.14, 0.02], [0.165, 0.25], [0.15, 0.5], [0.12, 0.75], [0.07, 0.93],
    [0, 1], [-0.07, 0.95], [-0.115, 0.78], [-0.15, 0.5], [-0.155, 0.24]];
  function dropMenhir() {
    if (!mapping) return;
    // drawn in screen space of the current chart, in its dry corner (no fog there)
    const B = mapping.box, pw = B.x1 - B.x0, ph = B.y1 - B.y0;
    const lean = 28 * Math.PI / 180;                // leaned over, as when carried on the back
    const xy = MENHIR.map(([x, y]) => [0.8 * x * Math.cos(lean) + y * Math.sin(lean), -0.8 * x * Math.sin(lean) + y * Math.cos(lean)]);
    const xs = xy.map(v => v[0]), ys = xy.map(v => v[1]);
    const x0 = Math.min(...xs), y0 = Math.min(...ys);
    const sc = Math.min(0.3 * pw / (Math.max(...xs) - x0), 0.5 * ph / (Math.max(...ys) - y0));
    const [fx, fy] = S.chart === 'hx' ? [0.08, 0.42] : [0.6, 0.06];   // lower-left corner of the stone, fraction of the plot
    const p = pressure();
    const ids = xy.map(([x, y]) => {
      const q = mapping.inv(B.x0 + fx * pw + (x - x0) * sc, B.y1 - fy * ph - (y - y0) * sc);
      const W = Math.max(0, Math.min(q.W, 0.97 * P.wsat(q.t, p)));
      const pt = addPoint(q.t, W, '');
      pt.deco = true;
      return pt.id;
    });
    const q = newSeq(ids.concat(ids[0]));
    q.name = tr('menhir');
    q.egg = true;
    restructured();
    msg('seq-msg', tr('menhirMsg'), true);
    refresh();
  }

  function wire() {
    $('btn-undo').addEventListener('click', undo);
    $('btn-redo').addEventListener('click', redo);
    document.addEventListener('keydown', e => {
      // Esc: close the chart tooltip and cancel an edit in progress
      if (e.key === 'Escape') { $('tooltip').hidden = true; return; }
      // Ctrl+Z / Ctrl+Y / Ctrl+Shift+Z – text fields keep their own undo
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const t = e.target;
      if (t && (t.tagName === 'TEXTAREA' || (t.tagName === 'INPUT' && t.type === 'text'))) return;
      const k = e.key.toLowerCase();
      if (k === 'z' && !e.shiftKey) { e.preventDefault(); undo(); }
      else if (k === 'y' || (k === 'z' && e.shiftKey)) { e.preventDefault(); redo(); }
    });
    // a message belongs to the last action: clear it when the user starts the next input there
    document.querySelector('aside').addEventListener('input', e => {
      if (e.target.closest('#seq-list')) return;   // the list marks its own fields
      const sec = e.target.closest('section');
      const m = sec && sec.querySelector(':scope > .msg, :scope > details > .msg');
      if (m && m.textContent) m.textContent = '';
      if (e.target.getAttribute('aria-invalid')) { e.target.removeAttribute('aria-invalid'); describedBy(e.target, ''); }
    });
    let eggBuf = '';
    document.addEventListener('keydown', e => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.key.length !== 1) return;
      eggBuf = (eggBuf + e.key.toUpperCase()).slice(-7);
      if (eggBuf === 'OBELIKS') { eggBuf = ''; dropMenhir(); }
    });
    $('lang').addEventListener('change', () => {
      S.lang = $('lang').value;
      document.querySelectorAll('.msg').forEach(m => { m.textContent = ''; });   // old messages would stay in the previous language
      applyLanguage();
      refresh();
    });
    document.querySelectorAll('.tabs button').forEach(b => b.addEventListener('click', () => {
      S.chart = b.dataset.chart;
      syncControls();
      refresh();
    }));
    $('tab-hx').parentElement.addEventListener('keydown', e => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
      e.preventDefault();
      const next = S.chart === 'psy' ? 'hx' : 'psy';
      const target = e.key === 'Home' ? 'hx' : e.key === 'End' ? 'psy' : next;   // tab order: h–x, then t–x
      $('tab-' + target).click();
      $('tab-' + target).focus();
    });


    // sequence list
    $('btn-add-seq').addEventListener('click', () => addSequence(25, P.wFromRH(25, 0.5, pressure())));
    $('seq-list').addEventListener('click', onListClick);
    $('seq-list').addEventListener('input', onListInput);
    $('seq-list').addEventListener('change', onListChange);
    $('seq-list').addEventListener('keydown', e => {
      // Enter in a field: take it (like leaving the field)
      if (e.key === 'Enter' && e.target.type === 'text') { e.preventDefault(); save(); }
    });

    $('p-mode').addEventListener('change', () => {
      S.pMode = $('p-mode').value;
      if (S.pMode === 'p') S.p = P.pressureFromAltitude(S.altitude);
      else S.altitude = Math.max(0, Math.round(P.altitudeFromPressure(S.p)));
      syncControls();
      refresh();
    });
    $('p-val').addEventListener('change', () => {
      const v = parseNum($('p-val').value);
      if (S.pMode === 'alt') {
        const z = U.from('len', v);
        if (!(z >= -500 && z <= 9000)) { msg('p-msg', tr('errAlt')); return; }
        S.altitude = z;
      } else {
        const p = U.from('press', v);
        if (!(p >= 30000 && p <= 120000)) { msg('p-msg', tr('errP')); return; }
        S.p = p;
      }
      updatePressureInfo();
      // steps defined by φ or x give other states at another pressure; warnings go next to the field
      msg('p-msg', recalcAll().join(' '));
      refresh();
    });

    for (const id of ['r-tmin', 'r-tmax', 'r-wmax']) $(id).addEventListener('change', applyRange);
    $('btn-zoom-in').addEventListener('click', () => zoom(1 / 1.4));
    $('btn-zoom-out').addEventListener('click', () => zoom(1.4));
    $('btn-zoom-reset').addEventListener('click', resetView);
    $('btn-range-reset').addEventListener('click', resetView);
    $('en-cat').addEventListener('change', () => { S.enCat = $('en-cat').value; refresh(); });
    document.querySelectorAll('[data-line]').forEach(cb => cb.addEventListener('change', () => {
      S.lines[S.chart][cb.dataset.line] = cb.checked;
      refresh();
    }));

    document.querySelectorAll('[data-preset]').forEach(b => b.addEventListener('click', () => changeUnits(PRESETS[b.dataset.preset])));
    $('unit-selects').addEventListener('change', e => {
      const q = e.target.dataset.q;
      if (q) changeUnits({ [q]: e.target.value });
    });
    $('num-fmt').addEventListener('change', () => {
      S.numFmt = $('num-fmt').value;
      syncControls();
      refresh();
    });

    $('opt-connect').addEventListener('change', () => { S.connect = $('opt-connect').checked; refresh(); });
    $('opt-click').addEventListener('change', () => { S.clickAdd = $('opt-click').checked; refresh(); });

    $('btn-svg').addEventListener('click', () => download(new Blob([svgString()], { type: 'image/svg+xml' }), fileBase() + '.svg'));
    $('btn-png').addEventListener('click', exportPNG);
    $('btn-print').addEventListener('click', printView);
    $('btn-pdf').addEventListener('click', exportPdf);
    $('print-what').addEventListener('change', () => { S.printWhat = $('print-what').value; save(); });
    $('print-orient').addEventListener('change', () => { S.printOrient = $('print-orient').value; save(); });
    window.addEventListener('beforeprint', () => { if (!$('print-view').innerHTML) buildPrintView(); });
    window.addEventListener('afterprint', () => { $('print-view').innerHTML = ''; });
    $('project-name').addEventListener('change', () => { S.project = $('project-name').value.trim(); updateTitle(); refresh(); });
    $('btn-proj-export').addEventListener('click', exportProject);

    // printout header & footer
    document.querySelectorAll('[data-co]').forEach(el => el.addEventListener('input', () => {
      CO[el.dataset.co] = el.value;
      if (!saveCompany()) msg('doc-msg', tr('coStoreErr'));
      $('sum-doc').textContent = CO.name || tr('docNotSet');
    }));
    document.querySelectorAll('[data-doc]').forEach(el => {
      el.addEventListener('input', () => { S.doc[el.dataset.doc] = el.value.trim(); });
      el.addEventListener('change', () => { S.doc[el.dataset.doc] = el.value.trim(); save(); });
    });
    $('btn-logo').addEventListener('click', () => { $('co-logo-file').value = ''; $('co-logo-file').click(); });
    $('co-logo-file').addEventListener('change', () => {
      const f = $('co-logo-file').files[0];
      if (!f) return;
      if (!/^image\/(png|jpeg|gif|webp|svg\+xml)$/.test(f.type)) { msg('doc-msg', tr('coLogoType')); return; }
      if (f.size > 200 * 1024) { msg('doc-msg', tr('coLogoSize')); return; }
      const rd = new FileReader();
      rd.onload = () => {
        const old = CO.logo;
        CO.logo = String(rd.result);
        if (saveCompany()) msg('doc-msg', tr('coLogoOk'), true);
        else { CO.logo = old; msg('doc-msg', tr('coStoreErr')); }
        syncDoc();
      };
      rd.onerror = () => msg('doc-msg', tr('coLogoType'));
      rd.readAsDataURL(f);
    });
    $('btn-logo-rm').addEventListener('click', () => {
      // a stored logo cannot be undone: second click confirms
      if (!confirmClick($('btn-logo-rm'), tr('delArmed'), tr('coLogoRm'), tr('coLogoRmConfirm'))) return;
      CO.logo = '';
      saveCompany();
      msg('doc-msg', tr('coLogoRemoved'), true);
      syncDoc();
      $('btn-logo').focus();
    });
    $('btn-proj-import').addEventListener('click', () => {
      // replacing a project with points needs a second click
      if (S.points.length && !confirmClick($('btn-proj-import'), tr('importConfirm'), tr('importProject'))) return;
      $('proj-file').value = '';
      $('proj-file').click();
    });
    $('proj-file').addEventListener('change', () => {
      const f = $('proj-file').files[0];
      if (!f) return;
      f.text().then(t => importProject(t, f.name), () => msg('proj-msg', tr('projBadFile', { f: f.name })));
    });
    $('btn-csv').addEventListener('click', exportCSV);

    $('btn-clear').addEventListener('click', () => {
      if (!S.points.length) return;
      if (!confirmClick($('btn-clear'), tr('clearConfirm', { n: S.points.length }), tr('clearAll'))) return;
      S.points = [];
      S.seqs = [];
      open.clear();
      refresh();
    });

    $('pts-table').tBodies[0].addEventListener('click', e => {
      const b = e.target.closest('[data-act="open"]');
      if (b) revealPoint(+b.closest('tr').dataset.idx);
    });
  }

  /** Side sections that fold away: closed by default, their open state is remembered in this browser. */
  const FOLD_KEY = 'psychro-ui-open';
  function setupFolds() {
    let open = {};
    try { open = JSON.parse(localStorage.getItem(FOLD_KEY) || '{}') || {}; } catch (e) { /* storage unavailable */ }
    document.querySelectorAll('details[data-fold]').forEach(d => {
      d.open = !!open[d.dataset.fold];
      d.addEventListener('toggle', () => {
        open[d.dataset.fold] = d.open;
        try { localStorage.setItem(FOLD_KEY, JSON.stringify(open)); } catch (e) { /* storage unavailable */ }
      });
    });
  }

  /* ---------- calculator (dialog): the state from a temperature and one humidity ---------- */
  /* The humidity you typed last is the "anchor"; a locked humidity is the anchor that stays when the temperature changes.
     The other humidity fields are then results. Too much humidity is reduced to saturation (φ never above 100 %);
     the reduction is kept only when the field is left, so a half-typed temperature ("3" on the way to "30") changes nothing.
     With a lock, typing another humidity (C.by) keeps the locked one and calculates the temperature. */
  const CALC_HUM = [['RH', 'pRH'], ['W', 'pW'], ['tdp', 'pTdp'], ['pv', 'calcPv'], ['twb', 'pTwb'], ['h', 'pH']];
  const CALC_OUT = [['rho', 'cDens', 'dens', st => st.rho], ['v', 'cVol', 'vol', st => st.v], ['pws', 'calcPws', 'press', st => st.pws]];
  const C = { p: null, t: 20, key: 'RH', val: 0.5, lock: null, by: null, res: null };
  const cQty = k => ({ RH: null, W: 'hum', tdp: 'temp', twb: 'temp', pv: 'press', h: 'enth' }[k]);
  const cShow = (k, si) => fmtInput(cQty(k) ? U.to(cQty(k), si) : si * 100, cQty(k) ? U.decimals(cQty(k)) : 1);
  const cRead = (k, v) => (cQty(k) ? U.from(cQty(k), v) : v / 100);
  const cUnit = k => (cQty(k) ? U.sym(cQty(k)) : '%');
  const cLabel = k => tr(CALC_HUM.find(r => r[0] === k)[1]);
  function calcMsg(text, ok, field) {
    const m = $('calc-msg');
    m.textContent = text || '';
    m.classList.toggle('ok', !!ok);
    $('calc-body').querySelectorAll('[aria-invalid]').forEach(e => e.removeAttribute('aria-invalid'));
    if (text && !ok && field) { field.setAttribute('aria-invalid', 'true'); field.setAttribute('aria-describedby', 'calc-msg'); }
  }
  /** Write all results into the fields (except the one being typed in, unless it was changed by the calculation). */
  function calcFill(skip) {
    const r = C.res; if (!r) return;
    const set = (id, text) => { const el = $(id); if (el && el !== skip) { if (el.tagName === 'OUTPUT') el.textContent = text; else el.value = text; } };
    set('calc-p', fmtInput(U.to('press', C.p), U.decimals('press')));
    set('calc-t', fmtInput(U.to('temp', C.t), U.decimals('temp')));
    for (const [k] of CALC_HUM) set('calc-' + k, cShow(k, Calc.valueOf(k, r.state)));
    for (const [k, , q, f] of CALC_OUT) set('calc-' + k, fmtInput(U.to(q, f(r.state)), U.decimals(q) + 1));
    const diff = Math.abs(C.p - pressure()) > 1;
    $('calc-note').textContent = diff ? tr('calcPressNote', { p: fmtInput(U.to('press', pressure()), U.decimals('press')) + ' ' + U.sym('press') }) : '';
  }
  /** Calculate from the anchor; show the results. Returns false (and a message) when the input cannot be used. */
  function calcRun(field) {
    try {
      if (C.by) {
        const r = Calc.stateFromPair(C.key, C.val, C.by.k, C.by.val, C.p);
        C.t = r.t;
        C.res = Object.assign(r, { val: C.val, clamped: false });
        calcFill(field); calcMsg('');
        return true;
      }
      const r = Calc.stateFrom(C.t, C.key, C.val, C.p);
      C.res = r;
      // the field being typed in is never rewritten while typing; the anchor keeps the typed value until the field is left
      calcFill(field);
      calcMsg(r.clamped ? tr('calcClamped', { q: cLabel(C.key), v: cShow(C.key, r.val) + ' ' + cUnit(C.key) }) : '', r.clamped);
      return true;
    } catch (e) { calcMsg(errText(e), false, field); return false; }
  }
  function calcBuild() {
    const row = (id, label, unit, lockable, ro) => `<label for="calc-${id}">${esc(label)}</label>` +
      (ro ? `<output id="calc-${id}" for="calc-p calc-t"></output>` : `<input id="calc-${id}" type="text" inputmode="decimal" autocomplete="off" data-ck="${id}">`) +
      `<span class="unit">${esc(unit)}</span>` +
      (lockable ? `<label class="lock"><input type="checkbox" data-lock="${id}" aria-label="${escAttr(tr('aCalcLock', { q: label }))}"> ${esc(tr('calcLockLbl'))}</label>` : '<span></span>');
    $('calc-body').innerHTML = '<div class="calc-grid">' +
      row('p', tr('calcPress'), U.sym('press'), false) + row('t', tr('calcTemp'), U.sym('temp'), false) +
      `<h3>${esc(tr('calcHumTitle'))}</h3>` + CALC_HUM.map(([k, lk]) => row(k, tr(lk), cUnit(k), true)).join('') +
      `<h3>${esc(tr('calcOutTitle'))}</h3>` + CALC_OUT.map(([k, lk, q]) => row(k, tr(lk), U.sym(q), false, true)).join('') + '</div>';
    calcLockUi();
  }
  /** Lock checkboxes; with a lock, the other humidity fields set the temperature (hint in their title). */
  function calcLockUi() {
    for (const [k] of CALC_HUM) {
      const inp = $('calc-' + k), cb = $('calc-body').querySelector(`[data-lock="${k}"]`);
      cb.checked = C.lock === k;
      inp.title = C.lock && C.lock !== k ? tr('calcByTitle', { q: cLabel(C.lock) }) : '';
    }
  }
  function openCalc() {
    if (C.p === null) C.p = pressure();
    calcBuild();
    calcRun(null);
    const d = $('calc');
    if (!d.open) d.showModal();
    if ($('calc-pane-air').hidden) { rnMsg(''); rnBuild(); return; }   // the tab used last
    $('calc-t').focus();
    $('calc-t').select();
  }
  function setupCalc() {
    const body = $('calc-body');
    $('btn-calc').addEventListener('click', openCalc);
    $('calc-close').addEventListener('click', () => $('calc').close());
    // a click on the backdrop closes the dialog
    $('calc').addEventListener('click', e => { if (e.target === $('calc')) $('calc').close(); });
    body.addEventListener('input', e => {
      const el = e.target, k = el.dataset && el.dataset.ck;
      if (!k) return;
      const v = parseNum(el.value);
      if (!isFinite(v)) return;   // half-typed ("-", "2,"): wait for more, the message comes when the field is left
      if (k === 'p') {
        const si = U.from('press', v);
        if (!(si >= 30000 && si <= 120000)) { calcMsg(tr('errP'), false, el); return; }
        C.p = si;
      } else if (k === 't') { C.t = U.from('temp', v); C.by = null; }
      else if (C.lock && k !== C.lock) C.by = { k, val: cRead(k, v) };   // locked humidity stays, the temperature follows
      else { C.key = k; C.val = cRead(k, v); C.by = null; }
      calcRun(el);
    });
    body.addEventListener('change', e => {
      const el = e.target;
      if (el.dataset && el.dataset.lock) {
        const k = el.dataset.lock;
        C.lock = el.checked ? k : null;
        C.by = null;
        if (el.checked && C.res) { C.key = k; C.val = Calc.valueOf(k, C.res.state); }   // keep what is shown now
        calcLockUi();
        return;
      }
      if (!el.dataset || !el.dataset.ck) return;
      if (!isFinite(parseNum(el.value))) { calcMsg(tr('errNumbers'), false, el); return; }
      if (C.res && C.res.clamped) C.val = C.res.val;   // the typing is finished: keep the reduced value
      calcFill(null);   // tidy display of what was typed
    });
    body.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.type === 'text') { e.preventDefault(); e.target.blur(); } });
    $('calc-use').addEventListener('click', () => {
      if (!C.res) return;
      const { t, W } = C.res;
      $('calc').close();
      addSequence(t, W);
    });
  }

  /* ---------- calculator, second tab: room needs (supply and outdoor air by several methods) ---------- */
  /* The room is kept in this browser (like the company data), not in the project: only "Use in …" changes the project. */
  const RN_KEY = 'psychro-room-needs';
  let R = (() => { try { return RN.clean(JSON.parse(localStorage.getItem(RN_KEY))); } catch (e) { return RN.clean(null); } })();
  const rnOpen = new Set();
  let rnSeq = null;   // id of the sequence to use the result in
  const rnIp = () => U.sym('len') === 'ft';
  const own = (sym, f, d) => () => ({ sym, f, d });
  const ipOr = (si, ip) => () => { const [sym, f, d] = rnIp() ? ip : si; return { sym, f, d }; };
  const qtyUnit = q => () => ({ sym: U.sym(q), f: U.def(q).f, o: U.def(q).o, d: U.decimals(q) });
  /** Airflows are shown in the airflow unit; with a mass flow unit the typed ones are in m³/h. */
  const volUnit = () => (U.def('flow').kind === 'vol' ? qtyUnit('flow')() : { sym: 'm³/h', f: 3600, d: 0 });
  /** Number fields: text key and unit {sym, f, o, d} (shown = SI·f + o). */
  const RN_FLD = {
    n: ['rnPeople', own('', 1, 0)], a: ['rnArea', ipOr(['m²', 1, 1], ['ft²', 10.7639, 0])], hr: ['rnHeight', ipOr(['m', 1, 2], ['ft', 3.28084, 1])],
    t: ['rnT', qtyUnit('temp')], rh: ['rnRh', own('%', 100, 1)], xr: ['rnXr', qtyUnit('hum')],
    rp: ['rnRp', ipOr(['l/s', 1, 2], ['cfm', 2.11888, 1])], ra: ['rnRa', ipOr(['l/(s·m²)', 1, 2], ['cfm/ft²', 0.19685, 3])],
    ppm: ['rnPpm', own('ppm', 1, 0)], gen: ['rnGen', own('l/h', 1, 1)], ach: ['rnAch', own('1/h', 1, 2)],
    ws: ['rnWs', own('W', 1, 0)], ow: ['rnOther', ipOr(['W/m²', 1, 1], ['W/ft²', 0.092903, 2])], ok: ['rnOther', qtyUnit('power')], dt: ['rnDt', dtUnit],
    wm: ['rnWm', own('g/h', 1, 0)], mw: ['rnMw', qtyUnit('water')], xs: ['rnXs', qtyUnit('hum')], ext: ['rnExt', volUnit],
    pa: ['rnPa', ipOr(['m²', 1, 1], ['ft²', 10.7639, 0])], tw: ['rnTw', qtyUnit('temp')], xo: ['rnXo', qtyUnit('hum')],
  };
  const rnUnit = k => RN_FLD[k][1]();
  const rnShow = k => { const u = rnUnit(k); return fmtInput(R[k] * u.f + (u.o || 0), u.d); };
  /** An airflow [m³/s at the supply air state] in the airflow unit. */
  function rnFlow(v, o) {
    const mass = U.def('flow').kind === 'mass';
    return `${fmt(U.to('flow', mass ? v / (o.supply / o.m) : v), U.decimals('flow'))} ${U.sym('flow')}`;
  }
  function rnCalc() { try { return RN.calculate(R, pressure()); } catch (e) { return { error: e }; } }
  const rnNum = k => `<label><span>${esc(tr(RN_FLD[k][0]))}</span><span class="rn-num"><input type="text" inputmode="decimal" autocomplete="off" data-rn="${k}" value="${escAttr(rnShow(k))}"><span class="unit">${esc(rnUnit(k).sym)}</span></span></label>`;
  const rnSel = (k, lk, list) => `<label${k === 'pk' ? ' class="wide"' : ''}><span>${esc(tr(lk))}</span><select data-rs="${k}">${list.map(([v, text]) => `<option value="${v}"${R[k] === v ? ' selected' : ''}>${esc(text)}</option>`).join('')}</select></label>`;
  /** Fields of a need, shown when its line is open. */
  function rnMore(id) {
    const g = (...x) => `<div class="rn-grid">${x.join('')}</div>`, hint = k => `<p class="hint">${esc(tr(k))}</p>`;
    if (id === 'pool') return g(rnSel('pk', 'rnPool', RN.POOLS.map(k => [k, `${tr('rnPool_' + k)} (β = ${fmtInput(RN.BETA[k], 1)})`])), rnNum('pa'), rnNum('tw'), rnNum('xo')) + hint('rnHintPool');
    if (id === 'pb') {
      return g(rnSel('std', 'rnStd', [['EN', 'EN 16798-1'], ['ASHRAE', 'ASHRAE 62.1'], ['own', tr('rnOwn')]]),
        R.std === 'EN' ? rnSel('cat', 'rnCatLbl', RN.CATS.map(c => [c, c])) : '', R.std === 'EN' ? rnSel('emi', 'rnEmi', RN.EMIS.map(e => [e, tr('rnEmi_' + e)])) : '',
        rnNum('rp'), rnNum('ra')) + hint('rnHintPb');
    }
    if (id === 'co2') return g(rnNum('ppm'), rnNum('gen')) + hint('rnHintCo2');
    if (id === 'si') return hint('rnHintSi');
    if (id === 'ach') return g(rnNum('ach'), rnSel('achKind', 'rnAchKind', [['outdoor', tr('rnK_outdoor')], ['supply', tr('rnK_supply')]])) + hint('rnHintAch');
    if (id === 'load') return g(rnNum(R.ou === 'm2' ? 'ow' : 'ok'), rnSel('ou', 'rnOtherUnit', [['m2', rnUnit('ow').sym], ['tot', rnUnit('ok').sym]]), rnNum('ws'), rnNum('dt')) + hint('rnHintLoad');
    if (id === 'moist') return g(rnNum('wm'), rnNum('mw'), rnNum('xs')) + hint('rnHintMoist');
    return g(rnNum('ext')) + hint('rnHintExt');
  }
  /** What a need is calculated from, in short. */
  function rnSub(id, o) {
    const u = k => `${rnShow(k)} ${rnUnit(k).sym}`.trim(), pw = v => `${fmt(U.to('power', v), U.decimals('power'))} ${U.sym('power')}`;
    const water = v => `${fmt(U.to('water', v), 1)} ${U.sym('water')}`;
    if (id === 'pool') return `VDI 2089 · ${water(o.evap)}`;
    if (id === 'pb') return R.std === 'EN' ? `EN 16798-1 · ${tr('rnCat')} ${R.cat}` : R.std === 'ASHRAE' ? 'ASHRAE 62.1' : tr('rnOwn');
    if (id === 'co2') return tr('rnSubCo2', { v: u('ppm') });
    if (id === 'si') return tr('rnSi_' + RN.siRule(R));
    if (id === 'ach') return tr('rnSubAch', { n: rnShow('ach') });
    if (id === 'load') return o.needs.find(x => x.id === 'load').on ? `${pw(o.qs)} · ${tr(o.qs < 0 ? 'rnWarmer' : 'rnColder', { d: u('dt') })}` : tr('rnSubLoad');
    if (id === 'moist') return o.needs.find(x => x.id === 'moist').on ? water(o.mw) : tr('rnSubMoist');
    return tr('rnSubExt');
  }
  function rnMsg(text, ok, field) {
    const m = $('rn-msg');
    m.textContent = text || '';
    m.classList.toggle('ok', !!ok);
    $('rn-body').querySelectorAll('[aria-invalid]').forEach(e => e.removeAttribute('aria-invalid'));
    if (field) { field.setAttribute('aria-invalid', 'true'); field.setAttribute('aria-describedby', 'rn-msg'); }
  }
  /** Results into the lines, tiles and text; the fields are not touched, so typing is never disturbed. */
  function rnFill() {
    const o = rnCalc();
    $('rn-foot').querySelectorAll('button').forEach(b => { b.disabled = !(o.supply > 0); });
    if (o.error) {
      $('rn-body').querySelectorAll('.rn-v').forEach(e => { e.textContent = '–'; });
      $('rn-body').querySelectorAll('.rn-need').forEach(e => e.classList.remove('top'));
      $('rn-res').querySelectorAll('b').forEach(e => { e.textContent = '–'; });
      $('rn-text').textContent = errText(o.error);
      return;
    }
    for (const nd of o.needs) {
      const el = $('rn-need-' + nd.id);
      el.classList.toggle('off', !nd.on);
      el.classList.toggle('top', nd.on && nd.id === o.bySupply);
      el.querySelector('.rn-v').textContent = !nd.on ? '–' : nd.err ? '⚠' : o.supply > 0 ? rnFlow(nd.v, o) : fmt(0, 0);
      el.querySelector('small').textContent = nd.err ? errText(nd.err) : rnSub(nd.id, o);
      el.querySelector('.rn-kind').textContent = tr('rnK_' + nd.kind);
    }
    const some = o.supply > 0;
    $('rn-sup').textContent = some ? rnFlow(o.supply, o) : '–';
    $('rn-out').textContent = some ? rnFlow(o.outdoor, o) : '–';
    $('rn-share').textContent = some ? `${fmt(o.share * 100, 0)} %` : '–';
    const nm = id => tr('rnN_' + id), text = [];
    if (!some) text.push(tr('rnNothing'));
    else {
      text.push(o.bySupply === o.byOutdoor ? tr('rnByBoth', { a: nm(o.bySupply) }) : o.byOutdoor ? tr('rnBy', { a: nm(o.bySupply), b: nm(o.byOutdoor) }) : tr('rnBySupply', { a: nm(o.bySupply) }));
      text.push(tr('rnLoads', { q: `${fmt(U.to('power', o.qs), U.decimals('power'))} ${U.sym('power')}`, w: `${fmt(U.to('water', o.mw), U.decimals('water'))} ${U.sym('water')}` }));
      text.push(o.sup ? tr('rnSupState', { s: stateSum(o.sup) }) : tr('rnNoSup'));
    }
    $('rn-text').textContent = text.join(' ');
  }
  function rnBuild() {
    const pool = R.type === 'pool', ids = RN.NEEDS.filter(id => id !== 'pool' || pool);
    $('rn-body').innerHTML = `<h3>${esc(tr('rnRoom'))}</h3><div class="rn-grid">` +
      rnSel('type', 'rnType', Object.keys(RN.TYPES).map(k => [k, tr('rnT_' + k)])) + ['n', 'a', 'hr', 't', pool ? 'xr' : 'rh'].map(rnNum).join('') + '</div>' +
      `<h3>${esc(tr('rnNeeds'))}</h3>` + ids.map(id => {
        const op = rnOpen.has(id), n = tr('rnN_' + id);
        return `<div class="rn-need" id="rn-need-${id}"><div class="rn-line"><input type="checkbox" data-ron="${id}"${R.on[id] ? ' checked' : ''} aria-label="${escAttr(n)}">` +
          `<button type="button" class="rn-name" data-rx="${id}" aria-expanded="${op}" aria-controls="rn-more-${id}"><b>${esc(n)}</b><small></small></button>` +
          `<span class="rn-kind"></span><span class="rn-v"></span></div><div class="rn-more" id="rn-more-${id}"${op ? '' : ' hidden'}>${op ? rnMore(id) : ''}</div></div>`;
      }).join('') + `<p class="hint">${esc(tr('rnHint'))}</p>`;
    $('rn-res').innerHTML = `<div class="rn-tiles"><div><small>${esc(tr('rnK_supplyAir'))}</small><b id="rn-sup"></b></div><div><small>${esc(tr('rnK_outdoorAir'))}</small><b id="rn-out"></b></div>` +
      `<div><small>${esc(tr('rnShare'))}</small><b id="rn-share"></b></div></div><p class="hint" id="rn-text"></p>`;
    const seqs = S.seqs.filter(q => !q.egg);
    if (!seqs.some(q => q.id === rnSeq)) rnSeq = seqs.length ? seqs[0].id : null;
    $('rn-foot').innerHTML = (seqs.length ? `<button type="button" class="primary" data-ruse="seq">${esc(seqs.length > 1 ? tr('rnUseIn') : tr('rnUse', { s: seqName(seqs[0]) }))}</button>` : '') +
      (seqs.length > 1 ? `<select id="rn-seq" aria-label="${escAttr(tr('rnSeqPick'))}">${seqs.map(q => `<option value="${q.id}"${q.id === rnSeq ? ' selected' : ''}>${esc(seqName(q))}</option>`).join('')}</select>` : '') +
      `<button type="button" data-ruse="new"${seqs.length ? '' : ' class="primary"'}>${esc(tr('rnNew'))}</button>`;
    rnFill();
  }
  /** Rebuild after a choice; the scroll position and the focus stay. */
  function rnRebuild(sel) {
    const top = $('rn-body').scrollTop;
    rnSave(); rnMsg(''); rnBuild();
    $('rn-body').scrollTop = top;
    const el = sel && $('rn-body').querySelector(sel);
    if (el) el.focus({ preventScroll: true });
  }
  function rnSave() { try { localStorage.setItem(RN_KEY, JSON.stringify(R)); } catch (e) { /* storage unavailable */ } }
  /**
   * Take the result over: the airflow of the sequence (at the supply air, the point before the room) and the loads of its room step.
   * Without q a new sequence: supply air → room. A sequence without a room step gets one at its end.
   */
  function rnUse(q) {
    const o = rnCalc();
    if (!(o.supply > 0)) return;
    const room = { key: 'roomQs', val: o.qs, lkind: 'water', lat: o.mw, tRoom: R.t, rhRoom: Math.min(1, P.state(o.room.t, o.room.W, pressure()).RH) };
    const fresh = !q;
    if (fresh) {
      const s = o.sup || { t: R.t, W: o.room.W }, pt = addPoint(s.t, s.W, tr('rnSupplyName'));
      pt.keys = ['t', 'RH'];
      q = newSeq([pt.id]);
    }
    let k = q.pts.length - 1;
    while (k > 0 && !isType(ptById(q.pts[k]), 'room')) k--;
    const had = k > 0;
    if (!had) {
      const prev = ptById(q.pts[q.pts.length - 1]), pt = addPoint(prev.t, prev.W, tr('rnRoom'));
      pt.step = { from: prev.id, type: 'room', key: 'roomQs', val: 0, lkind: 'water', lat: 0 };
      q.pts.push(pt.id);
      k = q.pts.length - 1;
    }
    const pt = ptById(q.pts[k]);
    Object.assign(pt.step, room);
    q.flow.kind = U.def('flow').kind;
    q.flow.ref = k - 1;
    q.flow.val = q.flow.kind === 'mass' ? o.m : o.supply;
    const w = restructured();
    open.add('p' + pt.id);
    $('calc').close();
    msg('seq-msg', [tr(fresh ? 'rnMsgNew' : had ? 'rnMsgSet' : 'rnMsgAdded', { s: seqName(q), v: rnFlow(o.supply, o) })].concat(w).join(' '), !w.length);
    refresh();
    focusRow('p' + pt.id);
  }
  function calcTab(k, focus) {
    for (const x of ['air', 'room']) {
      const on = x === k, b = $('calc-tab-' + x);
      b.setAttribute('aria-selected', String(on));
      b.tabIndex = on ? 0 : -1;
      $('calc-pane-' + x).hidden = !on;
      if (on && focus) b.focus();
    }
    if (k === 'room') rnBuild();
  }
  function setupRoomNeeds() {
    const body = $('rn-body');
    for (const x of ['air', 'room']) $('calc-tab-' + x).addEventListener('click', () => calcTab(x));
    document.querySelector('.calc-tabs').addEventListener('keydown', e => {
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); calcTab($('calc-pane-air').hidden ? 'air' : 'room', true); }
    });
    /** Read a number field; false (with a message when final) if it cannot be used. */
    const read = (el, final) => {
      const k = el.dataset.rn, u = rnUnit(k), v = parseNum(el.value), si = (v - (u.o || 0)) / u.f;
      if (isFinite(v) && RN.inRange(k, si)) {
        rnMsg('');
        // leaving a field without typing keeps the exact value behind the rounded display
        if (el.value !== rnShow(k)) {
          R[k] = si;
          if (k === 'n' || k === 'a' || k === 'hr') R.touched[k] = true;
          if ((k === 'rp' || k === 'ra') && R.std !== 'own') { R.std = 'own'; if (final) return true; }
        }
        rnSave(); rnFill();
        return true;
      }
      if (final) {
        const [lo, hi] = RN.LIMITS[k].map(x => fmt(x * u.f + (u.o || 0), Math.min(u.d, 2)));
        rnMsg(isFinite(v) ? tr('errRnRange', { a: lo, b: hi }) : tr('errNumbers'), false, el);
      }
      return false;
    };
    body.addEventListener('input', e => { if (e.target.dataset.rn) read(e.target, false); });
    body.addEventListener('change', e => {
      const el = e.target, d = el.dataset;
      if (d.rn) {
        if (!read(el, true)) return;
        el.value = rnShow(d.rn);
        if (d.rn === 'rp' || d.rn === 'ra') { const s = body.querySelector('[data-rs="std"]'); if (s && s.value !== R.std) rnRebuild(); }
      } else if (d.ron) { R.on[d.ron] = el.checked; rnSave(); rnMsg(''); rnFill(); }
      else if (d.rs) {
        const k = d.rs, v = el.value;
        if (k === 'type') R = RN.changeType(R, v);
        else {
          if (k === 'ou') { if (v === 'tot') R.ok = R.ow * R.a / 1000; else R.ow = R.ok * 1000 / R.a; }
          R[k] = v;
          RN.setRates(R);
          if (k === 'cat') R.ppm = RN.EN_CO2[v];
        }
        rnRebuild(`[data-rs="${k}"]`);
      }
    });
    body.addEventListener('click', e => {
      const b = e.target.closest('[data-rx]');
      if (!b) return;
      const id = b.dataset.rx;
      if (!rnOpen.delete(id)) rnOpen.add(id);
      rnRebuild(`[data-rx="${id}"]`);
      if (rnOpen.has(id)) $('rn-need-' + id).scrollIntoView({ block: 'nearest' });
    });
    body.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.type === 'text') { e.preventDefault(); e.target.blur(); } });
    $('rn-foot').addEventListener('change', e => { if (e.target.id === 'rn-seq') rnSeq = +e.target.value; });
    $('rn-foot').addEventListener('click', e => {
      const b = e.target.closest('[data-ruse]');
      if (b) rnUse(b.dataset.ruse === 'new' ? null : seqById(rnSeq));
    });
  }

  /* ---------- init ---------- */
  S.seqs.forEach(q => { q.flow.kind = U.def('flow').kind; });
  recalcAll();
  setupFolds();
  wire();
  setupChartEvents();
  setupCalc();
  setupRoomNeeds();
  applyLanguage();
  refresh();
})();
