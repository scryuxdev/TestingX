/* RBLX Detective OSINT - background/cache.js
   Cache local con TTL: memoria (rapida) + chrome.storage.local (persistente).
   Corresponde a la capa "Local Cache" de la arquitectura. Las claves en disco
   usan el prefijo rdo_cache_ para poder podarse de forma independiente. */

const Cache = {
  mem: new Map(),

  async get(key) {
    const m = this.mem.get(key);
    if (m && m.exp > Date.now()) return m.v;
    if (m) this.mem.delete(key);

    const storeKey = KEYS.CACHE(key);
    const res = await Store.get([storeKey]);
    const hit = res[storeKey];
    if (hit && hit.exp > Date.now()) {
      this.mem.set(key, hit);
      return hit.v;
    }
    if (hit) await Store.remove([storeKey]);
    return null;
  },

  async set(key, value, ttlMs) {
    const rec = { v: value, exp: Date.now() + ttlMs };
    this.mem.set(key, rec);
    await Store.set({ [KEYS.CACHE(key)]: rec });
    return value;
  },

  /* Limpieza periodica (alarma rdo_prune). Devuelve cuantas claves murieron. */
  async prune() {
    const all = await new Promise(res => chrome.storage.local.get(null, d => res(d || {})));
    const now = Date.now();
    const dead = Object.keys(all).filter(k =>
      k.startsWith('rdo_cache_') && all[k] && all[k].exp <= now
    );
    if (dead.length) await Store.remove(dead);
    for (const [k, v] of this.mem) if (v.exp <= now) this.mem.delete(k);
    return dead.length;
  }
};
