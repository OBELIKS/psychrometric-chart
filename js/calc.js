/*
 * Calculator logic (no page code): the air state from a temperature and ONE humidity value ("anchor").
 * If the humidity is too high for the temperature (relative humidity over 100 %) it is reduced to the saturation value
 * and the result says so (clamped: true), so the caller can show the reduced value.
 */
(function (root) {
  'use strict';
  const P = typeof module !== 'undefined' && module.exports ? require('./psychro.js') : root.Psychro;

  /** Humidity-type quantities that can be typed (and locked): relative humidity, humidity ratio, dew point, vapour pressure, wet bulb, enthalpy. */
  const KEYS = ['RH', 'W', 'tdp', 'pv', 'twb', 'h'];
  const solveError = (code, msg) => { const e = new Error(msg); e.code = code; return e; };

  /** Value of a humidity-type quantity in a state ({t, W, p}) – SI, RH as a fraction, pv in Pa. */
  function valueOf(key, st) { return key === 'pv' ? st.pw : st[key]; }

  /**
   * State at dry-bulb temperature t [°C] and pressure p [Pa] with the humidity quantity `key` equal to `val` (SI).
   * Returns { t, W, state, val, clamped }: val is the anchor value actually used (reduced when clamped).
   * Throws coded errors (errNumbers, errRH, errNegative, errTRange, …).
   */
  function stateFrom(t, key, val, p) {
    if (!KEYS.includes(key)) throw solveError('errNoState', 'No state found for this combination.');
    if (!isFinite(t) || !isFinite(val) || !isFinite(p)) throw solveError('errNumbers', 'Enter valid numbers.');
    let W, clamped = false;
    const Ws = P.wsat(t, p);                 // also checks nothing; the range is checked by the solver below
    P.solve('t', t, 'RH', 0.5, p);           // throws errTRange for a temperature outside the equations
    if (key === 'RH') {
      if (val < 0) throw solveError('errRH', 'Relative humidity must be between 0 and 100 %.');
      if (val > 1) { val = 1; clamped = true; }
      W = P.wFromRH(t, val, p);
    } else if (key === 'W') {
      if (val < 0) throw solveError('errNegative', 'Resulting humidity ratio is negative – check the values.');
      W = val;
    } else if (key === 'pv') {
      if (val < 0) throw solveError('errNegative', 'Resulting humidity ratio is negative – check the values.');
      // at or above the total pressure the formula gives an infinite or negative x: that is saturation
      W = val >= p ? Infinity : P.wFromPw(val, p);
    } else {
      try { W = P.solve('t', t, key, val, p).W; }
      catch (e) {
        if (e.code === 'errSupersat') { W = Ws; clamped = true; }
        else if (e.code === 'errNegative') { W = 0; clamped = true; }
        else throw e;
      }
    }
    if (W > Ws) { W = Ws; clamped = true; }
    const state = P.state(t, W, p);
    const v = clamped ? valueOf(key, state) : val;
    return { t, W, state, val: key === 'RH' ? Math.min(1, v) : v, clamped };
  }

  /** Humidity ratio, dew point and vapour pressure all say only how much water the air holds. */
  const MOISTURE = ['W', 'tdp', 'pv'];

  /**
   * State from two humidity quantities (e.g. a locked x and a typed φ): the temperature is the result.
   * Values in SI as for stateFrom. Returns { t, W, state }; throws coded errors (errCalcDependent when both
   * describe only the moisture content, errNoState, errSupersat, errTRange, …).
   */
  function stateFromPair(k1, v1, k2, v2, p) {
    if (!KEYS.includes(k1) || !KEYS.includes(k2) || k1 === k2) throw solveError('errNoState', 'No state found for this combination.');
    if (!isFinite(v1) || !isFinite(v2) || !isFinite(p)) throw solveError('errNumbers', 'Enter valid numbers.');
    if (MOISTURE.includes(k1) && MOISTURE.includes(k2)) {
      throw solveError('errCalcDependent', 'Humidity ratio, dew point and vapour pressure give the same moisture content: they cannot set the temperature.');
    }
    if ((k1 === 'RH' && v1 <= 0) || (k2 === 'RH' && v2 <= 0)) throw solveError('errRH', 'Relative humidity must be between 0 and 100 %.');
    // the solver knows no vapour pressure: it gives x directly
    const toSolver = (k, v) => {
      if (k !== 'pv') return [k, v];
      if (!(v > 0 && v < p)) throw solveError('errNegative', 'Resulting humidity ratio is negative – check the values.');
      return ['W', P.wFromPw(v, p)];
    };
    const [a, va] = toSolver(k1, v1), [b, vb] = toSolver(k2, v2);
    const { t, W } = P.solve(a, va, b, vb, p);
    return { t, W, state: P.state(t, W, p) };
  }

  const api = { KEYS, valueOf, stateFrom, stateFromPair };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.Calc = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
