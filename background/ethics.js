/* RBLX Detective OSINT - background/ethics.js (v1.11, NUEVO)
   Capa de MINIMIZACION DE TERCEROS y rendicion de cuentas.

   Problema que resuelve: la lista completa de amigos de un objetivo
   incluye a personas inocentes (amigos, familiares, menores) que pueden
   estar siendo acosadas por el mismo agresor que se investiga. Exponer
   esa lista entera -o peor, exportarla a un archivo- convierte una
   herramienta de investigacion en una de doble uso.

   Decision de diseno (acordada con el autor de la extension):
   1. DEFAULT: la extension solo muestra los amigos del objetivo que YA
      estan en el expediente local del investigador (cadena de alts,
      tracking, watchlist, notas del caso, encuentros en servidor). El
      cruce responde "que casos mios conectan con este objetivo" sin
      revelar extranos.
   2. REVELACION: ver la lista completa es un acto EXCEPCIONAL:
      consentimiento explicito y fresco (expira), justificacion escrita
      por el investigador, tope duro de personas y registro de auditoria.
   3. EXPORTACION: la lista completa JAMAS sale en archivos (grafo,
      dossier, snapshot). Solo el cruce y la cadena de alts.
   4. LISTA NEGRA: los endpoints capturados que exponen datos de
      autodefensa o vida privada (bloqueos reciprocos, chats) estan
      prohibidos a nivel de cliente de red: Ethics.guard() rechaza la
      URL antes del fetch, incluso si una version futura lo intenta.
   5. PIVOTEO: maximo 1 hop de amigos. Prohibido amigos-de-amigos. */

const Ethics = {

  /* ---------- Lista negra de endpoints (dura, a nivel de red) ---------- */
  guard(url) {
    const s = String(url || '');
    for (const bad of REJECTED_ENDPOINTS) {
      if (s.indexOf(bad) !== -1) {
        throw new Error('Endpoint prohibido por la politica de uso (' + bad +
          '): ' + (REJECTED_REASON[bad] || 'riesgo de doble uso') + '.');
      }
    }
    return true;
  },

  /* ---------- Expediente local: personas YA conocidas ----------
     Devuelve Map<userId, Set<rol>> con TODO lo que el investigador ya
     registro por su cuenta. Nada de esto se descarga de Roblox: es el
     trabajo local acumulado (alts, tracking, watchlist, notas). */
  async knownIndex() {
    const idx = new Map();
    const add = (id, role) => {
      const k = Number(id);
      if (!Number.isFinite(k) || k <= 0) return;
      if (!idx.has(k)) idx.set(k, new Set());
      idx.get(k).add(role);
    };
    try {
      const g = await Alts.load();
      for (const id of Object.keys((g && g.nodes) || {})) add(id, 'alt');
    } catch (e) { /* grafo no disponible */ }
    try {
      const t = await Track.list();
      for (const id of Object.keys(t || {})) add(id, 'tracked');
    } catch (e) { /* tracking no disponible */ }
    try {
      const w = await Watch.list();
      for (const id of (w || [])) add(id, 'watched');
    } catch (e) { /* watchlist no disponible */ }
    try {
      const n = (await Store.getOne(KEYS.NOTES, {})) || {};
      for (const id of Object.keys(n)) if (n[id]) add(id, 'noted');
    } catch (e) { /* notas no disponibles */ }
    return idx;
  },

  /* Encuentros YA registrados del objetivo (co-presencia observada por el
     propio investigador al escanear servidores o sondear presencia). Esas
     personas son parte del caso: entran al cruce con su rol. */
  async encounterIdsFor(userId) {
    try {
      const enc = (await Store.getOne(KEYS.ENCOUNTERS(Number(userId)), [])) || [];
      const map = new Map();
      for (const e of enc) {
        const k = Number(e.other);
        if (Number.isFinite(k) && k > 0) {
          if (!map.has(k)) map.set(k, new Set());
          map.get(k).add('encounter');
        }
      }
      return map;
    } catch (e) { return new Map(); }
  },

  /* ---------- Auditoria local (rendicion de cuentas) ----------
     Cada accion delicada (revelar lista, conceder/revocar consentimiento)
     queda registrada en el propio disco del investigador, con timestamp y
     la justificacion que el escribio. El registro es local: no sale del
     equipo, pero hace la conducta auditable por el equipo de moderacion. */
  async audit(action, subject, detail) {
    const list = (await Store.getOne(KEYS.AUDIT, [])) || [];
    list.push(Object.assign(
      { ts: Date.now(), action, subject: subject == null ? null : Number(subject) },
      detail || {}
    ));
    while (list.length > RDO.AUDIT_MAX) list.shift();
    await Store.set({ [KEYS.AUDIT]: list });
    return list.length;
  },

  async auditLog(limit) {
    const l = (await Store.getOne(KEYS.AUDIT, [])) || [];
    const n = Math.max(1, Math.min(100, Number(limit) || 20));
    return l.slice(-n);
  },

  /* ---------- Consentimiento explcito y con caducidad ----------
     El consentimiento no es un ajuste permanente: EXPIRA a los
     CONSENT_TTL_MS (15 min). Revelar la lista de amigos de un objetivo
     debe ser una decision consciente tomada CADA VEZ, no un interruptor
     olvidado en ON. */
  async consentState() {
    return (await Store.getOne(KEYS.CONSENT, {})) || {};
  },

  async grant(kind, reason) {
    if (kind !== CONSENT_KINDS.FRIENDS_FULL) {
      throw new Error('Tipo de consentimiento desconocido: ' + kind);
    }
    const c = await this.consentState();
    c[kind] = { grantedAt: Date.now(), reason: String(reason || '').slice(0, 300) };
    await Store.set({ [KEYS.CONSENT]: c });
    await this.audit('consent_grant', null, { kind, reason: c[kind].reason });
    return c[kind];
  },

  async revoke(kind) {
    const c = await this.consentState();
    delete c[kind];
    await Store.set({ [KEYS.CONSENT]: c });
    await this.audit('consent_revoke', null, { kind });
    return { ok: true };
  },

  /* Devuelve la entrada vigente o null si no hay consentimiento fresco. */
  async consentValid(kind) {
    const c = await this.consentState();
    const e = c[kind];
    return (e && (Date.now() - e.grantedAt) < RDO.CONSENT_TTL_MS) ? e : null;
  }
};
