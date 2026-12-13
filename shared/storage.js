/* RBLX Detective OSINT - shared/storage.js
   Wrapper minimo sobre chrome.storage.local con lectura-modificacion-escritura.
   Disponible en service worker, content scripts y popup (misma API). */

const Store = {
  async get(keys) {
    return new Promise(resolve => {
      chrome.storage.local.get(keys, res => {
        void chrome.runtime.lastError;
        resolve(res || {});
      });
    });
  },

  async getOne(key, fallback = null) {
    const res = await this.get([key]);
    return key in res ? res[key] : fallback;
  },

  async set(obj) {
    return new Promise((resolve, reject) => {
      chrome.storage.local.set(obj, () => {
        const err = chrome.runtime.lastError;
        if (err) reject(new Error(err.message));
        else resolve(true);
      });
    });
  },

  /* update(key, fn): lectura-modificacion-escritura en un solo callback.
     fn recibe el valor actual (o fallback) y devuelve el nuevo valor. */
  async update(key, fn, fallback = null) {
    const cur = await this.getOne(key, fallback);
    const next = fn(cur === null ? fallback : cur);
    if (next !== undefined) await this.set({ [key]: next });
    return next;
  },

  async remove(keys) {
    return new Promise(resolve => chrome.storage.local.remove(keys, () => resolve(true)));
  }
};
