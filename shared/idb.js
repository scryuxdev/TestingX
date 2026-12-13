/* RBLX Detective OSINT - shared/idb.js
   v1.6: capa de almacenamiento en IndexedDB para el tracking masivo
   (arquitectura Zero-RAM):
   - IndexedDB vive en DISCO dentro del navegador: guardar miles de eventos
     (entradas/salidas de juegos, cambios de juego, badges, presencia) no
     mantiene nada cargado en RAM entre sondeos. El Service Worker lee,
     escribe y SUELTA la referencia (nada queda en variables globales).
   - Solo se usa para eventos de tracking; la config y los grafos siguen en
     chrome.storage.local porque son pequenos y necesitan onChanged.
   - Si indexedDB no esta disponible (entorno de prueba, SW extraño), el
     modulo degrada a un buffer en memoria con la MISMA API: nunca lanza.
   API:
     IDB.addEvent(userId, type, data)   -> escribe y libera
     IDB.events(userId, limit)          -> eventos de un usuario (desc)
     IDB.count(userId)                  -> total de eventos del usuario
     IDB.prune(beforeTs)                -> borra eventos mas viejos que ts
     IDB.clearUser(userId)              -> borra todo el historial del usuario
     IDB.available()                    -> 'idb' | 'mem' */

const IDB = (function () {
  const NAME = RDO.IDB_NAME;
  const VERSION = RDO.IDB_VERSION;
  const STORE = RDO.IDB_STORE;

  let _dbPromise = null;   // Promise<db|null>, se resuelve UNA vez
  let _mem = [];           // fallback en memoria (id autoincremental)
  let _memSeq = 1;

  function available() {
    try { return typeof self.indexedDB !== 'undefined' && self.indexedDB !== null ? 'idb' : 'mem'; }
    catch (e) { return 'mem'; }
  }

  function open() {
    if (_dbPromise) return _dbPromise;
    _dbPromise = new Promise(resolve => {
      try {
        if (available() !== 'idb') return resolve(null);
        const req = self.indexedDB.open(NAME, VERSION);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORE)) {
            const st = db.createObjectStore(STORE, { keyPath: 'id', autoIncrement: true });
            st.createIndex('userId', 'userId', { unique: false });
            st.createIndex('ts', 'ts', { unique: false });
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
        req.onblocked = () => resolve(null);
      } catch (e) {
        resolve(null);
      }
    });
    return _dbPromise;
  }

  /* Escribe un evento y libera: {userId, ts, type, data} */
  async function addEvent(userId, type, data = {}) {
    const rec = {
      userId: Number(userId),
      ts: Date.now(),
      type: String(type || 'event'),
      data: data || {}
    };
    const db = await open();
    if (!db) {                       // fallback memoria (solo pruebas)
      rec.id = _memSeq++;
      _mem.push(rec);
      if (_mem.length > 5000) _mem = _mem.slice(-5000);
      return rec.id;
    }
    return new Promise(resolve => {
      try {
        const tx = db.transaction(STORE, 'readwrite');
        const req = tx.objectStore(STORE).add(rec);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch (e) { resolve(null); }
    });
  }

  /* Eventos de un usuario, mas recientes primero. Lee del disco y suelta. */
  async function events(userId, limit = 200) {
    const id = Number(userId);
    const db = await open();
    if (!db) return _mem.filter(e => e.userId === id).sort((a, b) => b.ts - a.ts).slice(0, limit);
    return new Promise(resolve => {
      const out = [];
      try {
        const tx = db.transaction(STORE, 'readonly');
        const idx = tx.objectStore(STORE).index('userId');
        const cur = idx.openCursor(IDBKeyRange.only(id), 'prev');
        cur.onsuccess = () => {
          const c = cur.result;
          if (!c || out.length >= limit) return resolve(out);
          out.push(c.value);
          c.continue();
        };
        cur.onerror = () => resolve(out);
      } catch (e) { resolve(out); }
    });
  }

  async function count(userId) {
    const list = await events(userId, 100000);
    return list.length;
  }

  /* Poda: borra eventos con ts anterior a beforeTs. La llama la alarma
     de mantenimiento (cada 12 h) junto con la poda del historial 45d. */
  async function prune(beforeTs) {
    const db = await open();
    if (!db) {
      const before = _mem.length;
      _mem = _mem.filter(e => e.ts >= beforeTs);
      return before - _mem.length;
    }
    return new Promise(resolve => {
      let deleted = 0;
      try {
        const tx = db.transaction(STORE, 'readwrite');
        const idx = tx.objectStore(STORE).index('ts');
        const cur = idx.openCursor(IDBKeyRange.upperBound(beforeTs - 1));
        cur.onsuccess = () => {
          const c = cur.result;
          if (!c) return;
          c.delete();
          deleted++;
          c.continue();
        };
        tx.oncomplete = () => resolve(deleted);
        tx.onerror = () => resolve(deleted);
      } catch (e) { resolve(deleted); }
    });
  }

  /* Borra TODO el historial de eventos de un usuario (al dejar de trackear). */
  async function clearUser(userId) {
    const id = Number(userId);
    const db = await open();
    if (!db) { _mem = _mem.filter(e => e.userId !== id); return true; }
    return new Promise(resolve => {
      try {
        const tx = db.transaction(STORE, 'readwrite');
        const idx = tx.objectStore(STORE).index('userId');
        const cur = idx.openCursor(IDBKeyRange.only(id));
        cur.onsuccess = () => {
          const c = cur.result;
          if (!c) return;
          c.delete();
          c.continue();
        };
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
      } catch (e) { resolve(false); }
    });
  }

  return { addEvent, events, count, prune, clearUser, available };
})();
