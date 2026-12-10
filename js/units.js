/*
 * Unit definitions. Each unit converts from SI as: display = SI * f + o.
 * SI bases: °C, kg/kg, kJ/kg, m³/kg, kg/m³, Pa, m, fraction (RH).
 */
(function (root) {
  'use strict';

  const QUANTITIES = {
    temp: {
      label: 'Temperature',
      units: {
        '°C': { f: 1, o: 0, d: 1 },
        '°F': { f: 1.8, o: 32, d: 1 },
        'K': { f: 1, o: 273.15, d: 1 },
      },
    },
    hum: {
      label: 'Humidity ratio x',
      units: {
        'g/kg': { f: 1000, o: 0, d: 2 },
        'kg/kg': { f: 1, o: 0, d: 5 },
        'gr/lb': { f: 7000, o: 0, d: 1 },
      },
    },
    enth: {
      label: 'Enthalpy',
      units: {
        'kJ/kg': { f: 1, o: 0, d: 1 },
        'kcal/kg': { f: 1 / 4.1868, o: 0, d: 2 },
        'Btu/lb': { f: 0.429923, o: 0, d: 2 },
      },
    },
    vol: {
      label: 'Specific volume',
      units: {
        'm³/kg': { f: 1, o: 0, d: 4 },
        'ft³/lb': { f: 16.018463, o: 0, d: 3 },
      },
    },
    dens: {
      label: 'Density',
      units: {
        'kg/m³': { f: 1, o: 0, d: 4 },
        'lb/ft³': { f: 0.06242796, o: 0, d: 5 },
      },
    },
    press: {
      label: 'Pressure',
      units: {
        'kPa': { f: 1e-3, o: 0, d: 3 },
        'Pa': { f: 1, o: 0, d: 0 },
        'hPa': { f: 1e-2, o: 0, d: 1 },
        'bar': { f: 1e-5, o: 0, d: 5 },
        'psi': { f: 1 / 6894.757, o: 0, d: 3 },
        'inHg': { f: 1 / 3386.389, o: 0, d: 2 },
        'mmHg': { f: 1 / 133.3224, o: 0, d: 1 },
      },
    },
    len: {
      label: 'Altitude',
      units: {
        'm': { f: 1, o: 0, d: 0 },
        'ft': { f: 3.28084, o: 0, d: 0 },
      },
    },
    // Airflow: SI base m³/s for volume flows, kg/s (dry air) for mass flows.
    flow: {
      label: 'Airflow',
      units: {
        'm³/h': { f: 3600, o: 0, d: 0, kind: 'vol' },
        'm³/s': { f: 1, o: 0, d: 3, kind: 'vol' },
        'l/s': { f: 1000, o: 0, d: 0, kind: 'vol' },
        'cfm': { f: 2118.88, o: 0, d: 0, kind: 'vol' },
        'kg/s': { f: 1, o: 0, d: 3, kind: 'mass' },
        'kg/h': { f: 3600, o: 0, d: 0, kind: 'mass' },
        'lb/h': { f: 7936.64, o: 0, d: 0, kind: 'mass' },
      },
    },
    // Power: SI base kW.
    power: {
      label: 'Power',
      units: {
        'kW': { f: 1, o: 0, d: 2 },
        'W': { f: 1000, o: 0, d: 0 },
        'kcal/h': { f: 859.845, o: 0, d: 0 },
        'Btu/h': { f: 3412.14, o: 0, d: 0 },
        'TR': { f: 0.284345, o: 0, d: 2 },
      },
    },
    // Water (condensate / humidifier) flow: SI base kg/s.
    water: {
      label: 'Water flow',
      units: {
        'kg/h': { f: 3600, o: 0, d: 2 },
        'kg/s': { f: 1, o: 0, d: 5 },
        'l/h': { f: 3600, o: 0, d: 2 },
        'lb/h': { f: 7936.64, o: 0, d: 2 },
      },
    },
  };

  const PRESETS = {
    SI: { temp: '°C', hum: 'g/kg', enth: 'kJ/kg', vol: 'm³/kg', dens: 'kg/m³', press: 'kPa', len: 'm', flow: 'm³/h', power: 'kW', water: 'kg/h' },
    IP: { temp: '°F', hum: 'gr/lb', enth: 'Btu/lb', vol: 'ft³/lb', dens: 'lb/ft³', press: 'psi', len: 'ft', flow: 'cfm', power: 'Btu/h', water: 'lb/h' },
  };

  /** Which quantity each state property belongs to. */
  const PROP_QTY = { t: 'temp', twb: 'temp', tdp: 'temp', W: 'hum', h: 'enth', v: 'vol', rho: 'dens', pw: 'press', p: 'press' };

  class Units {
    constructor(sel) { this.sel = Object.assign({}, PRESETS.SI, sel || {}); }
    def(q) { return QUANTITIES[q].units[this.sel[q]]; }
    sym(q) { return this.sel[q]; }
    /** SI → display */
    to(q, v) { const u = this.def(q); return v * u.f + u.o; }
    /** display → SI */
    from(q, v) { const u = this.def(q); return (v - u.o) / u.f; }
    /** SI difference → display difference (no offset) */
    toDelta(q, v) { return v * this.def(q).f; }
    decimals(q) { return this.def(q).d; }
  }

  const api = { QUANTITIES, PRESETS, PROP_QTY, Units };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.PsyUnits = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
