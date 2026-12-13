/* RBLX Detective OSINT - background/history.js
   Direccion 2 del proyecto: reconstruccion de actividad de 45 dias + co-presencia.
   - Historial por usuario: [{placeId, name, universeId, first, last, count, sources[]}]
   - Si la presencia dice "Hidden" y ya hay registro previo, el nombre resuelto
     sigue disponible (por eso guardamos el nombre al primer avistamiento).
   - Encuentros: pares de cuentas coincidentes en un mismo juego/ventana. */

const History = {
  async raw(userId) {
    return await Store.getOne(KEYS.HISTORY(userId), []);
  },

  /* Registra un avistamiento y fusiona por placeId (45 dias, tope duro). */
  async record(userId, placeId, info = {}) {
    if (!userId || !placeId) return null;
    const now = Date.now();
    return Store.update(KEYS.HISTORY(userId), list => {
      list = Array.isArray(list) ? list : [];
      let e = list.find(x => Number(x.placeId) === Number(placeId));
      if (!e) {
        e = {
          placeId: Number(placeId),
          name: info.name || null,
          universeId: info.universeId || null,
          first: info.ts || now,
          last: info.ts || now,
          count: 0,
          sources: []
        };
        list.push(e);
      }
      e.last = info.ts || now;
      e.count += 1;
      if (info.universeId && !e.universeId) e.universeId = info.universeId;
      if (info.name && !e.name) e.name = info.name; // conserva el nombre resuelto
      const src = info.source || 'Desconocida';
      if (!e.sources.includes(src)) e.sources.push(src);

      list = list.filter(x => x.last >= now - RDO.HISTORY_TTL_MS); // poda 45d
      list.sort((a, b) => b.last - a.last);
      return list.slice(0, RDO.MAX_HISTORY_ENTRIES);
    }, []);
  },

  /* Historial de 45 dias con nombres resueltos donde falten. */
  async get45(userId, { limit = RDO.MAX_HISTORY_ENTRIES } = {}) {
    const now = Date.now();
    let list = (await this.raw(userId)).filter(e => e.last >= now - RDO.HISTORY_TTL_MS);
    list.sort((a, b) => b.last - a.last);
    list = list.slice(0, limit);

    const missing = list.filter(e => !e.name).slice(0, 40).map(e => e.placeId);
    const names = await this.resolvePlaceNames(missing);
    return list.map(e => Object.assign({}, e, { name: e.name || names[e.placeId] || null }));
  },

  /* Resuelve nombres de lugares con la API publica de juegos (cacheada). */
  async resolvePlaceNames(placeIds) {
    const out = {};
    const uniq = [...new Set(placeIds.map(Number))].filter(Boolean);
    for (const ids of chunk(uniq, 20)) {
      const key = 'games_' + ids.join(',');
      let data = await Cache.get(key);
      if (!data) {
        try {
          data = await RDOAPI.fetchJSON('https://games.roblox.com/v1/games?placeIds=' + ids.join(','));
          await Cache.set(key, data, RDO.CACHE_TTL_MS.game);
        } catch (e) { data = {}; }
      }
      for (const g of (data.data || [])) out[g.rootPlaceId || g.placeId] = g.name;
    }
    return out;
  },

  /* ===== v1.4: agregacion EN LOTE del historial 45d (rust-core WASM) =====
     Devuelve { unique, sightings, top, byDay }: resumen del lote completo
     calculado en un solo paso nativo (Bridge.histAggregate). */
  async aggregate45(userId) {
    const now = Date.now();
    const list = (await this.raw(userId)).filter(e => e.last >= now - RDO.HISTORY_TTL_MS);
    const recs = list.map(e => ({
      placeId: Number(e.placeId),
      day: Math.floor((now - Number(e.last)) / 86400000)
    }));
    const agg = Bridge.histAggregate(recs);
    const names = await this.resolvePlaceNames(agg.slice(0, 20).map(a => a.placeId));
    const byGame = agg
      .map(a => Object.assign({}, a, { name: names[a.placeId] || ('place ' + a.placeId) }))
      .sort((x, y) => y.count - x.count);
    return {
      unique: agg.length,
      sightings: list.reduce((s, e) => s + (Number(e.count) || 1), 0),
      top: byGame[0] ? { name: byGame[0].name, count: byGame[0].count } : null,
      byGame: byGame.slice(0, 10),
      engine: Bridge.lastUsed().rust
    };
  },

  async encounters(userId) {
    return await Store.getOne(KEYS.ENCOUNTERS(userId), []);
  },

  /* Registro de encuentros: a coincidio con b en un servidor (ambos lados). */
  async recordEncounter(aId, bId, placeId, ts = Date.now()) {
    aId = Number(aId); bId = Number(bId);
    if (!aId || !bId || aId === bId) return;
    for (const pair of [[aId, bId], [bId, aId]]) {
      const [self, other] = pair;
      await Store.update(KEYS.ENCOUNTERS(self), list => {
        list = Array.isArray(list) ? list : [];
        const hit = list.find(x => Number(x.other) === other && Number(x.placeId) === Number(placeId));
        if (hit) {
          hit.ts = ts;
          hit.count = (hit.count || 1) + 1;
        } else {
          list.push({ other, placeId: Number(placeId), ts, count: 1 });
        }
        list.sort((x, y) => y.ts - x.ts);
        return list.slice(0, RDO.MAX_ENCOUNTERS);
      }, []);
    }
  },

  /* Sondeo de presencia (POST /v1/presence/users, requiere sesion + CSRF).
     Cada cuenta InGame genera un avistamiento fuente "Presencia".
     userPresenceType: 0 offline, 1 web, 2 in-game, 3 studio, 4 invisible.
     v1.15: NUNCA lanza (el fallo ya no tira pollAll ni el boton "sondear"):
     - Si el sondeo oficial funciona, las cuentas NO en juego (offline/web/
       studio) reciben un cross-check con get-profiles (userPresenceType):
       si el lote dice EN JUEGO, se guarda xc {type,ts} en el snapshot ->
       presenceState lo trata como evidencia de ESTADO OCULTO (privacidad),
       el caso exacto del bug historico de "jugando con privacidad activa".
       Economico: las cuentas ya confirmadas en juego NO se cruzan (no
       duplica llamadas en el sondeo normal de la alarma rdo_presence).
     - Si presence.roblox.com falla (401/403/red), el MISMO lote de perfiles
       sirve de fallback: devuelve el TIPO sin ubicacion (src:'profiles'),
       que presenceState pinta como no confirmado. No hay avistamiento ni
       co-presencia desde el fallback (no trae placeId). */
  async pollPresence(userIds) {
    const ids = [...new Set((userIds || []).map(Number).filter(n => Number.isFinite(n) && n > 0))];
    const out = {};
    if (!ids.length) return {};
    const now = Date.now();
    let res = null;
    try {
      res = await RDOAPI.postJSON('https://presence.roblox.com/v1/presence/users', { userIds: ids });
    } catch (e) {
      res = null;   // sin sesion/sin red: intenta el fallback abajo
    }
    if (res && Array.isArray(res.userPresences)) {
      const crossCandidates = [];
      for (const p of res.userPresences) {
        out[p.userId] = {
          type: p.userPresenceType,
          placeId: p.placeId || null,
          universeId: p.universeId || null,
          gameId: p.gameId || null,
          lastLocation: p.lastLocation || null,
          ts: now
        };
        if (p.userPresenceType === 2 && p.placeId) {
          await this.record(p.userId, p.placeId, {
            name: p.lastLocation || null,
            universeId: p.universeId || null,
            source: 'Presencia',
            ts: now
          });
        } else {
          crossCandidates.push(Number(p.userId));   // offline/web/studio
        }
      }
      /* v1.15: cross-check SOLO de los no-en-juego (1 POST por sondeo
         como maximo, y solo si hay candidatos). */
      if (crossCandidates.length) {
        const xc = await RDOAPI.getPresenceViaProfiles(crossCandidates).catch(() => null);
        if (xc) {
          for (const id of crossCandidates) {
            const hit = xc[id];
            if (hit && hit.type === 2) out[id].xc = { type: 2, ts: now };
          }
        }
      }
      return out;
    }
    /* Fallback v1.15: get-profiles con userPresenceType (solo TIPO). */
    const xc = await RDOAPI.getPresenceViaProfiles(ids).catch(() => null);
    if (xc && Object.keys(xc).length) {
      for (const [id, p] of Object.entries(xc)) {
        if (p && p.type != null) {
          out[Number(id)] = {
            type: p.type,
            placeId: null,
            universeId: null,
            gameId: null,
            lastLocation: null,
            ts: p.ts || now,
            src: 'profiles'   // presenceState: nunca cuenta como confirmado
          };
        }
      }
    }
    return out;
  },

  /* Poda global de historiales mayores a 45 dias. */
  async pruneAll() {
    const all = await new Promise(res => chrome.storage.local.get(null, d => res(d || {})));
    const now = Date.now();
    const patch = {};
    for (const [k, v] of Object.entries(all)) {
      if (!k.startsWith('rdo_hist_') || !Array.isArray(v)) continue;
      const kept = v.filter(e => e.last >= now - RDO.HISTORY_TTL_MS);
      if (kept.length !== v.length) patch[k] = kept;
    }
    if (Object.keys(patch).length) await Store.set(patch);
    return Object.keys(patch).length;
  }
};
