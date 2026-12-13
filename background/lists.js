/* RBLX Detective OSINT - background/lists.js
   Direccion 3 del proyecto: listas remotas versionadas + listas locales propias.
   Formato esperado del JSON remoto (por ejemplo en GitHub):
   {
     "version": "2026.12.13-r1",
     "updatedAt": "2026-12-13T03:00:00Z",
     "flaggedGroups": [1234567, 7654321],
     "flaggedOwners": [111, 222]
   }
   Las listas locales permiten que cada equipo marque sin depender de la global. */

const Lists = {
  async cfg() {
    const c = await Store.getOne(KEYS.CFG, DEFAULT_CFG);
    return Object.assign({}, DEFAULT_CFG, c || {});
  },

  validate(json) {
    if (!json || typeof json !== 'object' || Array.isArray(json)) {
      return { ok: false, error: 'JSON invalido: se esperaba un objeto' };
    }
    const g = Array.isArray(json.flaggedGroups) ? json.flaggedGroups : [];
    const o = Array.isArray(json.flaggedOwners) ? json.flaggedOwners : [];
    if (!json.flaggedGroups && !json.flaggedOwners) {
      return { ok: false, error: 'Faltan flaggedGroups y flaggedOwners' };
    }
    return {
      ok: true,
      data: {
        version: String(json.version || 'sin-version'),
        updatedAt: String(json.updatedAt || ''),
        flaggedGroups: g.map(Number).filter(Number.isFinite),
        flaggedOwners: o.map(Number).filter(Number.isFinite),
        meta: (json.meta && typeof json.meta === 'object') ? json.meta : {}
      }
    };
  },

  async refresh(force = false) {
    const cfg = await this.cfg();
    if (!cfg.remoteListUrl) return { ok: false, reason: 'Sin URL remota configurada (popup > Listas)' };

    if (!force) {
      const cur = await Store.getOne(KEYS.REMOTE_LIST, null);
      if (cur && cur.fetchedAt && Date.now() - cur.fetchedAt < RDO.CACHE_TTL_MS.game) {
        return { ok: true, cached: true, version: cur.data.version };
      }
    }

    try {
      const res = await Queue.enqueue('raw.githubusercontent.com', () =>
        fetch(cfg.remoteListUrl, { credentials: 'omit' })
      );
      if (!res.ok) return { ok: false, reason: 'HTTP ' + res.status };
      const text = await res.text();
      const v = this.validate(JSON.parse(text));
      if (!v.ok) return { ok: false, reason: v.error };

      const rec = { data: v.data, fetchedAt: Date.now() };
      await Store.set({ [KEYS.REMOTE_LIST]: rec });
      return { ok: true, version: v.data.version, updatedAt: v.data.updatedAt };
    } catch (e) {
      return { ok: false, reason: String((e && e.message) || e) };
    }
  },

  async status() {
    const remote = await Store.getOne(KEYS.REMOTE_LIST, null);
    const local = await this.local();
    const cfg = await this.cfg();
    return {
      url: cfg.remoteListUrl || '',
      remote: remote ? {
        version: remote.data.version,
        updatedAt: remote.data.updatedAt,
        fetchedAt: remote.fetchedAt,
        flaggedGroups: remote.data.flaggedGroups.length,
        flaggedOwners: remote.data.flaggedOwners.length
      } : null,
      local: {
        flaggedGroups: local.flaggedGroups.length,
        flaggedOwners: local.flaggedOwners.length
      }
    };
  },

  async local() {
    return await Store.getOne(KEYS.LOCAL_LIST, { flaggedGroups: [], flaggedOwners: [] });
  },

  async setLocal(list) {
    const v = this.validate(list);
    if (!v.ok) throw new Error(v.error);
    await Store.set({ [KEYS.LOCAL_LIST]: v.data });
    return v.data;
  },

  async isGroupFlagged(groupId) {
    const id = Number(groupId);
    if (!id) return { flag: false };
    const remote = await Store.getOne(KEYS.REMOTE_LIST, null);
    const local = await this.local();
    if (remote && remote.data.flaggedGroups.includes(id)) {
      return { flag: true, source: 'remota', version: remote.data.version };
    }
    if (local.flaggedGroups.map(Number).includes(id)) return { flag: true, source: 'local' };
    return { flag: false };
  },

  async isOwnerFlagged(ownerId) {
    const id = Number(ownerId);
    if (!id) return { flag: false };
    const remote = await Store.getOne(KEYS.REMOTE_LIST, null);
    const local = await this.local();
    if (remote && remote.data.flaggedOwners.includes(id)) {
      return { flag: true, source: 'remota', version: remote.data.version };
    }
    if (local.flaggedOwners.map(Number).includes(id)) return { flag: true, source: 'local' };
    return { flag: false };
  },

  /* ============ v1.4: cruce MASIVO con rust-core (WASM) ============
     Lee las listas UNA vez y cruza el lote completo de ids del objetivo
     contra todas las listas marcadas en un solo paso (Bridge.crossIds,
     dos arrays ordenados). Mucho mas rapido que isGroupFlagged por id:
     menos lecturas de storage y el computo corre en el modulo nativo. */

  /* ids del objetivo -> { hitIds, remoteHitIds, localHitIds, version, engine }
     para flaggedGroups: cruce masivo en rust-core + origen de cada flag. */
  async crossFlaggedGroups(groupIds) {
    const remote = await Store.getOne(KEYS.REMOTE_LIST, null);
    const local = await this.local();
    const rem = (remote && remote.data.flaggedGroups) || [];
    const loc = (local && local.flaggedGroups) || [];
    const hits = Bridge.crossIds(groupIds, [].concat(rem, loc));
    return {
      hitIds: new Set(hits),
      remoteHitIds: new Set(Bridge.crossIds(groupIds, rem)),
      localHitIds: new Set(Bridge.crossIds(groupIds, loc)),
      version: remote ? remote.data.version : null,
      engine: Bridge.lastUsed().rust
    };
  },

  /* ids del objetivo -> { hitIds, remoteHitIds, localHitIds, version, engine }
     para flaggedOwners. */
  async crossFlaggedOwners(ownerIds) {
    const remote = await Store.getOne(KEYS.REMOTE_LIST, null);
    const local = await this.local();
    const rem = (remote && remote.data.flaggedOwners) || [];
    const loc = (local && local.flaggedOwners) || [];
    const hits = Bridge.crossIds(ownerIds, [].concat(rem, loc));
    return {
      hitIds: new Set(hits),
      remoteHitIds: new Set(Bridge.crossIds(ownerIds, rem)),
      localHitIds: new Set(Bridge.crossIds(ownerIds, loc)),
      version: remote ? remote.data.version : null,
      engine: Bridge.lastUsed().rust
    };
  }
};
