/*
 * Psychrometric property calculations for moist air.
 * Internal units (SI): t [°C], W humidity ratio [kg/kg dry air], p [Pa],
 * h [kJ/kg dry air], v [m³/kg dry air], rho [kg/m³ moist air].
 * Equations: ASHRAE Handbook – Fundamentals (2017), chapter 1
 * (Hyland–Wexler saturation pressure, eq. 5/6; wet bulb eq. 33/35).
 */
(function (root) {
  'use strict';

  const T0 = 273.15;
  const EPS = 0.621945;          // Mw / Mda
  const P_STD = 101325;          // Pa
  const R_DA = 0.287042;         // kJ/(kg·K)
  // Valid range of the Hyland–Wexler saturation pressure equations (ASHRAE Fundamentals 2017, ch. 1)
  const T_LO = -100, T_HI = 200;  // °C
  const METHOD = 'ASHRAE Handbook – Fundamentals 2017, ch. 1 (Hyland–Wexler)';

  /** Saturation pressure of water vapour [Pa] over ice (t<0) or liquid water (t≥0). */
  function pws(t) {
    const T = t + T0;
    if (t < 0) {
      return Math.exp(-5.6745359e3 / T + 6.3925247 - 9.677843e-3 * T + 6.2215701e-7 * T * T +
        2.0747825e-9 * T ** 3 - 9.484024e-13 * T ** 4 + 4.1635019 * Math.log(T));
    }
    return Math.exp(-5.8002206e3 / T + 1.3914993 - 4.8640239e-2 * T + 4.1764768e-5 * T * T -
      1.4452093e-8 * T ** 3 + 6.5459673 * Math.log(T));
  }

  function bisect(f, lo, hi, tol = 1e-10, maxIt = 200) {
    let flo = f(lo), fhi = f(hi);
    if (!isFinite(flo) || !isFinite(fhi) || flo * fhi > 0) return NaN;
    if (flo === 0) return lo;
    if (fhi === 0) return hi;
    for (let i = 0; i < maxIt; i++) {
      const mid = 0.5 * (lo + hi);
      const fm = f(mid);
      if (fm === 0 || (hi - lo) < tol) return mid;
      if (fm * flo < 0) { hi = mid; fhi = fm; } else { lo = mid; flo = fm; }
    }
    return 0.5 * (lo + hi);
  }

  /** Temperature [°C] at which saturation pressure equals pw [Pa]. */
  function tsatFromP(pw) {
    if (!(pw > 0)) return -Infinity;
    return bisect(t => Math.log(pws(t)) - Math.log(pw), -150, 250, 1e-9);
  }

  const pressureFromAltitude = z => P_STD * Math.pow(1 - 2.25577e-5 * z, 5.2559);
  const altitudeFromPressure = p => (1 - Math.pow(p / P_STD, 1 / 5.2559)) / 2.25577e-5;

  const wFromPw = (pw, p) => EPS * pw / (p - pw);
  const pwFromW = (W, p) => p * W / (EPS + W);

  /** Saturation humidity ratio [kg/kg]. Infinite when pws ≥ p (boiling). */
  function wsat(t, p) {
    const ps = pws(t);
    return ps >= p ? Infinity : wFromPw(ps, p);
  }

  const enthalpy = (t, W) => 1.006 * t + W * (2501 + 1.86 * t);
  const tFromHW = (h, W) => (h - 2501 * W) / (1.006 + 1.86 * W);
  const specVolume = (t, W, p) => R_DA * (t + T0) * (1 + 1.607858 * W) / (p / 1000);
  const density = (t, W, p) => (1 + W) / specVolume(t, W, p);
  const relHum = (t, W, p) => pwFromW(W, p) / pws(t);
  const dewPoint = (W, p) => tsatFromP(pwFromW(W, p));
  const wFromRH = (t, rh, p) => wFromPw(rh * pws(t), p);

  /** Enthalpy of condensed water [kJ/kg]: liquid above 0 °C, ice below. */
  const hCondensate = t => (t >= 0 ? 4.186 * t : -333.4 + 2.1 * t);

  /**
   * Fog region: air with more water than it can hold (x > x_s). The air is saturated, the rest is liquid
   * (ice below 0 °C) water in the air (fog). W is always the total water per kg of dry air.
   */
  const liquid = (t, W, p) => Math.max(0, W - wsat(t, p));
  /** Enthalpy [kJ/kg dry air] of any state, also in the fog region (saturated air + liquid water or ice). */
  function hTotal(t, W, p) {
    const Ws = wsat(t, p);
    return W > Ws ? enthalpy(t, Ws) + (W - Ws) * hCondensate(t) : enthalpy(t, W);
  }
  /** Temperature from enthalpy and humidity ratio, also in the fog region (on the fog isotherm). */
  function tFromHWp(h, W, p) {
    const t = tFromHW(h, W);
    if (!(W > wsat(t, p))) return t;
    // condensing releases heat: the fog state lies between this t and the dew point of x (hTotal rises with t)
    return bisect(x => hTotal(x, W, p) - h, t, dewPoint(W, p), 1e-9);
  }

  /** Humidity ratio from dry bulb and thermodynamic wet bulb (ASHRAE eq. 33/35). */
  function wFromWetBulb(t, twb, p) {
    const Wsw = wsat(twb, p);
    if (twb >= 0) return ((2501 - 2.326 * twb) * Wsw - 1.006 * (t - twb)) / (2501 + 1.86 * t - 4.186 * twb);
    return ((2830 - 0.24 * twb) * Wsw - 1.006 * (t - twb)) / (2830 + 1.86 * t - 2.1 * twb);
  }

  /** Dry bulb temperature on a wet-bulb line at humidity ratio W (inverse of eq. 33/35). */
  function tOnWetBulbLine(twb, W, p) {
    const Wsw = wsat(twb, p);
    if (twb >= 0) return ((2501 - 2.326 * twb) * Wsw + 1.006 * twb - W * (2501 - 4.186 * twb)) / (1.006 + 1.86 * W);
    return ((2830 - 0.24 * twb) * Wsw + 1.006 * twb - W * (2830 - 2.1 * twb)) / (1.006 + 1.86 * W);
  }

  // Boiling point cache: the wet bulb can never exceed it.
  let boilP = NaN, boilT = NaN;
  function boilingPoint(p) {
    if (p !== boilP) { boilP = p; boilT = tsatFromP(p); }
    return boilT;
  }

  /**
   * Thermodynamic wet bulb [°C]. The ASHRAE equations for a wet wick (twb ≥ 0) and an iced wick
   * (twb < 0) do not join at 0 °C, so for some cold, dry states both give a root. The wet-wick
   * (water) root is always preferred then, so the result is consistent; the ice root is used only when there is no other.
   */
  function wetBulb(t, W, p) {
    const hi = Math.min(t + 1, boilingPoint(p) - 1e-3);
    const f = twb => wFromWetBulb(t, twb, p) - W;
    if (hi >= 0 && f(0) <= 0) {
      const r = bisect(f, 0, hi, 1e-9);
      if (isFinite(r)) return r;
    }
    const r = bisect(f, -150, Math.min(hi, -1e-12), 1e-9);
    return isFinite(r) ? r : bisect(f, -150, hi, 1e-9);
  }

  /** All properties of a state given dry bulb t and humidity ratio W. */
  function state(t, W, p) {
    const ps = pws(t), Ws = wsat(t, p);
    if (W > Ws) {
      // fog: saturated air with liquid water (ice) in it; the volume of the droplets is neglected
      const v = specVolume(t, Ws, p);
      return { t, W, p, RH: 1, h: hTotal(t, W, p), twb: t, tdp: t, v, rho: (1 + W) / v, pw: ps, pws: ps, Ws, liq: W - Ws };
    }
    const pw = pwFromW(W, p);
    const v = specVolume(t, W, p);
    return {
      t, W, p,
      RH: pw / ps,
      h: enthalpy(t, W),
      twb: wetBulb(t, W, p),
      tdp: dewPoint(W, p),
      v,
      rho: (1 + W) / v,
      pw,
      pws: ps,
      Ws,
      liq: 0,
    };
  }

  /* ---------- Solving a state from any two independent properties ---------- */

  const INPUT_KEYS = ['t', 'RH', 'W', 'h', 'twb', 'tdp'];

  function propOf(key, t, W, p) {
    switch (key) {
      case 't': return t;
      case 'W': return W;
      case 'RH': return relHum(t, W, p);
      case 'h': return enthalpy(t, W);
      case 'twb': return wetBulb(t, W, p);
      case 'tdp': return dewPoint(W, p);
    }
    return NaN;
  }

  /** W from known t and one other property. */
  function wGivenT(t, key, val, p) {
    switch (key) {
      case 'W': return val;
      case 'RH': return wFromRH(t, val, p);
      case 'h': return (val - 1.006 * t) / (2501 + 1.86 * t);
      case 'twb': return wFromWetBulb(t, val, p);
      case 'tdp': return wsat(val, p);
    }
    return NaN;
  }

  /** t from known W and one other property (RH, h, twb). */
  function tGivenW(W, key, val, p) {
    switch (key) {
      case 'h': return tFromHWp(val, W, p);
      case 'RH': return bisect(t => relHum(t, W, p) - val, -100, 200, 1e-9);
      case 'twb': return bisect(t => wetBulb(t, W, p) - val, dewPoint(W, p) - 1e-6, 250, 1e-9);
    }
    return NaN;
  }

  /**
   * Solve a state from two properties. a/b are keys of INPUT_KEYS, values in SI
   * (RH as fraction 0–1). Returns {t, W} or throws Error with a readable message.
   */
  /** Error with a code, so the user interface can show a translated message. */
  function solveError(code, msg) { const e = new Error(msg); e.code = code; return e; }
  /** Throws when a dry-bulb temperature lies outside the valid range of the equations. */
  function checkRange(t) {
    if (t < T_LO - 1e-9 || t > T_HI + 1e-9) throw solveError('errTRange', 'The temperature is outside the valid range of the equations (−100 to +200 °C).');
  }

  function solve(a, va, b, vb, p) {
    if (a === b) throw solveError('errSame', 'Choose two different properties.');
    if (!isFinite(va) || !isFinite(vb)) throw solveError('errNumbers', 'Enter valid numbers.');
    for (const [k, v] of [[a, va], [b, vb]]) if (k === 't' || k === 'twb' || k === 'tdp') checkRange(v);
    let t, W;
    if (b === 't') { [a, va, b, vb] = [b, vb, a, va]; }
    const wKeys = ['W', 'tdp'];
    if (a === 't') {
      t = va;
      W = wGivenT(t, b, vb, p);
    } else if (wKeys.includes(a) || wKeys.includes(b)) {
      if (wKeys.includes(a) && wKeys.includes(b)) throw solveError('errDependent', 'Humidity ratio and dew point are not independent.');
      if (wKeys.includes(b)) { [a, va, b, vb] = [b, vb, a, va]; }
      W = a === 'W' ? va : wsat(va, p);
      t = tGivenW(W, b, vb, p);
    } else {
      // Two of RH, h, twb: search on dry bulb temperature.
      const g = tt => propOf(b, tt, wGivenT(tt, a, va, p), p) - vb;
      let lo = -100, prev = g(lo), found = false;
      for (let tt = -99; tt <= 200; tt += 1) {
        const cur = g(tt);
        if (isFinite(prev) && isFinite(cur) && prev * cur <= 0) { t = bisect(g, tt - 1, tt, 1e-9); found = true; break; }
        prev = cur; lo = tt;
      }
      if (!found) throw solveError('errNoState', 'No state found for this combination.');
      W = wGivenT(t, a, va, p);
    }
    if (!isFinite(t) || !isFinite(W)) throw solveError('errNoState', 'No state found for this combination.');
    if (W < -1e-9) throw solveError('errNegative', 'Resulting humidity ratio is negative – check the values.');
    W = Math.max(W, 0);
    // fog states (x above saturation) are defined by t and x or by x and h; the other pairs reach only up to saturation
    const fogOk = (a === 'W' && (b === 't' || b === 'h')) || (b === 'W' && (a === 't' || a === 'h'));
    if (!fogOk && W > wsat(t, p) * (1 + 1e-6)) throw solveError('errSupersat', 'State is supersaturated (RH > 100 %).');
    checkRange(t);
    return { t, W };
  }

  /* ---------- heat recovery ---------- */

  /**
   * Heat exchanger effectiveness ε (heat flow / the largest possible one) from NTU and the capacity ratio
   * Cr = C_min / C_max (0 … 1). type: 'counter' (counterflow plate), 'cross' (crossflow plate, both streams unmixed,
   * the usual approximation) or 'wheel' (rotary wheel at normal speed, as counterflow).
   */
  function hxEffectiveness(type, ntu, cr) {
    if (!(ntu > 0)) return 0;
    if (type === 'cross') return 1 - Math.exp(Math.pow(ntu, 0.22) / cr * (Math.exp(-cr * Math.pow(ntu, 0.78)) - 1));
    if (Math.abs(1 - cr) < 1e-9) return ntu / (1 + ntu);
    const e = Math.exp(-ntu * (1 - cr));
    return (1 - e) / (1 - cr * e);
  }

  /**
   * Supply-side efficiency at the real flows from an efficiency eta0 given at equal flows (both equal to the supply
   * flow). cS, cE: capacity rates of supply and extract air (or their dry-air mass flows for the humidity efficiency).
   * The exchanger's UA (or its mass transfer) is taken as the one at the rating; ε-NTU for the real ratio.
   */
  function hrRealEff(type, eta0, cS, cE) {
    if (!(eta0 > 0)) return 0;
    if (!(cS > 0 && cE > 0) || Math.abs(cS - cE) <= 1e-12 * cS) return eta0;
    const e0 = Math.min(eta0, 0.995);
    const ntu0 = bisect(n => hxEffectiveness(type, n, 1) - e0, 1e-9, 1000, 1e-10);
    const cmin = Math.min(cS, cE), cmax = Math.max(cS, cE);
    return Math.min(1, hxEffectiveness(type, ntu0 * cS / cmin, cmin / cmax) * cmin / cS);
  }

  /**
   * Heat recovery from supply air `from` ({t, W}) with temperature efficiency etaT (0–1) against the other air stream
   * (extract air) o = {t, W}. opts: etaX humidity efficiency (0 = sensible only), basis 'real' (efficiencies at the
   * real flows) or 'equal' (given at equal flows, corrected with hx = 'counter' | 'cross' | 'wheel'), mS, mE dry-air
   * mass flows of supply and extract air [kg/s] (missing: equal). Returns {t, W, etaT, etaX, out: {t, W}} – out is
   * the state in which the extract air leaves (energy and moisture balance). Air cooled below its dew point leaves
   * as fog: condS, condE are its liquid water (condensate) [kg per kg of dry air] of the supply and of the extract air.
   */
  function heatRecovery(from, etaT, o, p, opts) {
    const op = opts || {};
    const etaX0 = isFinite(op.etaX) ? op.etaX : 0;
    if (!(etaT > 0 && etaT <= 1)) throw solveError('errEff', 'The efficiency must be above 0 and at most 100 %.');
    if (!(etaX0 >= 0 && etaX0 <= 1)) throw solveError('errEffX', 'The humidity efficiency must be between 0 and 100 %.');
    if (!o || !isFinite(o.t) || !isFinite(o.W)) throw solveError('errNumbers', 'Enter valid numbers.');
    const flows = op.mS > 0 && op.mE > 0;
    const cpS = 1.006 + 1.86 * from.W, cpE = 1.006 + 1.86 * o.W;
    let eT = etaT, eX = etaX0;
    if (op.basis === 'equal' && flows) {
      eT = hrRealEff(op.hx, etaT, op.mS * cpS, op.mE * cpE);
      eX = hrRealEff(op.hx, etaX0, op.mS, op.mE);
    }
    const t = from.t + eT * (o.t - from.t), W = from.W + eX * (o.W - from.W);
    const r = flows ? op.mS / op.mE : 1;   // supply : extract
    // extract air: energy balance (with the enthalpy of liquid water in fog states) and moisture balance
    const hE = hTotal(o.t, o.W, p) - r * (hTotal(t, W, p) - hTotal(from.t, from.W, p)), WE = o.W - r * (W - from.W);
    const out = { t: tFromHWp(hE, WE, p), W: WE };
    // air cooled below its dew point leaves as fog: the liquid water [kg/kg dry air] is the condensate
    return { t, W, etaT: eT, etaX: eX, out, condS: liquid(t, W, p), condE: liquid(out.t, WE, p) };
  }

  /* ---------- fan and room ---------- */

  /**
   * Air temperature after a fan with the pressure rise dp [Pa] and the efficiency eta (0–1): all the power taken up,
   * dp·v/eta per kg of dry air (v at the inlet), ends as heat in the air. The change of p itself is neglected.
   */
  function fanOutlet(from, dp, eta, p) {
    if (!(eta > 0 && eta <= 1)) throw solveError('errEff', 'The efficiency must be above 0 and at most 100 %.');
    if (!(dp >= 0)) throw solveError('errFanRise', 'The pressure rise and the temperature rise of a fan cannot be negative.');
    const v = specVolume(from.t, Math.min(from.W, wsat(from.t, p)), p);
    return tFromHWp(hTotal(from.t, from.W, p) + dp / 1000 * v / eta, from.W, p);
  }

  /**
   * Room: supply air `from` takes up the loads and becomes the room (extract) air. load: qs sensible load [kW] and
   * either ql latent load [kW] or mw moisture load [kg/s] (gains positive, losses negative); m dry-air mass flow [kg/s].
   * Split of the heat as in the process table: Q_s = m·(1,006 + 1,86·x̄)·Δt, Q_l = m·(2501 + 1,86·t̄)·Δx. With negative
   * loads it gives the supply air needed for a room state. Returns {t, W, ql, mw}.
   */
  function roomState(from, load, m, p) {
    if (!(m > 0)) throw solveError('errRoomFlow', 'The room needs the airflow of the sequence.');
    const water = isFinite(load.mw);
    if (!isFinite(load.qs) || !(water || isFinite(load.ql))) throw solveError('errNumbers', 'Enter valid numbers.');
    let dt = 0, dW = water ? load.mw / m : 0;
    for (let i = 0; i < 50; i++) {
      const old = dt;
      if (!water) dW = load.ql / (m * (2501 + 1.86 * (from.t + dt / 2)));
      dt = load.qs / (m * (1.006 + 1.86 * (from.W + dW / 2)));
      if (Math.abs(dt - old) < 1e-12) break;
    }
    const W = from.W + dW;
    if (W < -1e-12) throw solveError('errNegative', 'Resulting humidity ratio is negative – check the values.');
    checkRange(from.t + dt);
    const ql = water ? load.mw * (2501 + 1.86 * (from.t + dt / 2)) : load.ql;
    const t = tFromHWp(hTotal(from.t, from.W, p) + (load.qs + ql) / m, W, p);   // also a fog state
    return { t, W: Math.max(0, W), ql, mw: m * dW };
  }

  /** Dry-air mass flow [kg/s] with which supply air `from` keeps the room at tRoom, or NaN when it cannot (wrong side of tRoom). */
  function roomFlow(from, tRoom, load) {
    const dt = tRoom - from.t, mw = isFinite(load.mw) ? load.mw : load.ql / (2501 + 1.86 * (tRoom + from.t) / 2);
    if (Math.abs(dt) < 1e-6) return NaN;
    const m = (load.qs / dt - 0.93 * mw) / (1.006 + 1.86 * from.W);
    return m > 0 && isFinite(m) ? m : NaN;
  }

  /**
   * One process step from state `from` ({t, W}) with a single target value.
   *   type 'heat'      – constant x; target t (higher) or RH (lower)
   *                      key 'hrEff': sensible heat recovery with temperature efficiency val (0–1) against the
   *                      other air stream at opts.tRef [°C]: t = t0 + val·(tRef − t0) (heats or cools, x constant)
   *   type 'hr'        – heat recovery: only key 'hrEff' (temperature efficiency); the other air stream is
   *                      opts.tRef [°C] with humidity ratio opts.xRef; opts.etaX, basis, hx, mS, mE as heatRecovery()
   *   type 'cool'      – target t: constant x until φ reaches opts.rhMax (default 1 = saturation),
   *                      below that the air leaves at φ = rhMax (coil outlet, condensation);
   *                      target RH: constant x (must be ≤ rhMax);
   *                      target W: dehumidify, the air leaves at that x with φ = rhMax
   *                      key 'adpBf': coil model with apparatus dew point opts.adp [°C] and bypass
   *                      factor val: outlet = ADP + val·(inlet − ADP), mixed in (x, h) – rhMax not used
   *                      key 'adpT': same model, val = outlet temperature; the bypass factor follows
   *   type 'steam'     – steam humidification, constant t; target W or RH (higher)
   *   type 'adiabatic' – adiabatic (evaporative) humidification, constant h; target t (lower), W or RH (higher)
   *   type 'fan'       – constant x; key 'fanDp': val = pressure rise [Pa] with the efficiency opts.eta (fanOutlet()),
   *                      key 'fanDt': val = temperature rise [K]
   *   type 'room'      – room loads: key 'roomQs', val = sensible load [kW]; opts.ql [kW] or opts.mw [kg/s], opts.m [kg/s]
   *                      as in roomState()
   * key ∈ {'t', 'W', 'RH', 'adpBf', 'adpT', 'hrEff', 'fanDp', 'fanDt', 'roomQs'}, val in SI (RH and BF as fractions). Returns {t, W}; throws coded errors.
   */
  function processStep(type, from, key, val, p, opts) {
    const t0 = from.t, W0 = from.W;
    const rhMax = opts && isFinite(opts.rhMax) ? opts.rhMax : 1;
    if (!(rhMax > 0 && rhMax <= 1 + 1e-9)) throw solveError('errRhMaxRange', 'The maximum φ at the coil outlet must be between 0 and 100 %.');
    const rh0 = relHum(t0, W0, p), h0 = hTotal(t0, W0, p);
    const tolT = 1e-9, tolW = 1e-12;
    const dirErr = () => solveError('errProcDir', 'The target is in the wrong direction for this process.');
    const keyErr = () => solveError('errProcKey', 'This target is not available for this process.');
    if (!isFinite(val)) throw solveError('errNumbers', 'Enter valid numbers.');
    if (key === 'RH' && (val <= 0 || val > 1 + 1e-9)) throw solveError('errRH', 'Relative humidity must be between 0 and 100 %.');
    let t, W;
    switch (type) {
      case 'hr': {
        if (key !== 'hrEff') throw keyErr();
        const tRef = opts && opts.tRef;
        if (!isFinite(tRef)) throw solveError('errNumbers', 'Enter valid numbers.');
        const xRef = opts && isFinite(opts.xRef) ? opts.xRef : W0;   // no extract humidity: sensible only
        ({ t, W } = heatRecovery(from, val, { t: tRef, W: xRef }, p, opts));
        break;
      }
      case 'fan':
        W = W0;
        if (key === 'fanDp') t = fanOutlet(from, val, opts && opts.eta, p);
        else if (key === 'fanDt') {
          if (val < 0) throw solveError('errFanRise', 'The pressure rise and the temperature rise of a fan cannot be negative.');
          t = t0 + val;
        } else throw keyErr();
        break;
      case 'room':
        if (key !== 'roomQs') throw keyErr();
        ({ t, W } = roomState(from, { qs: val, ql: opts && opts.ql, mw: opts && opts.mw }, opts && opts.m, p));
        break;
      case 'heat':
        W = W0;
        if (key === 't') { if (val < t0 - tolT) throw dirErr(); t = val; }
        else if (key === 'RH') { if (val > rh0 + 1e-9) throw dirErr(); t = tGivenW(W0, 'RH', val, p); }
        else if (key === 'hrEff') {
          if (!(val > 0 && val <= 1)) throw solveError('errEff', 'The efficiency must be above 0 and at most 100 %.');
          const tRef = opts && opts.tRef;
          if (!isFinite(tRef)) throw solveError('errNumbers', 'Enter valid numbers.');
          t = t0 + val * (tRef - t0);
        }
        else throw keyErr();
        break;
      case 'cool':
        if (key === 't') { if (val > t0 + tolT) throw dirErr(); t = val; W = Math.min(W0, wFromRH(val, rhMax, p)); }
        else if (key === 'RH') {
          if (val < rh0 - 1e-9) throw dirErr();
          if (val > rhMax + 1e-9) throw solveError('errRhMax', 'The target relative humidity is above the maximum φ at the coil outlet.');
          W = W0; t = tGivenW(W0, 'RH', val, p);
        } else if (key === 'W') {
          if (val > W0 + tolW || val <= 0) throw dirErr();
          W = val; t = rhMax >= 1 - 1e-12 ? dewPoint(val, p) : tGivenW(val, 'RH', rhMax, p);
          if (t > t0 + 1e-6) throw dirErr();
        } else if (key === 'adpBf' || key === 'adpT') {
          const A = adpPoint(from, opts && opts.adp, p);
          let bf;
          if (key === 'adpBf') {
            if (!(val >= 0 && val < 1)) throw solveError('errBf', 'The bypass factor must be at least 0 and below 1.');
            bf = val;
          } else {
            if (!(val >= A.t - 1e-9 && val <= t0 + 1e-9)) throw solveError('errAdpT', 'The outlet temperature must be between the ADP and the inlet temperature.');
            bf = bisect(k => tFromHW(A.h + k * (h0 - A.h), A.W + k * (W0 - A.W)) - val, 0, 1, 1e-12);
          }
          W = A.W + bf * (W0 - A.W);
          t = tFromHW(A.h + bf * (h0 - A.h), W);
        }
        else throw keyErr();
        break;
      case 'steam':
        t = t0;
        if (key === 'W') W = val;
        else if (key === 'RH') W = wFromRH(t0, val, p);
        else throw keyErr();
        if (W < W0 - tolW) throw dirErr();
        break;
      case 'adiabatic':
        if (key === 't') {
          if (val > t0 + tolT) throw dirErr();
          t = val; W = (h0 - 1.006 * t) / (2501 + 1.86 * t);
          // below the adiabatic saturation temperature: not reachable (the fog isotherms run almost along h = const.)
          if (W > wsat(t, p) * (1 + 1e-6)) throw solveError('errSupersat', 'State is supersaturated (RH > 100 %).');
        }
        else if (key === 'W') { if (val < W0 - tolW) throw dirErr(); W = val; t = tFromHWp(h0, W, p); }
        else if (key === 'RH') { if (val < rh0 - 1e-9) throw dirErr(); ({ t, W } = solve('h', h0, 'RH', val, p)); }
        else throw keyErr();
        break;
      default:
        throw keyErr();
    }
    if (!isFinite(t) || !isFinite(W)) throw solveError('errNoState', 'No state found for this combination.');
    if (W < -tolW) throw solveError('errNegative', 'Resulting humidity ratio is negative – check the values.');
    checkRange(t);   // above saturation the result is a fog state
    return { t, W: Math.max(W, 0) };
  }

  /**
   * Apparatus dew point (ADP) of a cooling coil for inlet `from`: the saturated state at the
   * effective coil surface temperature tAdp. The straight coil line from the inlet must reach the
   * saturation curve first at the ADP. Returns {t, W, h}; throws coded errors.
   */
  function adpPoint(from, tAdp, p) {
    if (!isFinite(tAdp)) throw solveError('errNumbers', 'Enter valid numbers.');
    const Wa = wsat(tAdp, p);
    if (!(Wa < from.W - 1e-9)) throw solveError('errAdpHigh', 'The ADP must be below the dew point of the inlet air.');
    const ha = enthalpy(tAdp, Wa), h0 = enthalpy(from.t, from.W);
    for (let i = 1; i < 200; i++) {
      const k = i / 200, W = from.W + (Wa - from.W) * k, h = h0 + (ha - h0) * k;
      if (W > wsat(tFromHW(h, W), p) * (1 + 1e-7)) {
        throw solveError('errAdpLine', 'The straight coil line from the inlet to this ADP crosses the saturation curve – the ADP is too low for this inlet air. Choose a higher ADP.');
      }
    }
    return { t: tAdp, W: Wa, h: ha };
  }

  /**
   * ADP and bypass factor of a cooling & dehumidifying process a → b, read from the chart: the
   * straight coil line a → b extended until it meets the saturation curve; BF = 1 − 1/k where the
   * ADP is at a + k·(b − a). Returns {t, W, bf}, or null if the process does not dehumidify or the
   * straight line a → b itself crosses the saturation curve (no straight coil line reaches b).
   */
  function coilADP(a, b, p) {
    if (a.W > wsat(a.t, p) || b.W > wsat(b.t, p) * (1 + 1e-9)) return null;   // fog: no coil line
    const ha = enthalpy(a.t, a.W), hb = enthalpy(b.t, b.W);
    if (!(b.W < a.W - 1e-7) || !(hb < ha)) return null;
    const at = k => { const W = a.W + (b.W - a.W) * k, h = ha + (hb - ha) * k; return { W, t: tFromHW(h, W) }; };
    const f = k => { const q = at(k); return q.W - wsat(q.t, p); };
    for (let i = 1; i < 60; i++) if (f(i / 60) > wsat(at(i / 60).t, p) * 1e-7) return null;
    if (relHum(b.t, b.W, p) >= 1 - 1e-6) return { t: b.t, W: b.W, bf: 0 };
    const kMax = a.W / (a.W - b.W);   // x = 0 there
    let lo = 1;
    for (let i = 1; i <= 400; i++) {
      const k = 1 + (kMax - 1) * i / 400;
      if (f(k) > 0) {
        const kk = bisect(f, lo, k, 1e-12);
        if (!isFinite(kk)) return null;
        const q = at(kk);
        return { t: q.t, W: q.W, bf: 1 - 1 / kk };
      }
      lo = k;
    }
    return null;
  }

  /** Name of the process between two states, as a key: heat, cool, coolDehum, dehum, steam, adiabatic, heatHum, coolHum, none. */
  function classify(a, b) {
    const dt = b.t - a.t, dW = b.W - a.W;
    const dh = enthalpy(b.t, b.W) - enthalpy(a.t, a.W);
    if (Math.abs(dW) < 1e-6) return Math.abs(dt) < 1e-3 ? 'none' : (dt > 0 ? 'heat' : 'cool');
    if (dW < 0) return dt < 0 ? 'coolDehum' : 'dehum';
    if (Math.abs(dh) < 0.05) return 'adiabatic';
    if (Math.abs(dt) < 0.05) return 'steam';
    return dt > 0 ? 'heatHum' : 'coolHum';
  }

  /**
   * Drawing path of a process from state a to state b ({t, W}) that never enters the fog region.
   *
   * Coil and mixing processes are straight lines in (x, h) coordinates. The unsaturated region
   * h ≥ h_sat(x) lies above a concave curve, so a straight line between two states close to
   * saturation (e.g. a cooling coil with a saturated outlet) can cut through the fog region.
   * The path returned is then the shortest line that stays unsaturated – the upper convex hull
   * of a, b and the saturation curve between them (a "taut string" over the curve): a straight
   * coil line that touches the saturation curve tangentially, follows it, and leaves it
   * tangentially towards b. If the straight line is valid it is returned unchanged.
   * rhLim (0–1, default 1) replaces the saturation curve by the curve φ = rhLim, e.g. the max. φ
   * at a cooling coil outlet; it is raised to the endpoints' own φ if they lie above it.
   * Returns an array of {t, W} from a to b, sampled densely enough to draw on either chart.
   */
  function processPath(a, b, p, rhLim) {
    // Limit curve φ = lim. Never below the endpoints' own φ, so both ends always lie on or under it.
    let lim = isFinite(rhLim) && rhLim > 0 ? Math.min(rhLim, 1) : 1;
    lim = Math.min(1, Math.max(lim, relHum(a.t, a.W, p), relHum(b.t, b.W, p)));
    const wLim = t => (lim >= 1 ? wsat(t, p) : wFromRH(t, lim, p));
    const tLim = W => tsatFromP(pwFromW(W, p) / lim);
    const ha = enthalpy(a.t, a.W), hb = enthalpy(b.t, b.W);
    const sampleLine = (W1, h1, W2, h2, n, out) => {
      for (let i = 1; i <= n; i++) {
        const k = i / n, W = W1 + (W2 - W1) * k, h = h1 + (h2 - h1) * k;
        out.push({ t: tFromHW(h, W), W });
      }
    };
    const straight = () => { const out = [{ t: a.t, W: a.W }]; sampleLine(a.W, ha, b.W, hb, 12, out); return out; };
    const fogA = a.W > wsat(a.t, p) * (1 + 1e-9), fogB = b.W > wsat(b.t, p) * (1 + 1e-9);
    if (fogA || fogB) {
      // A fog state at an end: the line stays out of the fog region up to the saturation curve and reaches the fog
      // state only along its fog isotherm (constant t, from the saturated state at that temperature).
      const sat = q => ({ t: q.t, W: wsat(q.t, p) });
      const a1 = fogA ? sat(a) : a, b1 = fogB ? sat(b) : b;
      const mid = processPath(a1, b1, p, rhLim);
      return (fogA ? [{ t: a.t, W: a.W }] : []).concat(mid, fogB ? [{ t: b.t, W: b.W }] : []);
    }
    if (Math.abs(a.W - b.W) < 1e-9) return straight();   // constant x never crosses a φ curve
    // Is the straight line valid?
    let ok = true;
    for (let i = 1; i < 60 && ok; i++) {
      const k = i / 60, W = a.W + (b.W - a.W) * k, h = ha + (hb - ha) * k;
      if (W > wLim(tFromHW(h, W)) * (1 + 1e-9)) ok = false;
    }
    if (ok) return straight();

    // Upper convex hull in (W, h) of: left end, limit curve between, right end.
    const flip = a.W > b.W;               // build from low W to high W, reverse at the end
    const lo = flip ? { W: b.W, h: hb, t: b.t } : { W: a.W, h: ha, t: a.t };
    const hi = flip ? { W: a.W, h: ha, t: a.t } : { W: b.W, h: hb, t: b.t };
    const t1 = tLim(lo.W), t2 = tLim(hi.W);
    const pts = [{ W: lo.W, h: lo.h, sat: false, t: lo.t }];
    const N = 240;
    for (let i = 1; i < N; i++) {
      const t = t1 + (t2 - t1) * i / N, W = wLim(t);
      pts.push({ W, h: enthalpy(t, W), sat: true, t });
    }
    pts.push({ W: hi.W, h: hi.h, sat: false, t: hi.t });
    const hull = [];
    const cross = (o, q, r) => (q.W - o.W) * (r.h - o.h) - (q.h - o.h) * (r.W - o.W);
    for (const q of pts) {
      while (hull.length >= 2 && cross(hull[hull.length - 2], hull[hull.length - 1], q) >= 0) hull.pop();
      hull.push(q);
    }
    // Convert to states; sample long straight edges so the t–x chart draws them correctly.
    const out = [{ t: hull[0].t, W: hull[0].W }];
    for (let i = 1; i < hull.length; i++) {
      const q0 = hull[i - 1], q1 = hull[i];
      if (q0.sat && q1.sat) out.push({ t: q1.t, W: q1.W });
      else {
        sampleLine(q0.W, q0.h, q1.W, q1.h, 10, out);
        out[out.length - 1] = { t: q1.t, W: q1.W };
      }
    }
    // Chords between neighbouring curve samples can cross the limit curve by a hair
    // (< 1e-5 in φ); put such samples back onto the curve at the same enthalpy.
    for (let i = 1; i < out.length - 1; i++) {
      const q = out[i];
      if (q.W > wLim(q.t)) {
        const h = enthalpy(q.t, q.W);
        const ts = bisect(t => enthalpy(t, wLim(t)) - h, t1 - 1, t2 + 1, 1e-9);
        if (isFinite(ts)) out[i] = { t: ts, W: wLim(ts) };
      }
    }
    return flip ? out.reverse() : out;
  }

  /**
   * Adiabatic mixing of two air streams. m1, m2 are dry-air mass flows (or fractions).
   * Returns {t, W, h, fog} – fog true if the mixture lies in the fog region.
   */
  function mix(s1, s2, m1, m2, p) {
    const m = m1 + m2;
    const W = (m1 * s1.W + m2 * s2.W) / m;
    const h = (m1 * hTotal(s1.t, s1.W, p) + m2 * hTotal(s2.t, s2.W, p)) / m;
    const t = tFromHWp(h, W, p);
    return { t, W, h, fog: W > wsat(t, p) * (1 + 1e-6) };   // fog: the mixture contains liquid water
  }

  const api = {
    T0, EPS, P_STD, INPUT_KEYS, T_LO, T_HI, METHOD,
    pws, tsatFromP, pressureFromAltitude, altitudeFromPressure,
    wFromPw, pwFromW, wsat, enthalpy, tFromHW, specVolume, density, relHum,
    dewPoint, wFromRH, wFromWetBulb, tOnWetBulbLine, wetBulb, hCondensate, adpPoint, coilADP,
    hxEffectiveness, hrRealEff, heatRecovery, fanOutlet, roomState, roomFlow, liquid, hTotal, tFromHWp,
    state, solve, mix, bisect, processStep, classify, processPath,
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Psychro = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
