/* RBLX Detective OSINT - shared/bridge.js
   Puente central WASM (capa nativa de la arquitectura). Carga los modulos
   compilados y, si el .wasm AUN NO ESTA COMPILADO o falla al cargar,
   degrada AUTOMATICAMENTE a la implementacion JavaScript identica.

   Division de capas:
   - rust_core.wasm  (Rust, no_std): cruce masivo de groupId/ownerId,
     recorrido del grafo de alts (BFS) y agregacion/filtrado del
     historial de 45 dias.
   - cpp_math.wasm   (C++, freestanding): puntajes ponderados de riesgo
     en lote, curvas de normalizacion, escalas de intensidad para
     variables CSS/UI y deteccion de anomalias (z-score).
   - Todo lo demas (DOM, red, storage, UI, animaciones) sigue en JS/CSS.

   Los metodos son SINCRONOS: si el wasm todavia no termino de cargar,
   ejecutan el camino JS. En cuanto Bridge.init() resuelve, los metodos
   pasan a usar wasm de forma transparente. Bridge.status dice que motor
   se uso por ultima vez por modulo ('wasm' | 'js'). */

const Bridge = {
  status: { rust: 'js', cpp: 'js' },
  ready: null,
  _rust: null,
  _cpp: null,
  _used: { rust: 'js', cpp: 'js' },

  /* Carga ambos modulos. Nunca lanza: siempre degrada a JS. */
  init() {
    if (this.ready) return this.ready;
    this.ready = (async () => {
      this._rust = await this._load('native-wasm/rust-core/rust_core.wasm');
      this._cpp = await this._load('native-wasm/cpp-math/cpp_math.wasm');
      if (this._rust) this.status.rust = 'wasm';
      if (this._cpp) this.status.cpp = 'wasm';
      return this.status;
    })();
    return this.ready;
  },

  async _load(rel) {
    try {
      const url = (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.getURL)
        ? chrome.runtime.getURL(rel)
        : rel;
      const res = await fetch(url);
      if (!res.ok) return null;
      const bytes = await res.arrayBuffer();
      if (!WebAssembly.validate(bytes)) return null;
      const mod = await WebAssembly.instantiate(bytes, { env: { abort: function () {} } });
      const ex = mod.instance.exports;
      if (!ex || !ex.memory) return null;
      /* Validacion de ABI: ambos modulos exponen abi_version() == 1 */
      if (typeof ex.abi_version === 'function' && Number(ex.abi_version()) !== 1) return null;
      return ex;
    } catch (e) {
      return null; /* sin wasm: los metodos usan el camino JS */
    }
  },

  /* --- transporte de datos f64 hacia/desde la lineal del modulo --- */
  _dv(mod) { return new DataView(mod.memory.buffer); },

  _write(mod, ptr, arr) {
    const dv = this._dv(mod);
    for (let i = 0; i < arr.length; i++) {
      dv.setFloat64(ptr + i * 8, Number(arr[i]) || 0, true);
    }
  },

  _read(mod, ptr, n) {
    const dv = this._dv(mod);
    const out = new Array(n);
    for (let i = 0; i < n; i++) out[i] = dv.getFloat64(ptr + i * 8, true);
    return out;
  },

  /* ================================================================
     RUST-CORE: cruce masivo de IDs (grupos/owners marcados).
     userIds y flaggedIds se ordenan; devuelve la interseccion exacta.
     ================================================================ */
  crossIds(userIds, flaggedIds) {
    const a = [...new Set((userIds || []).map(Number))].filter(Number.isFinite).sort((x, y) => x - y);
    const b = [...new Set((flaggedIds || []).map(Number))].filter(Number.isFinite).sort((x, y) => x - y);
    const m = this._rust;
    /* El modulo nativo tambien acepta un lote vacio (interseccion vacia) */
    if (m && a.length + b.length > 0 && a.length + b.length <= 16384) {
      try {
        const ptr = Number(m.in_ptr());
        this._write(m, ptr, a.concat(b));
        const n = Number(m.cross_ids(a.length, b.length));
        this._used.rust = 'wasm';
        return this._read(m, Number(m.out_ptr()), n).map(v => Number(v));
      } catch (e) { /* cae al camino JS */ }
    }
    this._used.rust = 'js';
    const out = [];
    let i = 0, j = 0;
    while (i < a.length && j < b.length) {
      if (a[i] === b[j]) {
        if (!out.length || out[out.length - 1] !== a[i]) out.push(a[i]);
        i++; j++;
      } else if (a[i] < b[j]) i++;
      else j++;
    }
    return out;
  },

  /* ================================================================
     RUST-CORE: componente conexa del grafo de alts (BFS).
     edges = [{a, b}]; devuelve miembros SIN incluir startId.
     ================================================================ */
  graphChain(edges, startId) {
    const start = Number(startId);
    const pairs = [];
    for (const e of (edges || [])) pairs.push(Number(e.a), Number(e.b));
    const m = this._rust;
    if (m && pairs.length && pairs.length <= 32768) {
      try {
        this._write(m, Number(m.in_ptr()), pairs);
        const n = Number(m.graph_chain(pairs.length / 2, start));
        this._used.rust = 'wasm';
        return this._read(m, Number(m.out_ptr()), n).map(v => Number(v));
      } catch (e) { /* cae al camino JS */ }
    }
    this._used.rust = 'js';
    const adj = new Map();
    for (let i = 0; i < pairs.length; i += 2) {
      const a = pairs[i], b = pairs[i + 1];
      if (!adj.has(a)) adj.set(a, []);
      if (!adj.has(b)) adj.set(b, []);
      adj.get(a).push(b);
      adj.get(b).push(a);
    }
    const seen = new Set([start]);
    const q = [start];
    const out = [];
    while (q.length) {
      const cur = q.shift();
      for (const other of (adj.get(cur) || [])) {
        if (seen.has(other)) continue;
        seen.add(other);
        out.push(other);
        q.push(other);
      }
    }
    return out;
  },

  /* ================================================================
     RUST-CORE: agregacion de lotes del historial 45d.
     records = [{placeId, day}] con day = dias atras de la ultima vista.
     Devuelve [{placeId, count, lastDay}] ordenado por lastDay asc.
     ================================================================ */
  histAggregate(records) {
    const recs = (records || []).map(r => ({
      placeId: Number(r.placeId),
      day: Number(r.day) || 0
    })).filter(r => r.placeId > 0);
    const m = this._rust;
    if (m && recs.length && recs.length <= 5461) {
      try {
        const flat = [];
        for (const r of recs) flat.push(r.placeId, r.day, 0);
        this._write(m, Number(m.in_ptr()), flat);
        const t = Number(m.hist_aggregate(recs.length));
        const raw = this._read(m, Number(m.out_ptr()), t * 3);
        this._used.rust = 'wasm';
        return this._triples(raw);
      } catch (e) { /* cae al camino JS */ }
    }
    this._used.rust = 'js';
    const map = new Map();
    for (const r of recs) {
      const c = map.get(r.placeId);
      if (c) {
        c.count += 1;
        if (r.day < c.lastDay) c.lastDay = r.day;
      } else {
        map.set(r.placeId, { placeId: r.placeId, count: 1, lastDay: r.day });
      }
    }
    return [...map.values()].sort((x, y) => x.lastDay - y.lastDay);
  },

  /* ================================================================
     RUST-CORE: filtrado TTL 45d de un lote (day <= cutoffDay).
     records = [{placeId, day}]; devuelve los conservados.
     ================================================================ */
  histFilter(records, cutoffDay) {
    const recs = (records || []).map(r => ({
      placeId: Number(r.placeId),
      day: Number(r.day) || 0
    })).filter(r => r.placeId > 0);
    const cut = Math.max(0, Math.floor(Number(cutoffDay) || 0));
    const m = this._rust;
    if (m && recs.length && recs.length <= 5461) {
      try {
        const flat = [];
        for (const r of recs) flat.push(r.placeId, r.day, 0);
        this._write(m, Number(m.in_ptr()), flat);
        const n = Number(m.hist_filter(recs.length, cut));
        const raw = this._read(m, Number(m.out_ptr()), n * 3);
        this._used.rust = 'wasm';
        return this._triples(raw).map(t => ({ placeId: t.placeId, day: t.lastDay }));
      } catch (e) { /* cae al camino JS */ }
    }
    this._used.rust = 'js';
    return recs.filter(r => r.day <= cut).map(r => ({ placeId: r.placeId, day: r.day }));
  },

  /* OUT de rust: triples [placeId, count, lastDay] -> objetos */
  _triples(raw) {
    const out = [];
    for (let i = 0; i + 2 < raw.length; i += 3) {
      out.push({ placeId: Number(raw[i]), count: Number(raw[i + 1]), lastDay: Number(raw[i + 2]) });
    }
    return out.sort((x, y) => x.lastDay - y.lastDay);
  },

  /* ================================================================
     CPP-MATH: puntajes ponderados de riesgo en lote.
     weights[] y hits[] misma longitud; total recortado a [0, base].
     Devuelve { total, parts[] } (parts = contribucion por senal).
     ================================================================ */
  riskBatch(weights, hits, base) {
    const baseNum = Number(base) || 100;
    const n = Math.min(weights.length, hits.length);
    const w = weights.slice(0, n).map(Number);
    const h = hits.slice(0, n).map(Number);
    const mod = this._cpp;
    if (mod && n > 0) {
      try {
        const ptr = Number(mod.in_f64_ptr());
        this._write(mod, ptr, w.concat(h));
        const total = Number(mod.risk_batch(n, baseNum));
        const parts = this._read(mod, Number(mod.out_f64_ptr()), n);
        this._used.cpp = 'wasm';
        return { total, parts };
      } catch (e) { /* cae al camino JS */ }
    }
    this._used.cpp = 'js';
    const parts = [];
    let total = 0;
    for (let i = 0; i < n; i++) {
      const p = Math.max(0, w[i] * h[i]);
      parts.push(p);
      total += p;
    }
    return { total: Math.min(baseNum, Math.max(0, total)), parts };
  },

  /* ================================================================
     CPP-MATH: normalizacion por lotes a [0,1].
     ================================================================ */
  normalizeBatch(values, lo, hi) {
    const v = (values || []).map(Number);
    const n = v.length;
    const loN = Number(lo), hiN = Number(hi);
    const mod = this._cpp;
    if (mod && n > 0) {
      try {
        this._write(mod, Number(mod.in_f64_ptr()), v);
        mod.normalize_batch(n, loN, hiN);
        this._used.cpp = 'wasm';
        return this._read(mod, Number(mod.out_f64_ptr()), n);
      } catch (e) { /* cae al camino JS */ }
    }
    this._used.cpp = 'js';
    const span = hiN - loN || 1;
    return v.map(x => Math.min(1, Math.max(0, (x - loN) / span)));
  },

  /* ================================================================
     CPP-MATH: curva de intensidad para variables CSS/UI (0..1).
     ================================================================ */
  intensity(x, k) {
    const xn = Math.min(1, Math.max(0, Number(x) || 0));
    const kn = Math.min(1, Math.max(0, Number(k) || 0));
    const mod = this._cpp;
    if (mod) {
      try {
        this._used.cpp = 'wasm';
        return Number(mod.intensity(xn, kn));
      } catch (e) { /* cae al camino JS */ }
    }
    this._used.cpp = 'js';
    const s = xn * xn * (3 - 2 * xn);
    return xn + (s - xn) * kn;
  },

  /* ================================================================
     CPP-MATH: anomalias de una serie (z-score con ventana deslizante).
     Devuelve { max, z[] }.
     ================================================================ */
  anomalyZ(series, window) {
    const s = (series || []).map(Number);
    const n = s.length;
    const win = Math.max(3, Math.min(n || 3, Math.floor(Number(window) || n || 3)));
    const mod = this._cpp;
    if (mod && n >= 3) {
      try {
        this._write(mod, Number(mod.in_f64_ptr()), s);
        const max = Number(mod.anomaly_z(n, win));
        const z = this._read(mod, Number(mod.out_f64_ptr()), n);
        this._used.cpp = 'wasm';
        return { max, z };
      } catch (e) { /* cae al camino JS */ }
    }
    this._used.cpp = 'js';
    const z = new Array(n).fill(0);
    let max = 0;
    for (let i = 0; i < n; i++) {
      const a = Math.max(0, i - win);
      const m = i - a;
      let mean = 0;
      for (let j = a; j < i; j++) mean += s[j];
      mean = m > 0 ? mean / m : 0;
      let varSum = 0;
      for (let j = a; j < i; j++) { const d = s[j] - mean; varSum += d * d; }
      const sd = m > 1 ? Math.sqrt(varSum / m) : 0;
      /* Sin historia suficiente (m < 2) no hay z (igual que el modulo cpp).
         Suelo relativo de sd: historia constante con pico brusco si se marca. */
      let zi = 0;
      if (m >= 2) {
        const sdEff = sd > 1e-9 ? sd : 1e-6 * (1 + Math.abs(mean));
        zi = Math.max(0, (s[i] - mean) / sdEff);
        if (zi > 99) zi = 99;
      }
      z[i] = zi;
      if (zi > max) max = zi;
    }
    return { max, z };
  },

  /* Motor usado en la ULTIMA llamada de cada modulo (panel/arquitectura). */
  lastUsed() {
    return { rust: this._used.rust, cpp: this._used.cpp };
  }
};
