/* Application state, UI wiring and persistence. */
(function () {
  'use strict';
  const P = window.Psychro;
  const Comfort = window.Comfort;
  const { QUANTITIES, PRESETS, Units } = window.PsyUnits;
  const Chart = window.PsyChart;
  const I18n = window.I18n;
  const tr = I18n.tr;
  const STORE_KEY = 'psychro-chart-v1';
  const VERSION = '1.1.0';   // keep equal to "version" in package.json (checked by the tests)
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
    activeSeq: 0,
    nextId: 1,
    nextSeqId: 2,
    connect: true,
    clickAdd: false,   // off by default: a click on the chart while looking at it should not add a point
    enCat: 'II',
    printWhat: 'current',   // PDF printout: 'current' chart or 'both'    // EN 16798-1 category of the comfort zones drawn
    coilRhMax: 1,   // max. φ at the cooling coil outlet for new sequences (1 = ideal, saturated)
    mixUnit: 'm³/h',   // unit of the two air flows in the mixing form
    project: '',    // project name
  };

  let S = load();
  let U = new Units(S.units);
  I18n.lang = S.lang;
  let mapping = null;
  let editIdx = -1;
  let editKind = '';   // 'point' (start form) or 'step' (process step form)
  let stepFromTouched = false;
  /** Targets the user typed, per process (SI), kept while switching between the process buttons until a step is added. */
  let stepMem = {};
  let typed = false;   // the target in the step form was typed or chosen by the user (else it is a suggestion)
  let curType = 'cool';
  const stepType = () => { const r = document.querySelector('input[name="step-type"]:checked'); return r ? r.value : 'cool'; };
  function setStepType(v) {
    const r = document.querySelector(`input[name="step-type"][value="${v}"]`);
    if (r) r.checked = true;
    curType = v;
  }

  function load() {
    try { return normalize(JSON.parse(localStorage.getItem(STORE_KEY) || 'null')); } catch (e) { return normalize(null); }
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
        });
        if (Array.isArray(s.seqs) && s.seqs.length) {
          d.seqs = s.seqs.map(q => ({
            id: q.id, name: q.name || '',
            pts: Array.isArray(q.pts) ? q.pts.filter(id => ids.has(id)) : [],
            flow: Object.assign(newFlow(), q.flow),
            rhMax: validRh(q.rhMax) ? q.rhMax : firstCoolRh(d.points, q.pts, validRh(s.coilRhMax) ? s.coilRhMax : 1),
            egg: !!q.egg,
          }));
        } else {
          // older save: all points formed one chain with one airflow
          d.seqs = [{ id: 1, name: '', pts: d.points.map(q => q.id), flow: Object.assign(newFlow(), s.flow),
            rhMax: firstCoolRh(d.points, d.points.map(q => q.id), validRh(s.coilRhMax) ? s.coilRhMax : 1) }];
        }
        d.nextSeqId = Math.max(s.nextSeqId || 0, ...d.seqs.map(q => q.id + 1));
        if (d.activeSeq !== 0 && !d.seqs.some(q => q.id === d.activeSeq)) d.activeSeq = d.seqs.length ? d.seqs[0].id : 0;
        delete d.flow;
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
    if (!(isFinite(d.altitude) && d.altitude > -500 && d.altitude < 11000)) d.altitude = D.altitude;
    if (!(isFinite(d.p) && d.p > 20000 && d.p < 200000)) d.p = D.p;
    const r = d.range;
    if (!(isFinite(r.tMin) && isFinite(r.tMax) && r.tMax - r.tMin >= 5 && isFinite(r.Wmax) && r.Wmax > 0)) d.range = Object.assign({}, D.range);
    d.project = typeof d.project === 'string' ? d.project.slice(0, 200) : '';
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
  // view preferences are not project changes: switching language or chart tab is not undone
  const VIEW_KEYS = { lang: 0, chart: 0, numFmt: 0, printWhat: 0 };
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
    const keep = { lang: S.lang, chart: S.chart, numFmt: S.numFmt, printWhat: S.printWhat };
    endEdit(true);
    hist.restoring = true;
    S = normalize(Object.assign(JSON.parse(k), keep));
    U = new Units(S.units);
    stepFromTouched = false;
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
  const STEP_KEYS = { cool: ['t', 'W', 'RH', 'adpBf', 'adpT'], heat: ['t', 'RH', 'hrEff'], steam: ['W', 'RH'], adiabatic: ['t', 'W', 'RH'] };
  const STEP_HINT = { cool: 'hintCool', heat: 'hintHeat', steam: 'hintSteam', adiabatic: 'hintAdiabatic' };
  /** Coil model targets (only in the process step form): bypass factor, or outlet t, with an ADP. */
  const STEP_EXTRA = { adpBf: { lk: 'kAdpBf', q: null, frac: true }, adpT: { lk: 'kAdpT', q: 'temp' }, hrEff: { lk: 'kHrEff', q: null } };
  const isAdpKey = k => k === 'adpBf' || k === 'adpT';
  const propDef = key => PROPS[key] || STEP_EXTRA[key];
  const unitOf = key => { const d = propDef(key); return d.q ? U.sym(d.q) : (d.frac ? '–' : '%'); };
  const toDisp = (key, si) => { const d = propDef(key); return d.q ? U.to(d.q, si) : (d.frac ? si : si * 100); };
  const fromDisp = (key, v) => { const d = propDef(key); return d.q ? U.from(d.q, v) : (d.frac ? v : v / 100); };
  const decOf = key => { const d = propDef(key); return d.q ? U.decimals(d.q) : (d.frac ? 2 : 1); };

  const esc = s => String(s).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
  const escAttr = s => esc(s).replace(/"/g, '&quot;');

  /* ---------- points & sequences helpers ---------- */
  const idxOf = id => S.points.findIndex(q => q.id === id);
  const name = i => S.points[i].name || String(i + 1);
  const nameById = id => name(idxOf(id));
  const seqById = id => S.seqs.find(q => q.id === id);
  const seqName = q => q.name || tr('seqDefault', { n: S.seqs.indexOf(q) + 1 });
  const seqColor = q => Chart.SEQ_COLORS[S.seqs.indexOf(q) % Chart.SEQ_COLORS.length];
  const pointOptions = () => S.points.map((_, i) => `<option value="${S.points[i].id}">${esc(tr('point'))} ${esc(name(i))}</option>`).join('');

  function newSeq(pts, rhMax) {
    const q = { id: S.nextSeqId++, name: '', pts: pts || [], flow: newFlow(), rhMax: validRh(rhMax) ? rhMax : S.coilRhMax };
    q.flow.kind = U.def('flow').kind;
    if (q.flow.kind === 'mass') q.flow.val = q.flow.val / 0.83;
    S.seqs.push(q);
    S.activeSeq = q.id;
    return q;
  }

  /** Line segments for the chart: consecutive points of every sequence. */
  function segments() {
    const out = [];
    for (const q of S.seqs.filter(x => !x.egg)) {
      const c = seqColor(q);
      for (let k = 1; k < q.pts.length; k++) {
        const a = idxOf(q.pts[k - 1]), b = idxOf(q.pts[k]);
        if (a < 0 || b < 0 || a === b) continue;
        // a cooling step is drawn under its sequence's max. φ, every other line under saturation
        const st = S.points[b].step;
        const own = st && st.type === 'cool' && st.from === q.pts[k - 1];
        const rhLim = own && !isAdpKey(st.key) && validRh(st.rhMax) ? st.rhMax : 1;
        // a coil given by its ADP: draw the coil line on to the ADP
        const adp = own && isAdpKey(st.key) && isFinite(st.adp) ? { t: st.adp, W: P.wsat(st.adp, pressure()) } : null;
        out.push({ a, b, color: c, rhLim, adp, seq: S.seqs.indexOf(q) });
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
      seqLegend: S.seqs.filter(q => !q.egg).map(q => ({ seq: S.seqs.indexOf(q), name: seqName(q), color: seqColor(q) })),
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
    previewShow();
    kbShow();
  }

  function renderTables() {
    const p = pressure();
    const head = $('pts-table').tHead, body = $('pts-table').tBodies[0];
    const cols = [
      ['t', 't', 'temp'], ['φ', 'RH', null], ['x', 'W', 'hum'], ['h', 'h', 'enth'],
      ['t<sub>wb</sub>', 'twb', 'temp'], ['t<sub>dp</sub>', 'tdp', 'temp'], ['v', 'v', 'vol'], ['ρ', 'rho', 'dens'], ['p<sub>w</sub>', 'pw', 'press'],
    ];
    head.innerHTML = `<tr><th>#</th><th>${esc(tr('name'))}</th>` +
      cols.map(([n, , q]) => `<th>${n} [${q ? U.sym(q) : '%'}]</th>`).join('') + `<th><span class="sr-only">${esc(tr('actions'))}</span></th></tr>`;
    body.innerHTML = S.points.map((pt, i) => {
      const s = P.state(pt.t, pt.W, p);
      const c = Chart.POINT_COLORS[i % Chart.POINT_COLORS.length];
      const cells = cols.map(([, k, q]) => `<td>${q ? fmt(U.to(q, s[k]), U.decimals(q)) : fmt(s.RH * 100, 1)}</td>`).join('');
      return `<tr data-idx="${i}" class="${i === editIdx ? 'editing' : ''}"><td><span class="swatch" style="background:${c}"></span>${i + 1}</td>` +
        `<td><input class="name" type="text" value="${escAttr(pt.name || '')}" placeholder="${i + 1}" aria-label="${escAttr(tr('aPtName', { n: i + 1 }))}"></td>${cells}` +
        `<td class="actions"><button class="small" data-act="edit">${esc(tr('edit'))}</button> ` +
        `<button class="small danger" data-act="del" title="${escAttr(tr('del'))}" aria-label="${escAttr(tr('aDelPt', { n: name(i) }))}">✕</button></td></tr>`;
    }).join('');
    $('no-points').hidden = S.points.length > 0;
    renderSequences();
    renderSelects();
    buildRhMaxSelect();
  }

  function renderSequences() {
    const flowUnits = Object.keys(QUANTITIES.flow.units).map(u => `<option${u === S.units.flow ? ' selected' : ''}>${u}</option>`).join('');
    $('seq-wrap').innerHTML = S.seqs.map(q => {
      const active = q.id === S.activeSeq;
      const m = massFlow(q);
      const chips = q.pts.map((id, k) => `${k ? '<span>→</span>' : ''}<span class="chip">${esc(nameById(id))}` +
        `<button data-act="rm-pt" data-k="${k}" title="${escAttr(tr('seqRemovePt'))}" aria-label="${escAttr(tr('aRmPt', { n: nameById(id), s: seqName(q) }))}">×</button></span>`).join('');
      const refOpts = q.pts.map((id, k) => `<option value="${k}"${k === Math.min(q.flow.ref, q.pts.length - 1) ? ' selected' : ''}>${esc(nameById(id))}</option>`).join('');
      const flowTxt = q.flow.val > 0 ? fmtInput(U.to('flow', q.flow.val), U.decimals('flow')) : '';
      return `<div class="seq-block${active ? ' active' : ''}" data-seq="${q.id}" style="--seq:${seqColor(q)}">
        <h2 class="sr-only">${esc(seqName(q))}</h2>
        <div class="seq-head">
          <input class="seq-name" type="text" value="${escAttr(q.name)}" placeholder="${escAttr(seqName(q))}" aria-label="${escAttr(tr('aSeqName', { s: seqName(q) }))}">
          ${active ? `<strong class="hint active-slot">${esc(tr('activeSeq'))}</strong>` : `<button class="small active-slot" data-act="activate">${esc(tr('makeActive'))}</button>`}
          <span class="spacer"></span>
          <button class="small danger" data-act="del-seq" title="${escAttr(tr('delSeqTitle'))}">${esc(tr('delSeq'))}</button>
        </div>
        <div class="seq-head seq-settings">
          <span class="flow" title="${escAttr(tr('airflowHint'))}">${esc(tr('airflowTitle'))}
            <input class="flow-val" type="text" inputmode="decimal" value="${flowTxt}" aria-label="${escAttr(tr('aFlowVal', { s: seqName(q) }))}">
            <select class="flow-unit" aria-label="${escAttr(tr('aFlowUnit'))}">${flowUnits}</select>
            ${q.flow.kind === 'vol' && q.pts.length ? `${esc(tr('flowAt'))} <select class="flow-ref" aria-label="${escAttr(tr('aFlowRef'))}">${refOpts}</select>` : ''}
          </span>
          <span class="hint">${isFinite(m) ? esc(tr('massFlowInfo', { m: fmt(m, 4), mh: fmt(m * 3600, 0) })) : esc(tr('noFlowInfo'))}</span>
          <label class="seq-rh" title="${escAttr(tr('seqRhMaxTitle'))}">${esc(tr('seqRhMax'))}
            <select class="seq-rhmax">${rhMaxOptions(seqRh(q), true)}</select></label>
        </div>
        <div class="chain">${chips || `<span class="hint">${esc(tr('seqEmpty'))}</span>`}
          <select class="add-pt" aria-label="${escAttr(tr('aAddPt', { s: seqName(q) }))}"><option value="">${esc(tr('seqAddPoint'))}</option>${pointOptions()}</select></div>
        ${q.pts.length > 1 && !q.egg ? processTable(q, m) : ''}
      </div>`;
    }).join('');
  }

  /** ADP and bypass factor cells of a process a → b (only for cooling & dehumidifying). */
  function adpCells(a, b) {
    if (P.classify(a, b) !== 'coolDehum') return '<td></td><td></td>';
    const c = P.coilADP(a, b, pressure());
    if (!c) return `<td title="${escAttr(tr('adpNone'))}">–</td><td title="${escAttr(tr('adpNone'))}">–</td>`;
    return `<td>${fmt(U.to('temp', c.t), 1)}</td><td>${fmt(c.bf, 2)}</td>`;
  }
  function processTable(q, m) {
    const hasFlow = isFinite(m);
    const pu = U.sym('power'), pd = U.decimals('power');
    const pairs = [];
    for (let k = 1; k < q.pts.length; k++) pairs.push([S.points[idxOf(q.pts[k - 1])], S.points[idxOf(q.pts[k])]]);
    const hasCoil = pairs.some(([a, b]) => P.classify(a, b) === 'coolDehum');
    let html = `<table><caption class="sr-only">${esc(tr('tblProcess', { s: seqName(q) }))}</caption><thead><tr><th>${esc(tr('process'))}</th><th>${esc(tr('kindCol'))}</th><th>Δt [${U.sym('temp')}]</th><th>Δx [${U.sym('hum')}]</th><th>Δh [${U.sym('enth')}]</th>` +
      `<th title="${escAttr(tr('shrTitle'))}">SHR</th><th title="${escAttr(tr('ratioTitle'))}">Δh/Δx [${U.sym('enth')}]</th>` +
      (hasCoil ? `<th title="${escAttr(tr('adpTitle'))}">ADP [${U.sym('temp')}]</th><th title="${escAttr(tr('bfTitle'))}">BF</th>` : '') +
      (hasFlow ? `<th title="${escAttr(tr('qTitle'))}">${esc(tr('qTot'))} [${pu}]</th><th>${esc(tr('qSens'))} [${pu}]</th>` +
        `<th>${esc(tr('qLat'))} [${pu}]</th><th title="${escAttr(tr('qTitle'))}">${esc(tr('water'))} [${U.sym('water')}]</th>` : '') + '</tr></thead><tbody>';
    const row = (label, kind, dt, dW, dh, dhs, cls, coil) => {
      const shr = Math.abs(dh) > 1e-9 ? dhs / dh : NaN;
      const ratio = Math.abs(dW) > 1e-9 ? dh / dW : NaN;
      let r = `<tr class="${cls || ''}"><td>${label}</td><td class="kind">${kind}</td>` +
        `<td>${fmt(U.toDelta('temp', dt), 1)}</td><td>${fmt(U.toDelta('hum', dW), U.decimals('hum'))}</td>` +
        `<td>${fmt(U.toDelta('enth', dh), U.decimals('enth'))}</td><td>${fmt(shr, 2)}</td>` +
        `<td>${isFinite(ratio) ? fmt(U.toDelta('enth', ratio), 0) : (Math.abs(dh) > 1e-9 ? (dh > 0 ? '+∞' : '−∞') : '–')}</td>` +
        (hasCoil ? coil || '<td></td><td></td>' : '');
      if (hasFlow) {
        r += `<td>${fmt(U.to('power', m * dh), pd)}</td><td>${fmt(U.to('power', m * dhs), pd)}</td>` +
          `<td>${fmt(U.to('power', m * (dh - dhs)), pd)}</td><td>${fmt(U.to('water', m * dW), U.decimals('water'))}</td>`;
      }
      return r + '</tr>';
    };
    let sDt = 0, sDW = 0, sDh = 0, sDhs = 0, n = 0;
    for (let k = 1; k < q.pts.length; k++) {
      const [a, b] = pairs[k - 1];
      const dt = b.t - a.t, dW = b.W - a.W;
      const dh = P.enthalpy(b.t, b.W) - P.enthalpy(a.t, a.W);
      const dhs = (1.006 + 1.86 * (a.W + b.W) / 2) * dt;
      sDt += dt; sDW += dW; sDh += dh; sDhs += dhs; n++;
      html += row(`${esc(nameById(q.pts[k - 1]))} → ${esc(nameById(q.pts[k]))}`, esc(tr('k_' + P.classify(a, b))), dt, dW, dh, dhs, '', hasCoil ? adpCells(a, b) : '');
    }
    if (n > 1) html += row(esc(tr('total')), '', sDt, sDW, sDh, sDhs, 'total');
    // the energy balance convention, visible on screen and in the printout
    return html + '</tbody></table>' + (hasFlow ? `<p class="hint q-note">${esc(tr('qNote'))}</p>` : '');
  }

  function renderSelects() {
    const opts = pointOptions();
    for (const [id, def] of [['mix-a', 0], ['mix-b', 1]]) {
      const sel = $(id);
      const prev = sel.value;
      sel.innerHTML = opts;
      if (prev !== '' && idxOf(+prev) >= 0) sel.value = prev;
      else if (S.points.length > def) sel.value = String(S.points[def].id);
    }
    // never default both streams to the same point
    if (S.points.length > 1 && $('mix-a').value === $('mix-b').value) {
      $('mix-b').value = String(S.points[$('mix-a').value === String(S.points[0].id) ? 1 : 0].id);
    }
    if (!seqById(S.activeSeq) && S.seqs.length) S.activeSeq = S.seqs[S.seqs.length - 1].id;
    buildFromSelect();
  }

  /** Sequences that have a last point to continue from. */
  const seqEnds = () => S.seqs.filter(q => !q.egg && q.pts.length && idxOf(q.pts[q.pts.length - 1]) >= 0);
  /**
   * "Continue from": the end of every sequence (value s<id>), then any point to start a new sequence from (p<id>).
   * While a step is being edited: just the points (its recipe's start point).
   */
  function buildFromSelect() {
    const sf = $('step-from'), prev = sf.value;
    const editing = editKind === 'step';
    $('step-from-label').textContent = tr(editing ? 'stepFrom' : 'stepCont');
    const pts = S.points.filter(pt => !pt.deco);
    let html;
    if (editing) html = pts.map(pt => `<option value="p${pt.id}">${esc(tr('point'))} ${esc(nameById(pt.id))}</option>`).join('');
    else {
      html = seqEnds().map(q => `<option value="s${q.id}">${esc(tr('contSeq', { s: seqName(q), p: nameById(q.pts[q.pts.length - 1]) }))}</option>`).join('');
      if (pts.length) html += `<optgroup label="${escAttr(tr('contNewGroup'))}">` +
        pts.map(pt => `<option value="p${pt.id}">${esc(tr('contNew', { p: nameById(pt.id) }))}</option>`).join('') + '</optgroup>';
    }
    sf.innerHTML = html || `<option value="">${esc(tr('contNone'))}</option>`;
    const has = v => [...sf.options].some(o => o.value === v);
    if (stepFromTouched && has(prev)) sf.value = prev;
    else if (!editing) {
      // default: continue the active sequence
      const act = seqById(S.activeSeq);
      sf.value = act && has('s' + act.id) ? 's' + act.id : sf.options[0].value;
      stepFromTouched = false;
    }
  }
  /** The chosen start of the next step: {q: sequence it continues or null for a new one, fromId}. */
  function readFrom() {
    const v = $('step-from').value || '';
    if (v[0] === 's') {
      const q = seqById(+v.slice(1));
      if (q && q.pts.length) return { q, fromId: q.pts[q.pts.length - 1] };
    }
    if (v[0] === 'p') return { q: null, fromId: +v.slice(1) };
    return { q: null, fromId: NaN };
  }

  function refresh() {
    renderChart();
    renderTables();
    save();
    updatePreview();
  }

  /* ---------- language ---------- */
  function applyLanguage() {
    I18n.lang = S.lang;
    document.documentElement.lang = S.lang;
    updateTitle();
    I18n.apply(document);
    $('lang').value = S.lang;
    buildUnitSelects();
    buildPropSelects(true);
    buildStepKeys(true);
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
    const data = { app: PROJECT_APP, format: 1, saved: new Date().toISOString(), project: S };
    download(new Blob([JSON.stringify(data, null, 1)], { type: 'application/json' }), fileSlug('psychrometric-project') + '.json');
    msg('proj-msg', tr('projExported'), true);
  }
  /** Replace the current project with the one in a project file (text). Language stays as chosen. */
  function importProject(text, fileName) {
    let src;
    try {
      const data = JSON.parse(text);
      src = data && data.app === PROJECT_APP ? data.project : data;
      if (!src || typeof src !== 'object' || !Array.isArray(src.points)) throw new Error('format');
    } catch (e) { msg('proj-msg', tr('projBadFile', { f: fileName })); return; }
    const lang = S.lang;
    endEdit(true);
    S = normalize(src);
    S.lang = lang;
    if (!S.project) S.project = fileName.replace(/\.json$/i, '');
    U = new Units(S.units);
    stepFromTouched = false;
    S.seqs.forEach(q => { q.flow.kind = U.def('flow').kind; });
    if (S.seqs.map(syncSeqRh).some(Boolean)) recalcAll(true);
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
    let html = `<div class="pv-head"><h1>${esc(S.project || tr('appTitle'))}</h1>` +
      `<div>${esc(tr('printDate'))} ${today()} · ${esc(pTxt)}</div>` +
      `<div class="pv-meta">${esc(tr('lblMethod'))}: ${esc(tr('method'))} · ${esc(tr('lblVersion'))}: ${VERSION}</div></div>`;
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
          return `<tr><td>${i + 1}</td><td>${esc(pt.name || '')}</td>` +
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
      html += `<div class="pv-seq"><h2>${esc(seqName(q))}</h2><p>${esc(info.join(' · '))}</p>${processTable(q, m)}</div>`;
    }
    $('print-view').innerHTML = html;
    for (const type of types) {
      const svg = $('pv-' + type);
      Chart.render(svg, Object.assign(chartOpts(type), { idPrefix: 'pv-' }));
      svg.setAttribute('viewBox', `0 0 ${Chart.VW} ${Chart.VH}`);
    }
  }
  function printPdf() {
    buildPrintView();
    window.print();
  }

  /* ---------- controls: units ---------- */
  function buildUnitSelects() {
    $('unit-selects').innerHTML = Object.entries(QUANTITIES).filter(([q]) => q !== 'flow').map(([q, def]) =>
      `<div class="unit-row"><span>${esc(tr(QTY_KEY[q]))}</span><select data-q="${q}" aria-label="${escAttr(tr('aUnit', { q: tr(QTY_KEY[q]) }))}">` +
      Object.keys(def.units).map(u => `<option${u === S.units[q] ? ' selected' : ''}>${u}</option>`).join('') +
      '</select></div>').join('');
  }

  function changeUnits(newSel) {
    const formSI = readFormSI();
    const stepSI = readStepSI();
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
    writeFormSI(formSI);
    writeStepSI(stepSI);
    syncControls();
    refresh();
  }

  /* ---------- controls: add point form ---------- */
  function buildPropSelects(keep) {
    for (const [id, def] of [['in-a-key', 't'], ['in-b-key', 'RH']]) {
      const cur = keep && $(id).value ? $(id).value : def;
      $(id).innerHTML = Object.entries(PROPS).map(([k, d]) => `<option value="${k}"${k === cur ? ' selected' : ''}>${esc(tr(d.lk))}</option>`).join('');
    }
  }
  function updateFormUnits() {
    $('in-a-unit').textContent = unitOf($('in-a-key').value);
    $('in-b-unit').textContent = unitOf($('in-b-key').value);
  }
  function readFormSI() {
    const r = {};
    for (const s of ['a', 'b']) {
      const k = $(`in-${s}-key`).value, v = parseNum($(`in-${s}-val`).value);
      r[s] = { k, v: isFinite(v) ? fromDisp(k, v) : NaN };
    }
    return r;
  }
  function writeFormSI(r) {
    for (const s of ['a', 'b']) {
      if (isFinite(r[s].v)) $(`in-${s}-val`).value = fmtInput(toDisp(r[s].k, r[s].v), decOf(r[s].k));
    }
    updateFormUnits();
  }

  function solveFromForm() {
    const r = readFormSI();
    if (!isFinite(r.a.v) || !isFinite(r.b.v)) throw Object.assign(new Error('numbers'), { code: 'errNumbers' });
    return P.solve(r.a.k, r.a.v, r.b.k, r.b.v, pressure());
  }

  let projMsgTimer = 0;
  /** Fields that a message of each section is about (marked invalid when it is an error). */
  const MSG_FIELDS = {
    'add-msg': ['in-a-val', 'in-b-val'], 'step-msg': ['step-val', 'step-adp', 'step-tref'], 'mix-msg': ['mix-ma', 'mix-mb'],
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

  /** Add a point. With startSeq it becomes the start of a new (active) sequence. Returns the new point. */
  function addPoint(t, W, nm, startSeq) {
    const pt = { id: S.nextId++, name: nm || '', t, W };
    S.points.push(pt);
    if (startSeq) newSeq([pt.id]);
    return pt;
  }
  const startedMsg = () => tr('msgSeqStarted', { n: S.points.length, s: seqName(seqById(S.activeSeq)) });

  /* ---------- mixing ---------- */
  /** Dry-air mass flow [kg/s] of a mixing stream: a value in `unit`; volume flows are converted at the stream's state. */
  function mixMass(pt, val, unit) {
    const u = QUANTITIES.flow.units[unit];
    const si = val / u.f;   // m³/s or kg/s
    return u.kind === 'vol' ? si / P.specVolume(pt.t, pt.W, pressure()) : si;
  }
  /** Mixture of a recipe {a, b (point ids), va, vb, unit}: {t, W, h, fog}, or null when a stream is missing. */
  function mixResult(mx) {
    const A = S.points[idxOf(mx.a)], B = S.points[idxOf(mx.b)];
    if (!A || !B) return null;
    return P.mix(A, B, mixMass(A, mx.va, mx.unit), mixMass(B, mx.vb, mx.unit), pressure());
  }
  const usesPoint = (q, id) => (q.step && q.step.from === id) || (q.mix && (q.mix.a === id || q.mix.b === id));

  /* ---------- recalculation of step points ---------- */
  /** Recalculate all points whose step starts at point `id`, and their followers. Returns warnings. */
  function propagate(id, warnings = [], seen = new Set()) {
    if (seen.has(id)) return warnings;
    seen.add(id);
    const from = S.points[idxOf(id)];
    for (const q of S.points) {
      if (!q.step || q.step.from !== id) continue;
      try {
        const r = P.processStep(q.step.type, from, q.step.key, q.step.val, pressure(), { rhMax: q.step.rhMax, adp: q.step.adp, tRef: q.step.tRef });
        q.t = r.t; q.W = r.W;
      } catch (e) {
        warnings.push(tr('warnRecalc', { n: nameById(q.id), e: errText(e) }));
      }
      propagate(q.id, warnings, seen);
    }
    // mixtures that use this point as one of their streams
    for (const q of S.points) {
      if (!q.mix || (q.mix.a !== id && q.mix.b !== id)) continue;
      const r = mixResult(q.mix);
      if (!r || r.fog) warnings.push(tr('warnMix', { n: nameById(q.id) }));
      else { q.t = r.t; q.W = r.W; }
      propagate(q.id, warnings, seen);
    }
    return warnings;
  }
  /** Recalculate every step point (e.g. after the pressure changed). Returns warnings. */
  function recalcAll(quiet) {
    const w = [];
    for (const q of S.points.filter(x => !x.step && !x.mix)) propagate(q.id, w);
    if (w.length && !quiet) msg('step-msg', w.join(' '));
    return w;
  }
  /** The sequence a step point belongs to: the first one where it follows another point. */
  const seqOfPoint = id => S.seqs.find(q => q.pts.indexOf(id) > 0) || S.seqs.find(q => q.pts.includes(id));
  /** Max. φ for cooling steps added to / edited in sequence q (no sequence → the default). */
  const seqRh = q => (q && validRh(q.rhMax) ? q.rhMax : S.coilRhMax);
  /** Give every cooling step of sequence q the sequence's max. φ (no recalculation). Returns true if any changed. */
  function syncSeqRh(q) {
    let changed = false;
    for (const id of q.pts) {
      const pt = S.points[idxOf(id)];
      if (!pt || !pt.step || pt.step.type !== 'cool' || isAdpKey(pt.step.key) || seqOfPoint(id) !== q) continue;
      if (pt.step.rhMax !== q.rhMax) { pt.step.rhMax = q.rhMax; changed = true; }
    }
    return changed;
  }
  /** Set the max. φ of sequence q, recalculate its cooling steps and everything after them. */
  function setSeqRh(q, v) {
    q.rhMax = v;
    S.coilRhMax = v;
    syncSeqRh(q);
    const w = recalcAll(true);
    msg('step-msg', [tr('msgRhMaxSet', { s: seqName(q), v: fmt(v * 100, Number.isInteger(Math.round(v * 1000) / 10) ? 0 : 1) })].concat(w).join(' '), !w.length);
    refresh();
  }
  /** Ids of the points that follow `id` through step recipes (its whole downstream chain). */
  function descendants(id, out = new Set()) {
    for (const q of S.points) if (usesPoint(q, id) && !out.has(q.id)) { out.add(q.id); descendants(q.id, out); }
    return out;
  }

  function startEdit(i) {
    const pt0 = S.points[i];
    if (pt0.step && idxOf(pt0.step.from) >= 0) { startStepEdit(i); return; }
    endEdit(true);
    editIdx = i;
    editKind = 'point';
    const pt = S.points[i];
    $('in-a-key').value = 't';
    $('in-b-key').value = 'RH';
    const s = P.state(pt.t, pt.W, pressure());
    writeFormSI({ a: { k: 't', v: pt.t }, b: { k: 'RH', v: s.RH } });
    $('pt-name').value = pt.name || '';
    $('btn-add').hidden = true;
    $('btn-update').hidden = false;
    $('btn-cancel-edit').hidden = false;
    msg('add-msg', tr('msgEditing', { n: name(i) }), true);
    renderTables();
    updatePreview();
    showSection('start-section', 'in-a-val');
  }

  /** Open a step point in the process step form with its recipe. */
  function startStepEdit(i) {
    endEdit(true);
    editIdx = i;
    editKind = 'step';
    const pt = S.points[i], st = pt.step;
    const q = seqOfPoint(pt.id);
    if (q) S.activeSeq = q.id;
    setStepType(st.type);
    buildStepKeys(false);
    $('step-key').value = st.key;
    writeStepSI({ k: st.key, v: st.val, adp: st.adp, tRef: st.tRef });
    buildRhMaxSelect();
    $('btn-step').hidden = true;
    $('btn-step-update').hidden = false;
    $('btn-step-cancel').hidden = false;
    msg('step-msg', tr('msgEditStep', { n: name(i) }), true);
    renderTables();
    $('step-from').value = 'p' + st.from;
    stepFromTouched = true;
    updatePreview();
    showSection('step-section', 'step-val');
  }

  function showSection(id, focusId) {
    const sec = $(id);
    const still = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
    sec.scrollIntoView({ behavior: still ? 'auto' : 'smooth', block: 'nearest' });
    sec.classList.remove('flash'); void sec.offsetWidth; sec.classList.add('flash');
    $(focusId).focus({ preventScroll: true });
  }

  function endEdit(silent) {
    editIdx = -1;
    editKind = '';
    typed = false;
    $('btn-add').hidden = false;
    $('btn-update').hidden = true;
    $('btn-cancel-edit').hidden = true;
    $('btn-step').hidden = false;
    $('btn-step-update').hidden = true;
    $('btn-step-cancel').hidden = true;
    $('pt-name').value = '';
    if (!silent) { renderTables(); updatePreview(); }
  }

  function updateStep() {
    if (editKind !== 'step' || editIdx < 0 || editIdx >= S.points.length) { endEdit(); return; }
    const pt = S.points[editIdx];
    const fromId = readFrom().fromId;
    const fi = idxOf(fromId);
    if (fi < 0) { msg('step-msg', tr('msgStepNoFrom')); return; }
    if (fromId === pt.id || descendants(pt.id).has(fromId)) { msg('step-msg', tr('errStepCycle')); return; }
    const r = readStepSI();
    const type = stepType();
    const rh = seqRh(seqOfPoint(pt.id));
    let res;
    try {
      if (!isFinite(r.v)) throw Object.assign(new Error('numbers'), { code: 'errNumbers' });
      res = P.processStep(type, S.points[fi], r.k, r.v, pressure(), { rhMax: rh, adp: r.adp, tRef: r.tRef });
    } catch (e) { msg('step-msg', errText(e)); return; }
    pt.t = res.t; pt.W = res.W;
    pt.step = stepRecipe(fromId, type, r, rh);
    const w = propagate(pt.id);
    endEdit(true);
    stepFromTouched = false;
    msg('step-msg', [tr('msgStepUpdated')].concat(w).join(' '), !w.length);
    refresh();
  }

  /* ---------- controls: process step ---------- */
  function buildStepKeys(keep, want) {
    const type = stepType();
    const keys = STEP_KEYS[type];
    const cur = want && keys.includes(want) ? want : keep && keys.includes($('step-key').value) ? $('step-key').value : keys[0];
    $('step-key').innerHTML = keys.map(k => `<option value="${k}"${k === cur ? ' selected' : ''}>${esc(tr(propDef(k).lk))}</option>`).join('');
    stepKeyRows();
    $('step-hint').textContent = tr(STEP_HINT[type]);
  }
  /** Unit, ADP row and max. φ row for the chosen target. */
  function stepKeyRows() {
    const k = $('step-key').value, cool = stepType() === 'cool';
    $('step-unit').textContent = unitOf(k);
    $('step-adp-row').hidden = !cool || !isAdpKey(k);
    $('step-adp-unit').textContent = U.sym('temp');
    $('step-rhmax-row').hidden = !cool || isAdpKey(k);
    $('step-tref-row').hidden = k !== 'hrEff';
    $('step-tref-unit').textContent = U.sym('temp');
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
  /** The form's max. φ shows the active sequence's value (the default for a new one if none). */
  function buildRhMaxSelect() {
    $('step-rhmax').innerHTML = rhMaxOptions(seqRh(seqById(S.activeSeq)));
  }
  function readStepSI() {
    const k = $('step-key').value, v = parseNum($('step-val').value), a = parseNum($('step-adp').value), tr0 = parseNum($('step-tref').value);
    return { k, v: isFinite(v) ? fromDisp(k, v) : NaN, adp: isFinite(a) ? U.from('temp', a) : NaN, tRef: isFinite(tr0) ? U.from('temp', tr0) : NaN };
  }
  function writeStepSI(r) {
    if (isFinite(r.v)) $('step-val').value = fmtInput(toDisp(r.k, r.v), decOf(r.k));
    if (isFinite(r.adp)) $('step-adp').value = fmtInput(U.to('temp', r.adp), 1);
    if (isFinite(r.tRef)) $('step-tref').value = fmtInput(U.to('temp', r.tRef), 1);
    stepKeyRows();
  }
  /** Step recipe as stored on a point. */
  function stepRecipe(fromId, type, r, rh) {
    const st = { from: fromId, type, key: r.k, val: r.v };
    if (type === 'cool' && isAdpKey(r.k)) st.adp = r.adp;
    else if (r.k === 'hrEff') st.tRef = r.tRef;
    else if (type === 'cool') st.rhMax = rh;
    return st;
  }

  function addStep() {
    const { q: contQ, fromId } = readFrom();
    const fi = idxOf(fromId);
    if (fi < 0) { msg('step-msg', tr('msgStepNoFrom')); return; }
    const r = readStepSI();
    const type = stepType();
    const rh = seqRh(contQ || seqById(S.activeSeq));   // a new sequence inherits the active sequence's max. φ
    let res;
    try {
      if (!isFinite(r.v)) throw Object.assign(new Error('numbers'), { code: 'errNumbers' });
      res = P.processStep(type, S.points[fi], r.k, r.v, pressure(), { rhMax: rh, adp: r.adp, tRef: r.tRef });
    } catch (e) { msg('step-msg', errText(e)); return; }
    let q = contQ, note = '';
    if (!q) {
      q = newSeq([fromId], rh);
      note = ' ' + tr('msgStepNewSeq', { s: seqName(q), p: name(fi) });
    }
    const pt = addPoint(res.t, res.W, '', false);
    pt.step = stepRecipe(fromId, type, r, rh);
    q.pts.push(pt.id);
    S.activeSeq = q.id;
    stepFromTouched = false;
    typed = false;
    stepMem = {};
    msg('step-msg', tr('msgStepAdded', { n: S.points.length }) + note, true);
    refresh();
  }
  /** A target that works from point `from`: heating +10 K, cooling to 14 °C (5 K lower from a cool point), steam +20 % φ, adiabatic to 90 % φ. */
  function suggestTarget(type, from) {
    if (!from) return { cool: { k: 't', v: 14 }, heat: { k: 't', v: 22 }, steam: { k: 'RH', v: 0.5 }, adiabatic: { k: 'RH', v: 0.9 } }[type];
    const rh = P.state(from.t, from.W, pressure()).RH;
    if (type === 'heat') return { k: 't', v: Math.round(from.t + 10) };
    if (type === 'cool') return { k: 't', v: from.t > 19 ? 14 : Math.round(from.t - 5) };
    if (type === 'steam') return { k: 'RH', v: Math.min(0.95, Math.round(rh * 100 + 20) / 100) };
    return { k: 'RH', v: rh < 0.85 ? 0.9 : 0.95 };
  }
  /** Put a suggested target in the step form, unless the user typed one or a step is being edited. */
  function applySuggestion() {
    if (typed || editKind === 'step') return;
    const from = S.points[idxOf(readFrom().fromId)];
    const sg = suggestTarget(stepType(), from);
    if ($('step-key').value !== sg.k) buildStepKeys(false, sg.k);
    writeStepSI(sg);
  }
  /** Switching the process button: keep a typed target of the old process, show the typed or a suggested one for the new. */
  function onStepTypeChange() {
    const r = readStepSI();
    if (editKind !== 'step' && typed && isFinite(r.v)) stepMem[curType] = { k: r.k, v: r.v };
    curType = stepType();
    const m = editKind === 'step' ? null : stepMem[curType];
    typed = !!m;
    buildStepKeys(false, m ? m.k : suggestTarget(curType, null).k);
    if (m) writeStepSI(m);
    updatePreview();   // puts in the suggestion when nothing was typed
  }

  /** Clicking a point in the chart: the next step starts there (the end of a sequence continues it, any other point starts a new one). */
  function pickPoint(i) {
    const pt = S.points[i];
    if (!pt || pt.deco || editKind === 'point') return;
    if (editKind === 'step') {
      if (pt.id === S.points[editIdx].id) return;
      $('step-from').value = 'p' + pt.id;
      stepFromTouched = true;
      updatePreview();
      showSection('step-section', 'step-val');
      return;
    }
    const ends = seqEnds().filter(q => q.pts[q.pts.length - 1] === pt.id);
    const q = ends.find(x => x.id === S.activeSeq) || ends[0];
    if (q) S.activeSeq = q.id;
    stepFromTouched = true;
    $('step-from').value = q ? 's' + q.id : 'p' + pt.id;   // refresh keeps a choice the user made
    refresh();
    msg('step-msg', q ? tr('msgPickEnd', { s: seqName(q), p: name(i) }) : tr('msgPickNew', { p: name(i) }), true);
    showSection('step-section', 'step-val');
  }

  /* ---------- live preview of the two forms ---------- */
  let previewForm = '';   // 'start' or 'step' while the focus is in that form: its result is drawn in the chart
  const previewData = { start: null, step: null };
  function stateLine(label, t, W) {
    const s = P.state(t, W, pressure());
    return `${esc(label)}: t = <b>${fmt(U.to('temp', s.t), 1)}</b> ${U.sym('temp')} · φ = <b>${fmt(s.RH * 100, 1)}</b> % · ` +
      `x = <b>${fmt(U.to('hum', s.W), U.decimals('hum'))}</b> ${U.sym('hum')} · h = <b>${fmt(U.to('enth', s.h), U.decimals('enth'))}</b> ${U.sym('enth')}`;
  }
  /** Show what the forms would add: as text under each form, and in the chart for the form in use. */
  function updatePreview() {
    applySuggestion();
    const sp = $('start-preview');
    previewData.start = null;
    try {
      const r = solveFromForm();
      previewData.start = { t: r.t, W: r.W };
      sp.innerHTML = stateLine(tr('prevStart'), r.t, r.W);
      sp.classList.remove('err');
    } catch (e) { sp.textContent = errText(e); sp.classList.add('err'); }

    const pp = $('step-preview');
    previewData.step = null;
    const { q, fromId } = readFrom();
    const fi = idxOf(fromId);
    pp.classList.remove('err');
    if (fi < 0) pp.textContent = '';
    else {
      const r = readStepSI(), type = stepType();
      const rh = editKind === 'step' && S.points[editIdx] ? seqRh(seqOfPoint(S.points[editIdx].id)) : seqRh(q || seqById(S.activeSeq));
      try {
        if (!isFinite(r.v)) throw Object.assign(new Error('numbers'), { code: 'errNumbers' });
        const res = P.processStep(type, S.points[fi], r.k, r.v, pressure(), { rhMax: rh, adp: r.adp, tRef: r.tRef });
        previewData.step = { a: S.points[fi], b: { t: res.t, W: res.W }, rhLim: type === 'cool' && !isAdpKey(r.k) ? rh : 1, color: q ? seqColor(q) : '' };
        pp.innerHTML = stateLine(tr('prevStep'), res.t, res.W);
      } catch (e) { pp.textContent = errText(e); pp.classList.add('err'); }
    }
    previewShow();
  }
  /** Dashed preview in the chart: the process line and the new point, or the new start point. */
  function previewShow() {
    const svg = $('chart');
    const old = svg.querySelector('#preview-layer');
    if (old) old.remove();
    const d = previewForm && previewData[previewForm];
    if (!d || !mapping) return;
    const col = (previewForm === 'step' && d.color) || '#0b5cad';
    let html = '';
    if (previewForm === 'step') {
      const xy = P.processPath(d.a, d.b, pressure(), d.rhLim).map(q => mapping.xy(q.t, q.W));
      html += `<path d="M${xy.map(q => q[0].toFixed(1) + ' ' + q[1].toFixed(1)).join('L')}" fill="none" stroke="${col}" stroke-width="2" stroke-dasharray="6 4"/>`;
    }
    const tgt = previewForm === 'step' ? d.b : d;
    const [x, y] = mapping.xy(tgt.t, tgt.W);
    html += `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="8" fill="#fff" fill-opacity=".75" stroke="${col}" stroke-width="2" stroke-dasharray="3 2"/>`;
    const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    g.id = 'preview-layer';
    g.setAttribute('pointer-events', 'none');
    g.setAttribute('clip-path', `url(#clip-${S.chart}-box)`);   // like the process lines: inside the plot frame
    g.innerHTML = html;
    svg.insertBefore(g, svg.querySelector('#kb-cursor'));
  }

  /* ---------- controls: pressure, range, lines ---------- */
  function syncControls() {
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
    document.querySelectorAll('.hx-only').forEach(e => { e.hidden = S.chart !== 'hx'; });
    $('vol-label').textContent = tr(S.chart === 'hx' ? 'lnDens' : 'lnVol');
    $('opt-connect').checked = S.connect;
    $('opt-click').checked = S.clickAdd;
    $('num-fmt').value = S.numFmt;
    $('mix-unit').innerHTML = Object.keys(QUANTITIES.flow.units).map(u => `<option${u === S.mixUnit ? ' selected' : ''}>${u}</option>`).join('');
    $('sum-range').textContent = `${fmt(U.to('temp', S.range.tMin), 0)} … ${fmt(U.to('temp', S.range.tMax), 0)} ${U.sym('temp')}`;
    const preset = Object.keys(PRESETS).find(n => Object.keys(PRESETS[n]).every(k => S.units[k] === PRESETS[n][k]));
    $('sum-units').textContent = `${tr(preset ? 'sum' + preset : 'sumMixed')}, ${S.numFmt === 'de-DE' ? '1.234,56' : '1,234.56'}`;
    // the unit preset that matches the current units is shown as pressed (none when units are mixed)
    document.querySelectorAll('[data-preset]').forEach(b => {
      const pr = PRESETS[b.dataset.preset];
      b.setAttribute('aria-pressed', Object.keys(pr).every(k => S.units[k] === pr[k]) ? 'true' : 'false');
    });
    buildRhMaxSelect();
    updateFormUnits();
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
    const Ws = P.wsat(d.t, p);
    let html;
    if (d.W > Ws) {
      if (S.chart === 'psy' || d.h === undefined) { tip.hidden = true; return; }
      // In the fog region the temperature lies on a fog isotherm, not on the unsaturated formula
      const tf = P.bisect(t => P.enthalpy(t, P.wsat(t, p)) + (d.W - P.wsat(t, p)) * P.hCondensate(t) - d.h, -100, P.dewPoint(d.W, p), 1e-6);
      html = `<b>${esc(tr('fogRegion'))}</b><br>t = ${fmt(U.to('temp', tf), 1)} ${U.sym('temp')}<br>x = ${fmt(U.to('hum', d.W), U.decimals('hum'))} ${U.sym('hum')}` +
        `<br>h = ${fmt(U.to('enth', d.h), U.decimals('enth'))} ${U.sym('enth')}<br>${esc(tr('liquid'))}: ${fmt(U.to('hum', d.W - P.wsat(tf, p)), U.decimals('hum'))} ${U.sym('hum')}`;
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

  function setupChartEvents() {
    const svg = $('chart');
    svg.addEventListener('pointerdown', e => {
      const c = e.target.closest && e.target.closest('circle.pt, circle.pt-hit');
      if (!c) {
        // empty plot area: a drag pans the temperature range, Shift + drag zooms into a rectangle
        if (!mapping || e.button !== 0) return;
        const sp = svgPoint(e), b = mapping.box;
        if (sp.x < b.x0 || sp.x > b.x1 || sp.y < b.y0 || sp.y > b.y1) return;
        view = { x: sp.x, y: sp.y, cx: e.clientX, cy: e.clientY, range: Object.assign({}, S.range), rect: e.shiftKey, moved: false, id: e.pointerId };
        return;
      }
      const pd = S.points[+c.dataset.idx];
      drag = { idx: +c.dataset.idx, moved: false, hadStep: !!(pd.step || pd.mix), x: e.clientX, y: e.clientY };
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
        if (d) {
          const Ws = P.wsat(d.t, pressure());
          const W = Math.max(0, Math.min(d.W, Ws));
          drag.sat = d.W > Ws;   // the pointer is in the fog region: the point stays on the saturation curve
          const pt = S.points[drag.idx];
          pt.t = d.t;
          pt.W = W;
          if (pt.step) delete pt.step;   // moved by hand: no longer follows its recipe
          if (pt.mix) delete pt.mix;
          drag.warn = propagate(pt.id);
          drag.moved = true;
          renderChart();
        }
        showTooltip(e, d && { t: S.points[drag.idx].t, W: S.points[drag.idx].W, note: drag.sat ? tr('tipSat') : '' });
        return;
      }
      showTooltip(e, d);
    });
    const endDrag = e => {
      if (!drag) return;
      if (!drag.moved && e.type === 'pointerup') {
        // pointer capture sends the click to the chart, not to the point: pick the point here
        pickedAt = performance.now();
        const idx = drag.idx;
        drag = null;
        pickPoint(idx);
        return;
      }
      if (drag.moved) {
        suppressClick = true;
        // tell the user what happened: a step point that is dragged keeps its place, not its recipe
        const notes = drag.hadStep ? [tr('msgDragFixed', { n: name(drag.idx) })] : [];
        if (drag.sat) notes.push(tr('msgDragSat', { n: name(drag.idx) }));
        msg('chart-msg', notes.concat(drag.warn || []).join(' '), !drag.sat && !(drag.warn && drag.warn.length));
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
      if (c) { pickPoint(+c.dataset.idx); return; }
      if (!S.clickAdd) return;
      addStartAt(dataAt(e));
    });
    setupKeyboardCursor();
  }
  function addStartAt(d) {
    if (!d) return;
    if (d.W > P.wsat(d.t, pressure()) * (1 + 1e-9)) { msg('add-msg', tr('msgFogClick')); return; }
    addPoint(d.t, d.W, '', true);
    stepFromTouched = false;
    msg('add-msg', startedMsg(), true);
    refresh();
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
      const s = isFinite(v) ? v.toFixed(d) : '';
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
    lines.push(['#', q(tr('name'))].concat(cols.map(([n, , qq]) => q(`${n} [${qq ? U.sym(qq) : '%'}]`))).join(sep));
    S.points.forEach((pt, i) => {
      const s = P.state(pt.t, pt.W, p);
      const vals = cols.map(([, k, qq]) => (qq ? num(U.to(qq, s[k]), U.decimals(qq)) : num(s.RH * 100, 1)));
      lines.push([i + 1, q(pt.name || '')].concat(vals).join(sep));
    });
    // process tables: the same columns as on screen, with the air flow of each sequence
    const pu = U.sym('power'), pd = U.decimals('power');
    for (const sq of S.seqs) {
      if (sq.egg || sq.pts.length < 2) continue;
      const m = massFlow(sq);
      lines.push('');
      lines.push(q(seqName(sq)));
      if (sq.flow.val > 0) meta(tr('airflowTitle'), `${num(U.to('flow', sq.flow.val), U.decimals('flow'))}${sep}${q(U.sym('flow'))}`);
      if (isFinite(m)) meta(tr('csvMassFlow'), `${num(m, 4)}${sep}${q('kg/s')}`);
      lines.push([q(tr('process')), q(tr('kindCol')), q(`Δt [${U.sym('temp')}]`), q(`Δx [${U.sym('hum')}]`), q(`Δh [${U.sym('enth')}]`),
        q('SHR'), q(`Δh/Δx [${U.sym('enth')}]`), q(`${tr('qTot')} [${pu}]`), q(`${tr('qSens')} [${pu}]`), q(`${tr('qLat')} [${pu}]`),
        q(`${tr('water')} [${U.sym('water')}]`), q(`ADP [${U.sym('temp')}]`), q('BF')].join(sep));
      for (let k = 1; k < sq.pts.length; k++) {
        const a = S.points[idxOf(sq.pts[k - 1])], b = S.points[idxOf(sq.pts[k])];
        const dt = b.t - a.t, dW = b.W - a.W;
        const dh = P.enthalpy(b.t, b.W) - P.enthalpy(a.t, a.W);
        const dhs = (1.006 + 1.86 * (a.W + b.W) / 2) * dt;   // as in the process table on screen
        const c = P.classify(a, b) === 'coolDehum' ? P.coilADP(a, b, p) : null;
        const pw = v => (isFinite(m) ? num(U.to('power', m * v), pd) : '');
        lines.push([q(`${nameById(sq.pts[k - 1])} -> ${nameById(sq.pts[k])}`), q(tr('k_' + P.classify(a, b))),
          num(U.toDelta('temp', dt), 1), num(U.toDelta('hum', dW), U.decimals('hum')), num(U.toDelta('enth', dh), U.decimals('enth')),
          Math.abs(dh) > 1e-9 ? num(dhs / dh, 2) : '', Math.abs(dW) > 1e-9 ? num(U.toDelta('enth', dh / dW), 0) : '',
          pw(dh), pw(dhs), pw(dh - dhs), isFinite(m) ? num(U.to('water', m * dW), U.decimals('water')) : '',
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
      const pt = addPoint(q.t, W, '', false);
      pt.deco = true;
      return pt.id;
    });
    const prev = S.activeSeq;
    const q = newSeq(ids.concat(ids[0]));
    q.name = tr('menhir');
    q.egg = true;
    S.activeSeq = seqById(prev) ? prev : q.id;
    msg('add-msg', tr('menhirMsg'), true);
    refresh();
  }

  function wire() {
    $('btn-undo').addEventListener('click', undo);
    $('btn-redo').addEventListener('click', redo);
    document.addEventListener('keydown', e => {
      // Esc: close the chart tooltip and cancel an edit in progress
      if (e.key === 'Escape') {
        $('tooltip').hidden = true;
        if (editKind === 'point') $('btn-cancel-edit').click();
        else if (editKind === 'step') $('btn-step-cancel').click();
        return;
      }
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
      if (editIdx >= 0) return;   // keep "Editing point …" visible while editing
      const sec = e.target.closest('section');
      const m = sec && sec.querySelector('.msg');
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


    $('in-a-key').addEventListener('change', updateFormUnits);
    $('in-b-key').addEventListener('change', updateFormUnits);
    $('btn-add').addEventListener('click', () => {
      try {
        const r = solveFromForm();
        addPoint(r.t, r.W, $('pt-name').value.trim(), true);
        $('pt-name').value = '';
        stepFromTouched = false;
        msg('add-msg', startedMsg(), true);
        refresh();
      } catch (e) { msg('add-msg', errText(e)); }
    });
    $('btn-update').addEventListener('click', () => {
      if (editKind !== 'point' || editIdx < 0 || editIdx >= S.points.length) { endEdit(); return; }
      try {
        const r = solveFromForm();
        const pt = S.points[editIdx];
        Object.assign(pt, { t: r.t, W: r.W, name: $('pt-name').value.trim() });
        delete pt.mix;   // typed values replace a mixture recipe
        const w = propagate(pt.id);
        msg('add-msg', [tr('msgUpdated')].concat(w).join(' '), !w.length);
        endEdit();
        refresh();
      } catch (e) { msg('add-msg', errText(e)); }
    });
    $('btn-cancel-edit').addEventListener('click', () => { msg('add-msg', ''); endEdit(); });
    for (const id of ['in-a-val', 'in-b-val', 'pt-name']) {
      $(id).addEventListener('keydown', e => { if (e.key === 'Enter') (editIdx >= 0 ? $('btn-update') : $('btn-add')).click(); });
    }

    // process step
    document.querySelectorAll('input[name="step-type"]').forEach(el => el.addEventListener('change', onStepTypeChange));
    // live preview: recompute while typing; draw it in the chart while the form has the focus
    for (const [sec, form] of [['start-section', 'start'], ['step-section', 'step']]) {
      $(sec).addEventListener('input', updatePreview);
      $(sec).addEventListener('change', updatePreview);
      $(sec).addEventListener('focusin', () => { if (previewForm !== form) { previewForm = form; previewShow(); } });
      $(sec).addEventListener('focusout', () => setTimeout(() => {
        if (previewForm === form && !$(sec).contains(document.activeElement)) { previewForm = ''; previewShow(); }
      }, 0));
    }
    for (const id of ['step-val', 'step-adp', 'step-tref']) $(id).addEventListener('input', () => { typed = true; });
    // 'input' comes before the form's own preview update, so the choice is the user's before a suggestion could replace it
    const onStepKey = () => {
      typed = true;
      // a bypass factor is a fraction: start from a typical 0,10 instead of a temperature
      if ($('step-key').value === 'adpBf' && !(parseNum($('step-val').value) >= 0 && parseNum($('step-val').value) < 1)) $('step-val').value = fmtInput(0.1, 2);
      if ($('step-key').value === 'hrEff' && !(parseNum($('step-val').value) > 0 && parseNum($('step-val').value) <= 100)) $('step-val').value = fmtInput(70, 0);
      stepKeyRows();
    };
    $('step-key').addEventListener('input', onStepKey);
    $('step-key').addEventListener('change', onStepKey);
    for (const id of ['step-adp', 'step-tref']) $(id).addEventListener('keydown', e => { if (e.key === 'Enter') (editKind === 'step' ? updateStep : addStep)(); });
    $('step-from').addEventListener('change', () => {
      stepFromTouched = true;
      const v = $('step-from').value;
      // continuing a sequence makes it the active one (its block is highlighted, its max. φ is shown)
      if (v[0] === 's' && editKind !== 'step') { S.activeSeq = +v.slice(1); refresh(); }
    });
    $('btn-step').addEventListener('click', addStep);
    $('btn-step-update').addEventListener('click', updateStep);
    $('btn-step-cancel').addEventListener('click', () => { msg('step-msg', ''); stepFromTouched = false; endEdit(); });
    $('step-rhmax').addEventListener('change', () => {
      const v = +$('step-rhmax').value / 100;
      const q = seqById(S.activeSeq);
      if (q) setSeqRh(q, v);   // applies to every cooling step of the active sequence
      else { S.coilRhMax = v; save(); }
    });
    $('step-val').addEventListener('keydown', e => { if (e.key === 'Enter') (editKind === 'step' ? updateStep : addStep)(); });

    $('btn-mix').addEventListener('click', () => {
      if (S.points.length < 2) { msg('mix-msg', tr('msgMixNeed2')); return; }
      const a = idxOf(+$('mix-a').value), b = idxOf(+$('mix-b').value);
      const va = parseNum($('mix-ma').value), vb = parseNum($('mix-mb').value);
      if (a === b) { msg('mix-msg', tr('msgMixSame')); return; }
      if (!(va >= 0 && vb >= 0 && va + vb > 0)) { msg('mix-msg', tr('msgMixFlows')); return; }
      // the recipe stays on the point, so the mixture follows its streams
      const mx = { a: S.points[a].id, b: S.points[b].id, va, vb, unit: S.mixUnit };
      const r = mixResult(mx);
      if (r.fog) { msg('mix-msg', tr('msgMixFog')); return; }
      const pt = addPoint(r.t, r.W, `M(${name(a)}+${name(b)})`, true);
      pt.mix = mx;
      stepFromTouched = false;
      msg('mix-msg', tr('msgMixAdded'), true);
      refresh();
    });
    $('mix-unit').addEventListener('change', () => { S.mixUnit = $('mix-unit').value; save(); });

    // sequence blocks (event delegation)
    const sw = $('seq-wrap');
    const seqOf = el => seqById(+el.closest('.seq-block').dataset.seq);
    sw.addEventListener('click', e => {
      const btn = e.target.closest('button');
      if (!btn) return;
      const q = seqOf(btn);
      if (!q) return;
      const act = btn.dataset.act;
      if (act === 'activate') { S.activeSeq = q.id; stepFromTouched = false; refresh(); }
      else if (act === 'rm-pt') { q.pts.splice(+btn.dataset.k, 1); refresh(); }
      else if (act === 'del-seq') {
        if (!confirmClick(btn, tr('delSeqConfirm'), tr('delSeq'))) return;
        S.seqs = S.seqs.filter(x => x !== q);
        if (q.egg) {
          // a menhir takes its own decorative points with it
          const gone = new Set(q.pts.filter(id => { const pt = S.points[idxOf(id)]; return pt && pt.deco; }));
          if (editIdx >= 0 && gone.has(S.points[editIdx].id)) endEdit(true);
          const editId = editIdx >= 0 ? S.points[editIdx].id : null;
          S.points = S.points.filter(pt => !gone.has(pt.id));
          S.seqs.forEach(x => { x.pts = x.pts.filter(id => !gone.has(id)); });
          S.points.forEach(pt => {
            if (pt.step && gone.has(pt.step.from)) delete pt.step;
            if (pt.mix && (gone.has(pt.mix.a) || gone.has(pt.mix.b))) delete pt.mix;
          });
          if (editId !== null) editIdx = idxOf(editId);
        }
        if (S.activeSeq === q.id) S.activeSeq = S.seqs.length ? S.seqs[0].id : 0;
        refresh();
      }
    });
    sw.addEventListener('change', e => {
      const el = e.target;
      const q = seqOf(el);
      if (!q) return;
      if (el.classList.contains('seq-rhmax')) { setSeqRh(q, +el.value / 100); return; }
      if (el.classList.contains('seq-name')) q.name = el.value.trim();
      else if (el.classList.contains('flow-val')) {
        const raw = el.value.trim();
        const v = raw === '' ? 0 : parseNum(raw);
        if (!(v >= 0)) { el.value = ''; return; }
        q.flow.val = U.from('flow', v);
        q.flow.kind = U.def('flow').kind;
      } else if (el.classList.contains('flow-unit')) { changeUnits({ flow: el.value }); return; }
      else if (el.classList.contains('flow-ref')) q.flow.ref = +el.value;
      else if (el.classList.contains('add-pt')) { if (el.value !== '') q.pts.push(+el.value); }
      refresh();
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
      msg('p-msg', recalcAll(true).join(' '));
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
      const formSI = readFormSI(), stepSI = readStepSI();
      S.numFmt = $('num-fmt').value;
      writeFormSI(formSI);
      writeStepSI(stepSI);
      syncControls();
      refresh();
    });

    $('opt-connect').addEventListener('change', () => { S.connect = $('opt-connect').checked; refresh(); });
    $('opt-click').addEventListener('change', () => { S.clickAdd = $('opt-click').checked; refresh(); });

    $('btn-svg').addEventListener('click', () => download(new Blob([svgString()], { type: 'image/svg+xml' }), fileBase() + '.svg'));
    $('btn-png').addEventListener('click', exportPNG);
    $('btn-print').addEventListener('click', printPdf);
    $('print-what').addEventListener('change', () => { S.printWhat = $('print-what').value; save(); });
    window.addEventListener('beforeprint', () => { if (!$('print-view').innerHTML) buildPrintView(); });
    window.addEventListener('afterprint', () => { $('print-view').innerHTML = ''; });
    $('project-name').addEventListener('change', () => { S.project = $('project-name').value.trim(); updateTitle(); refresh(); });
    $('btn-proj-export').addEventListener('click', exportProject);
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
      S.activeSeq = 0;
      endEdit();
      refresh();
    });

    const body = $('pts-table').tBodies[0];
    body.addEventListener('click', e => {
      const btn = e.target.closest('button');
      if (!btn) return;
      const i = +btn.closest('tr').dataset.idx;
      const act = btn.dataset.act;
      if (act === 'del') {
        const id = S.points[i].id;
        // two clicks, like the other delete buttons; say when following steps lose their recipe
        const deps = S.points.filter(q => usesPoint(q, id)).length;
        const sr = tr('delPtConfirm', { n: name(i) }) + (deps ? ' ' + tr('delPtDeps', { k: deps }) : '');
        if (!confirmClick(btn, tr('delArmed'), '✕', sr)) { btn.title = sr; return; }
        S.points.splice(i, 1);
        S.seqs.forEach(q => { q.pts = q.pts.filter(x => x !== id); });
        S.points.forEach(q => {
          if (q.step && q.step.from === id) delete q.step;
          if (q.mix && (q.mix.a === id || q.mix.b === id)) delete q.mix;
        });
        if (editIdx === i) endEdit(); else if (editIdx > i) editIdx--;
        refresh();
      } else if (act === 'edit') startEdit(i);
    });
    body.addEventListener('change', e => {
      if (!e.target.classList.contains('name')) return;
      const i = +e.target.closest('tr').dataset.idx;
      S.points[i].name = e.target.value.trim();
      refresh();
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

  /* ---------- init ---------- */
  S.seqs.forEach(q => { q.flow.kind = U.def('flow').kind; });
  // older saves: one max. φ per cooling step → make each sequence's cooling steps use the sequence's value
  if (S.seqs.map(syncSeqRh).some(Boolean)) recalcAll(true);
  buildPropSelects(false);
  setupFolds();
  wire();
  setupChartEvents();
  applyLanguage();
  writeFormSI({ a: { k: 't', v: 25 }, b: { k: 'RH', v: 0.5 } });
  refresh();
})();
