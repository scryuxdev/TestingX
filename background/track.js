/* RBLX Detective OSINT - background/track.js
   v1.6: Tracking persistente con AUTO-GUARDADO delta (Zero-RAM).

   - Track.add/remove: lista de cuentas trackeadas por el moderador SIN
     expiracion (a diferencia de la watchlist de 24 h). Mientras una cuenta
     este trackeada, cada sondeo de presencia compara el estado anterior con
     el nuevo y SOLO escribe un evento en IndexedDB cuando algo CAMBIO
     (delta-save): seen, join, leave, game-change, presence.
     Si sigue en el mismo juego (o sigue offline) no se escribe nada:
     ~95% menos escrituras en disco.

   - Track.rebuildTimeline: reconstruye el historico JUEGOS de una cuenta
     aunque este inactiva, via badges publicos (awardedDate + universe del
     badge): cada vez que un jugador juega algo nuevo suele ganar un badge,
     asi que la linea de tiempo se arma hacia atras aunque lleve meses
     desconectado. Los eventos badge se guardan sin duplicados.

   - Track.timeline: lee los eventos de IndexedDB (nada queda en RAM entre
     llamadas; el SW lee, responde y suelta).

   - Track.prune: borra eventos con mas de 45 dias (misma politica que el
     historial). La llama la alarma de mantenimiento. */

const Track = {
  /* ---------- lista de trackeados (chrome.storage.local, registro pequeno) ---------- */

  async list() {
    return (await Store.getOne(KEYS.TRACKED, {})) || {};
  },

  async add(userId) {
    userId = Number(userId);
    await Store.update(KEYS.TRACKED, map => {
      map = map || {};
      map[String(userId)] = map[String(userId)] || Date.now();
      return map;
    }, {});
    /* Sondeo inmediato para tener el primer estado (y primer evento) ya */
    try { await History.pollPresence([userId]); } catch (e) { /* sin sesion */ }
    return { tracked: true, userId };
  },

  async remove(userId, { clearEvents = true } = {}) {
    userId = Number(userId);
    await Store.update(KEYS.TRACKED, map => {
      map = map || {};
      delete map[String(userId)];
      return map;
    }, {});
    if (clearEvents) await IDB.clearUser(userId);
    return { tracked: false, userId };
  },

  /* ---------- delta-save: solo escribe cuando el estado cambia ---------- */

  async pollDelta(prev, next) {
    if (!next || !Object.keys(next).length) return 0;
    const cfg = (await Store.getOne(KEYS.CFG, DEFAULT_CFG)) || {};
    if (cfg.trackAutoSave === false) return 0; // el moderador puede apagarlo

    let written = 0;
    for (const [idStr, cur] of Object.entries(next)) {
      const id = Number(idStr);
      const was = prev && prev[idStr] ? prev[idStr] : null;

      let event = null;
      if (!was) {
        /* Primer estado conocido del usuario trackeado */
        event = { type: 'seen', data: {
          presence: cur.type,
          placeId: cur.placeId || null,
          lastLocation: cur.lastLocation || null
        } };
      } else if (was.type === 2 && cur.type !== 2) {
        event = { type: 'leave', data: { placeId: was.placeId || null } };
      } else if (cur.type === 2 && was.type !== 2) {
        event = { type: 'join', data: {
          placeId: cur.placeId || null,
          lastLocation: cur.lastLocation || null
        } };
      } else if (cur.type === 2 && was.type === 2 && Number(cur.placeId) !== Number(was.placeId)) {
        event = { type: 'game-change', data: { from: was.placeId || null, to: cur.placeId || null } };
      } else if (was.type !== cur.type) {
        event = { type: 'presence', data: { from: was.type, to: cur.type } };
      }
      /* Si nada cambio (mismo juego / mismo estado) NO se escribe nada */

      if (event) {
        await IDB.addEvent(id, event.type, event.data);
        written++;
      }
    }
    return written;
  },

  /* ---------- linea de tiempo historica via badges (independe de presencia) ---------- */

  async rebuildTimeline(userId) {
    userId = Number(userId);
    const badges = await RDOAPI.getBadges(userId, { timeoutMs: RDO.FETCH_TIMEOUT_MS }).catch(() => []);
    if (!badges.length) return { ok: true, added: 0, total: 0, reason: 'sin_badges' };

    /* badgeIds -> universeId (a que juego pertenece cada badge) */
    const meta = await this._badgeMetaByBadge(badges.map(b => b.id));

    /* Nombres de universos (cacheados) */
    const universeIds = [...new Set(Object.values(meta))];
    const uniNames = await this._universeNames(universeIds);

    /* Evitar duplicados: badgeIds ya guardados en IndexedDB */
    const existing = new Set(
      (await IDB.events(userId, 2000))
        .filter(e => e.type === 'badge' && e.data && e.data.badgeId)
        .map(e => Number(e.data.badgeId))
    );

    let added = 0;
    for (const b of badges) {
      const badgeId = Number(b.id);
      if (existing.has(badgeId)) continue;
      const awardedMs = b.awardedAt ? Date.parse(b.awardedAt) : null;
      await IDB.addEvent(userId, 'badge', {
        badgeId,
        badgeName: b.name || null,
        universeId: meta[badgeId] || null,
        universeName: meta[badgeId] ? (uniNames[meta[badgeId]] || null) : null,
        awardedAt: Number.isFinite(awardedMs) ? awardedMs : null
      });
      added++;
    }
    const total = await IDB.count(userId);
    return { ok: true, added, total, badges: badges.length };
  },

  async _badgeMetaByBadge(badgeIds) {
    const out = {};
    for (const batch of chunk(badgeIds, 50)) {
      const key = 'badgemeta_' + batch.join(',');
      let data = await Cache.get(key);
      if (!data) {
        try {
          data = await RDOAPI.fetchJSON('https://badges.roblox.com/v1/badges?badgeIds=' + batch.join(','));
          await Cache.set(key, data, RDO.CACHE_TTL_MS.badgeMeta);
        } catch (e) { data = {}; }
      }
      for (const b of (data.data || [])) {
        if (b && b.awarder && b.awarder.id) out[Number(b.id)] = Number(b.awarder.id);
      }
    }
    return out;
  },

  async _universeNames(universeIds) {
    const out = {};
    for (const batch of chunk([...new Set(universeIds.map(Number))], 50)) {
      const key = 'universe_' + batch.join(',');
      let data = await Cache.get(key);
      if (!data) {
        try {
          data = await RDOAPI.fetchJSON('https://games.roblox.com/v1/universes?universeIds=' + batch.join(','));
          await Cache.set(key, data, RDO.CACHE_TTL_MS.universe);
        } catch (e) { data = {}; }
      }
      for (const u of (data.data || [])) out[Number(u.id)] = u.name || null;
    }
    return out;
  },

  /* ---------- lectura de la linea de tiempo (IDs: lee y suelta) ---------- */

  async timeline(userId, limit = 150) {
    const list = await IDB.events(userId, Math.max(1, Math.min(500, Number(limit) || 150)));
    /* Ordena por momento relevante: badges por fecha de otorgamiento, el
       resto por ts de escritura. */
    return list
      .map(e => Object.assign({}, e, {
        when: (e.type === 'badge' && e.data && e.data.awardedAt) ? e.data.awardedAt : e.ts
      }))
      .sort((a, b) => b.when - a.when);
  },

  /* Poda de mantenimiento (45 dias), invocada por la alarma rdo_prune */
  async prune() {
    return IDB.prune(Date.now() - RDO.HISTORY_TTL_MS);
  }
};
