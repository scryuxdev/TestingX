/* RBLX Detective OSINT - background/engine.js
   Centro de datos (hub naranja de la arquitectura):
   - Cliente de API Roblox con sesion del navegador, CSRF y rate limit.
   - Vigia de presencia (watchlist) + sondeo periodico + deteccion de switches.
   - Agregador getPanelData: una sola llamada alimenta todo el panel.
   - Router de mensajes entre panel/popup y modulos. */

/* --- Modo de la extension (v1.2: optimizacion de memoria) ---
   Lee la clave top-level "extensionMode" de chrome.storage.local.
   En Modo Normal el engine NO ejecuta consultas OSINT: presencia, alts,
   Bloxlink, medallas ni scans. Solo se activan al pasar a "osint". */
async function getMode() {
  const v = await Store.getOne(RDO.MODE_KEY, RDO.MODE.NORMAL);
  return v === RDO.MODE.OSINT ? RDO.MODE.OSINT : RDO.MODE.NORMAL;
}

/* Acciones que implican consultas pesadas de investigacion: bloqueadas
   en Modo Normal (el panel ni siquiera se muestra en ese modo). */
const OSINT_ACTIONS = new Set([
  'getPanelData', 'watch', 'presenceNow', 'presenceUser', 'resolveUsername', 'addAltEdge',
  'exportDossier', 'dossierText', 'scanPlace', 'pinBaseline',
  'recordSighting', 'pollNow',
  /* v1.7: pivoteo de alias sobre los indices locales (puede bajar el
     username-history publico de hasta 3 cuentas encontradas) */
  'pivotScan',
  /* v1.5: pestaña Discord (consultas OSINT; la config discordGet/SetCfg
     queda disponible tambien en Modo Normal, igual que las listas) */
  'discordLookup', 'discordLink', 'discordUnlink', 'discordConnections',
  'discordInvites', 'discordInviteAdd', 'discordInviteRemove',
  'discordReviews', 'discordSaveNote',
  /* v1.11: revelacion excepcional de la lista de amigos (consultas OSINT;
     ethicsAudit/ethicsConsent son lectura/escritura LOCAL y quedan
     disponibles en ambos modos) */
  'friendsReveal',
  /* v1.6: tracking persistente + DeepScan de alts (consultas OSINT;
     trackStatus es lectura local y queda disponible siempre) */
  'track', 'untrack', 'deepScan', 'trackTimeline', 'trackEvents',
  /* v1.9: grafo de relaciones exportable (amigos publicos + cadena local) */
  'exportGraph',
  /* v1.10: inventario bajo demanda (solo si el objetivo lo expone publico) */
  'inventoryScan',
  /* v1.14: gamepasses/coleccionables (van en getPanelData), chequeo manual
     de posesion de un item concreto y diagnostico de sesion del investigador */
  'itemCheck', 'sessionCheck',
  /* v1.15: intel de GRUPOS/universos bajo demanda (renames, juegos del
     grupo, favorites/media del universo, bundles del asset). Todo publico
     y sin datos de terceros. */
  'groupIntel', 'gameIntel', 'assetBundles',
  /* v1.16: card de medallas paginada (publica), revision solo-lectura de
     Discord y correccion del grafo (quitar arista / purgar debiles /
     descartar falso positivo del DeepScan). */
  'badgesLoad', 'discordReview', 'removeAltEdge', 'purgeWeakEdges',
  'deepDismiss', 'deepDismissed'
]);

/* --- Validacion de respuestas (adaptado de src/api/check.ts de
   nrmu9/ReBTRoblox): cada endpoint "parsea" lo que Roblox le manda y
   devuelve null ante cualquier forma inesperada, en vez de romper. --- */
const RBXCheck = {
  isRecord: v => !!v && typeof v === 'object' && !Array.isArray(v),
  isId: v => Number.isFinite(Number(v)) && Number(v) > 0,
  /* listOf(json, key, reader): lista filtrada, o null si json/key no encaja */
  listOf(json, key, reader) {
    if (!this.isRecord(json) || !Array.isArray(json[key])) return null;
    return json[key].map(reader).filter(x => x !== null);
  },
  /* protobuf timestamp {seconds: "..."} -> ms (puede venir como string) */
  protoTime(v) {
    const sec = this.isRecord(v) ? Number(v.seconds) : NaN;
    return Number.isFinite(sec) && sec > 0 ? sec * 1000 : null;
  }
};

/* --- Gestor de CSRF (necesario para POST de Roblox: presence, usernames) --- */
const CSRF = {
  token: null,
  exp: 0,
  async ensure() {
    if (this.token && Date.now() < this.exp) return this.token;
    try {
      const res = await fetch('https://presence.roblox.com/v1/presence/users', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userIds: [1] })
      });
      const t = res.headers.get('x-csrf-token');
      if (t) { this.token = t; this.exp = Date.now() + 4 * 3600 * 1000; }
    } catch (e) { /* sin sesion: se reintentara en la siguiente llamada */ }
    return this.token;
  }
};

/* --- Cliente de API --- */
const RDOAPI = {
  /* v1.11: LA POLITICA PRIMERO. Toda URL pasa por Ethics.guard(): los
     servicios prohibidos (bloqueos reciprocos, chats privados, replay)
     se rechazan ANTES del fetch, aunque un modulo nuevo los llame. */
  async fetchJSON(url, opts = {}) {
    Ethics.guard(url);
    const host = new URL(url).host;
    /* v1.13: timeout opcional (AbortController; AbortSignal.timeout exige
       Chrome 103+ y el manifest declara 102). Endpoints lentos conocidos
       (badges hasta 10 s) no bloquean el panel: a los FETCH_TIMEOUT_MS se
       aborta y el llamador reporta "sin respuesta", no "vacio". */
    let signal = opts.signal || null;
    let timer = null;
    if (opts.timeoutMs > 0 && !signal) {
      /* v1.13: degradacion segura — si AbortController no estuviera
         disponible (entorno raro), el request va SIN timeout en lugar de
         fallar: el timeout es una mejora, nunca un requisito. */
      try {
        const ac = new AbortController();
        timer = setTimeout(() => ac.abort(), Number(opts.timeoutMs));
        signal = ac.signal;
      } catch (e) {
        signal = null;
        timer = null;
      }
    }
    let res;
    try {
      res = await Queue.enqueue(host, () =>
        fetch(url, Object.assign({ credentials: 'include' },
          signal ? { signal } : {}, opts))
      );
    } finally {
      if (timer) clearTimeout(timer);  // respuesta llego: el abort ya no aplica
    }
    if (!res.ok) throw new Error('HTTP ' + res.status + ' en ' + url);
    return res.json();
  },

  /* POST con CSRF: al primer 403 Roblox devuelve el token y se reintenta. */
  async postJSON(url, body) {
    Ethics.guard(url);
    const host = new URL(url).host;
    const doIt = async () => {
      const token = await CSRF.ensure();
      return Queue.enqueue(host, () => fetch(url, {
        method: 'POST',
        credentials: 'include',
        headers: Object.assign(
          { 'Content-Type': 'application/json' },
          token ? { 'X-CSRF-TOKEN': token } : {}
        ),
        body: JSON.stringify(body)
      })).then(res => {
        if (res.status === 403) {
          const t = res.headers.get('x-csrf-token');
          if (t) { CSRF.token = t; CSRF.exp = Date.now() + 4 * 3600 * 1000; }
        }
        return res;
      });
    };
    let res = await doIt();
    if (res.status === 403) res = await doIt(); // el 403 inicial entrega el token
    if (!res.ok) throw new Error('HTTP ' + res.status + ' en ' + url);
    return res.json();
  },

  async usernameToId(username) {
    const key = 'uname_' + String(username).toLowerCase();
    const hit = await Cache.get(key);
    if (hit !== null && hit !== undefined) return hit;
    const res = await this.postJSON('https://users.roblox.com/v1/usernames/users', {
      usernames: [username],
      excludeBannedUsers: false
    });
    const u = res.data && res.data[0];
    if (!u) return null;
    await Cache.set(key, u.id, RDO.CACHE_TTL_MS.user);
    return u.id;
  },

  async getUser(userId) {
    const key = 'user_' + userId;
    const hit = await Cache.get(key);
    if (hit) return hit;
    const u = await this.fetchJSON('https://users.roblox.com/v1/users/' + userId);
    await Cache.set(key, u, RDO.CACHE_TTL_MS.user);
    return u;
  },

  async getUserThumb(userId) {
    const key = 'thumb_' + userId;
    const hit = await Cache.get(key);
    if (hit !== null && hit !== undefined) return hit;
    const res = await this.fetchJSON(
      'https://thumbnails.roblox.com/v1/users/avatar-headshot?userIds=' + userId +
      '&size=150x150&format=Png&isCircular=false&returnPolicy=PlaceHolder'
    );
    const t = res.data && res.data[0];
    /* v1.15 (returnPolicy=PlaceHolder, captura verificada): en estado
       bloqueado/oculto la API ahora devuelve una imagen PLACEHOLDER en vez
       de imageUrl:null. Se acepta cualquier imageUrl que venga: el
       placeholder evita el hueco roto en la ficha sin enganar (es la
       MISMA imagen que Roblox muestra al visitante anonimo). */
    const url = (t && t.imageUrl) ? t.imageUrl : null;
    await Cache.set(key, url, RDO.CACHE_TTL_MS.thumb);
    return url;
  },

  /* v1.3 (endpoints actuales verificados en nrmu9/ReBTRoblox
     src/api/endpoints/profiles.ts): insights del perfil.
     Devuelve fecha de CREACION de cuenta y el universo donde juegan juntos
     (senales OSINT nuevas). Null ante respuesta inesperada. */
  async getProfileInsights(userId) {
    const key = 'pinsights_' + userId;
    const hit = await Cache.get(key);
    if (hit !== null && hit !== undefined) return hit;
    const res = await this.postJSON(
      'https://apis.roblox.com/profile-insights-api/v1/multiProfileInsights',
      { userIds: [String(userId)], rankingStrategy: 'profile_info_boost' }
    );
    const users = RBXCheck.listOf(res, 'userInsights', x =>
      RBXCheck.isRecord(x) ? x : null);
    const me = (users || []).find(u => Number(u.targetUser) === Number(userId));
    const out = { accountCreatedMs: null, playedTogetherUniverseId: null };
    for (const ins of (me && me.profileInsights) || []) {
      if (!RBXCheck.isRecord(ins)) continue;
      const created = RBXCheck.isRecord(ins.accountCreationDateInsight)
        ? RBXCheck.protoTime(ins.accountCreationDateInsight.accountCreatedDateTime)
        : null;
      if (created && !out.accountCreatedMs) out.accountCreatedMs = created;
      const played = RBXCheck.isRecord(ins.playedTogetherInsight)
        ? ins.playedTogetherInsight.mostFrequentUniverseId
        : null;
      if (RBXCheck.isId(played)) out.playedTogetherUniverseId = Number(played);
    }
    await Cache.set(key, out, RDO.CACHE_TTL_MS.user);
    return out;
  },

  /* v1.3: componente About del perfil actual (profile-platform-api).
     Trae joinDateTime y nameHistory directamente de Roblox (con parse).
     v1.15: la captura del tester confirma MULTI-COMPONENTE en el mismo
     POST (About + SocialLinks + Communities + ...): se anade SocialLinks
     (enlaces sociales PUBLICOS publicados por el propio objetivo —
     materia prima del pivoteo tipo Maigret: Twitter/YouTube/Discord). Un
     solo POST extra-cero: mismo request, misma cache. Parse defensivo:
     si la clave interna cambia, socialLinks sale [] y nada se rompe. */
  async getProfileAbout(userId) {
    const key = 'pabout_' + userId;
    const hit = await Cache.get(key);
    if (hit !== null && hit !== undefined) return hit;
    let out = {
      joinDateTime: null,
      description: null,
      nameHistory: [],
      socialLinks: []
    };
    try {
      const res = await this.postJSON(
        'https://apis.roblox.com/profile-platform-api/v1/profiles/get',
        {
          profileId: String(userId),
          profileType: 'User',
          components: [{ component: 'About' }, { component: 'SocialLinks' }]
        }
      );
      const comps = RBXCheck.isRecord(res) && RBXCheck.isRecord(res.components)
        ? res.components : {};
      const about = RBXCheck.isRecord(comps.About) ? comps.About : {};
      out = {
        joinDateTime: typeof about.joinDateTime === 'string' ? about.joinDateTime : null,
        description: typeof about.description === 'string' ? about.description : null,
        nameHistory: Array.isArray(about.nameHistory)
          ? about.nameHistory.filter(n => typeof n === 'string')
          : [],
        socialLinks: []
      };
      const sl = RBXCheck.isRecord(comps.SocialLinks) ? comps.SocialLinks : null;
      if (sl) {
        const rows = Array.isArray(sl.links) ? sl.links
          : Array.isArray(sl.socialLinks) ? sl.socialLinks
          : (Array.isArray(sl) ? sl : []);
        out.socialLinks = rows.map(x => ({
          type: (x && typeof x.type === 'string') ? x.type : null,
          url: (x && typeof x.url === 'string') ? x.url
            : (x && typeof x.link === 'string') ? x.link
            : (x && typeof x.handle === 'string') ? x.handle : null
        }))
          /* v1.15: solo esquemas http/s — nunca esquemas ejecutables en la UI */
          .filter(x => x && x.url && /^https?:/i.test(x.url))
          .slice(0, 8);
      }
    } catch (e) {
      out = null;   // sin dato publico: las secciones se omiten
    }
    await Cache.set(key, out, RDO.CACHE_TTL_MS.user);
    return out;
  },

  async getGroups(userId) {
    const key = 'groups_' + userId;
    const hit = await Cache.get(key);
    if (hit) return hit;
    const res = await this.fetchJSON('https://groups.roblox.com/v2/users/' + userId + '/groups/roles');
    /* v1.13: el RANGO NUMERICO (role.rank 0-255) importa mas que el nombre:
      >= 200 (255 = owner) revela administracion/propiedad real de la
      comunidad; rango 1 en grupos masivos no aporta nada. */
    const groups = (res.data || []).map(x => ({
      id: x.group.id,
      name: x.group.name,
      memberCount: x.group.memberCount || null,
      role: (x.role && x.role.name) || null,
      rank: (x.role && Number.isFinite(Number(x.role.rank))) ? Number(x.role.rank) : null
    }));
    /* v1.14: variante v1 con includeLocked=true: membresias en grupos
       BLOQUEADOS/CERRADOS que la v2 puede no listar (huella de comunidad
       que se oculta). Fusion defensiva: solo se anaden los ids que NO
       salieron en la v2, marcados locked:true; ante error se queda la v2. */
    try {
      const lockedRes = await this.fetchJSON(
        RDO.GROUPS_LOCKED_API.replace('{userId}', String(userId)),
        { timeoutMs: RDO.FETCH_TIMEOUT_MS }
      );
      const known = new Set(groups.map(g => Number(g.id)));
      for (const x of (lockedRes.data || [])) {
        const gid = x.group && RBXCheck.isId(x.group.id) ? Number(x.group.id) : null;
        if (gid == null || known.has(gid)) continue;
        groups.push({
          id: gid,
          name: x.group.name || null,
          memberCount: x.group.memberCount || null,
          role: (x.role && x.role.name) || null,
          rank: (x.role && Number.isFinite(Number(x.role.rank))) ? Number(x.role.rank) : null,
          locked: true
        });
      }
    } catch (e) { /* la v1 locked no responde: la lista v2 sigue valida */ }
    await Cache.set(key, groups, RDO.CACHE_TTL_MS.groups);
    return groups;
  },

  async getGroupMeta(groupId) {
    const key = 'gmeta_' + groupId;
    const hit = await Cache.get(key);
    if (hit) return hit;
    const g = await this.fetchJSON('https://groups.roblox.com/v1/groups/' + groupId);
    const meta = {
      id: g.id,
      name: g.name,
      memberCount: g.memberCount,
      owner: g.owner ? { ownerId: g.owner.userId, ownerName: g.owner.username } : null
    };
    await Cache.set(key, meta, RDO.CACHE_TTL_MS.groupMeta);
    return meta;
  },

  async getNameHistory(userId) {
    const key = 'names_' + userId;
    const hit = await Cache.get(key);
    if (hit) return hit;
    const res = await this.fetchJSON(
      'https://users.roblox.com/v1/users/' + userId + '/username-history?limit=100&sortOrder=Desc'
    );
    const names = (res.data || []).map(x => ({ name: x.name, ts: new Date(x.created).getTime() }));
    await Cache.set(key, names, RDO.CACHE_TTL_MS.names);
    return names;
  },

  /* ===== v1.11: lista de amigos (uso INTERNO restringido) =====
     Antes (v1.9) existia getFriendsFull() que alimentaba el grafo
     exportable con la lista COMPLETA: eso ponia amigos inocentes en un
     archivo que circula fuera de la extension. Ahora la lista cruda es
     interna: SOLO la usan el cruce con el expediente (Friends.cross) y el
     DeepScan (interseccion entre DOS sujetos ya conocidos). El panel
     recibe el RESULTADO del cruce, nunca la lista; la revelacion completa
     pasa por Friends.reveal (consentimiento + justificacion + auditoria). */
  async getFriendsList(userId) {
    const key = 'friendslist_' + userId;
    const hit = await Cache.get(key);
    if (hit !== null && hit !== undefined) return hit;
    let out = null;
    try {
      /* userSort=StatusFrequents: el mismo orden que usa la pagina de
         perfil (captura verificada); primero los que interactuan. */
      const res = await this.fetchJSON(
        'https://friends.roblox.com/v1/users/' + userId + '/friends?userSort=StatusFrequents');
      out = (res.data || []).map(f => ({ id: f.id, name: f.name }));
    } catch (e) {
      out = null;  // 403 = lista privada (el count publico sigue en getSocialCounts)
    }
    await Cache.set(key, out, RDO.CACHE_TTL_MS.friends);
    return out;
  },

  /* v1.11: lote de perfiles (apis.roblox.com/user-profile-api, captura
     verificada). Resuelve N usuarios en UNA peticion para poner nombre a
     encuentros, cadena de alts y nodos del grafo: menos carga al rate
     limiter y menos huella de red. Parse defensivo: si la forma de la
     respuesta cambia, devuelve {} y los llamadores caen al users/v1 por
     id (fallback ya probado en toda la extension). */
  async getUsersBatch(userIds) {
    const ids = [...new Set((userIds || []).map(Number).filter(n => Number.isFinite(n) && n > 0))];
    const out = {};
    if (!ids.length) return out;
    const missing = [];
    for (const id of ids) {
      const hit = await Cache.get('user_' + id);
      if (hit) out[id] = hit; else missing.push(id);
    }
    if (!missing.length) return out;
    for (const part of chunk(missing, 50)) {
      try {
        const res = await this.fetchJSON(
          RDO.BATCH_PROFILES_API.replace('{ids}', part.join(',')));
        const rows = Array.isArray(res) ? res
          : (res && Array.isArray(res.profiles)) ? res.profiles
          : (res && Array.isArray(res.data)) ? res.data : [];
        for (const r of rows) {
          if (!RBXCheck.isRecord(r)) continue;
          const id = Number(r.id != null ? r.id : (r.userId != null ? r.userId : r.targetId));
          if (!RBXCheck.isId(id)) continue;
          const name = typeof r.name === 'string' ? r.name
            : (typeof r.username === 'string' ? r.username
            : (Array.isArray(r.usernames) && typeof r.usernames[0] === 'string'
              ? r.usernames[0] : null));
          if (!name) continue;
          const u = { id, name,
            displayName: typeof r.displayName === 'string' ? r.displayName : name };
          out[id] = u;
          await Cache.set('user_' + id, u, RDO.CACHE_TTL_MS.user);
        }
      } catch (e) { /* endpoint no disponible: fallback por id abajo */ }
    }
    return out;
  },

  /* v1.11: nombres de universos (games/v1, publico, en lote) para la
     actividad inferida por badges: el awarder.id del badge es el
     universeId del juego que lo otorgo, asi que "badge X hace 2h" pasa a
     decir TAMBIEN en que juego. Una peticion por lote de 50. */
  async getUniverseNames(universeIds) {
    const ids = [...new Set((universeIds || []).map(Number).filter(n => Number.isFinite(n) && n > 0))];
    const out = {};
    if (!ids.length) return out;
    for (const id of ids) {
      const hit = await Cache.get('uni_' + id);
      if (hit !== null && hit !== undefined) out[id] = hit;
    }
    const missing = ids.filter(id => out[id] === undefined);
    for (const part of chunk(missing, 50)) {
      try {
        const res = await this.fetchJSON(
          RDO.UNIVERSE_NAMES_API.replace('{ids}', part.join(',')));
        for (const g of (res.data || [])) {
          if (g && RBXCheck.isId(g.id)) {
            out[Number(g.id)] = typeof g.name === 'string' ? g.name : null;
            await Cache.set('uni_' + Number(g.id), out[Number(g.id)], RDO.CACHE_TTL_MS.universe);
          }
        }
      } catch (e) { /* degrada a "universo N" */ }
    }
    return out;
  },

  /* v1.13: conector de medallas publicas (primera pagina, 100).
     v1.11: cada badge trae awarder.id = universeId del juego que lo
     otorgo (el mismo dato que expone /v1/badges/{badgeId}, ya incluido
     gratis en la lista). Es el puente "badge -> juego" de la actividad
     inferida cuando la presencia esta oculta por privacidad.
     v1.13: acepta opts.timeoutMs para no bloquear el panel cuando el
     endpoint tarda (hasta 10 s segun medicion); el estado privado/slow
     lo calcula badgesState() arriba de esta capa.
     v1.16: badgesPage() — PAGINACION por cursor para la card de medallas
     del panel: tandas de BADGES_CARD_PAGE sin cargar la lista entera en
     RAM. Misma respuesta 403 que badgesState (cache de privacidad). */
  async badgesPage(userId, cursor) {
    userId = Number(userId);
    const privKey = 'badges_priv_' + userId;
    if ((await Cache.get(privKey)) === true) {
      return { ok: true, private: true, items: [], nextCursor: null };
    }
    let url = 'https://badges.roblox.com/v1/users/' + userId + '/badges?limit='
      + RDO.BADGES_CARD_PAGE + '&sortOrder=Desc';
    if (cursor) url += '&cursor=' + encodeURIComponent(String(cursor));
    try {
      const res = await this.fetchJSON(url, { timeoutMs: RDO.FETCH_TIMEOUT_MS });
      const items = (res.data || []).map(b => ({
        id: b.id,
        name: b.name,
        awardedAt: b.awardedAt,
        universeId: (b.awarder && RBXCheck.isId(b.awarder.id)) ? Number(b.awarder.id) : null
      }));
      return { ok: true, private: false, items, nextCursor: res.nextPageCursor || null };
    } catch (e) {
      const msg = String((e && e.message) || e);
      if (msg.indexOf('403') !== -1) {
        await Cache.set(privKey, true, RDO.CACHE_TTL_MS.badges);
        return { ok: true, private: true, items: [], nextCursor: null };
      }
      const aborted = e && (e.name === 'AbortError' || /\baborted\b/i.test(msg));
      return aborted
        ? { ok: false, slow: true, items: [], nextCursor: null }
        : { ok: false, error: msg, items: [], nextCursor: null };
    }
  },

  async getBadges(userId, opts = {}) {
    const key = 'badges_' + userId;
    const hit = await Cache.get(key);
    if (hit) return hit;
    const res = await this.fetchJSON(
      'https://badges.roblox.com/v1/users/' + userId + '/badges?limit=100&sortOrder=Desc',
      { timeoutMs: Number(opts.timeoutMs) || 0 }
    );
    const out = (res.data || []).map(b => ({
      id: b.id,
      name: b.name,
      awardedAt: b.awardedAt,
      universeId: (b.awarder && RBXCheck.isId(b.awarder.id)) ? Number(b.awarder.id) : null
    }));
    await Cache.set(key, out, RDO.CACHE_TTL_MS.badges);
    return out;
  },

  /* v1.13: estado de medallas para el panel. Distingue TRES situaciones
     que antes se confundian en "Medallas publicas: 0":
     - private: true  -> 403 confirmado: el objetivo oculta badges/inventario.
     - slow: true     -> abortado a los FETCH_TIMEOUT_MS sin respuesta: no
                         implica cero ni privado (se avisa en la UI).
     - private:false  -> lista publica normal (items + count).
     Cachea el 403 (media hora) para no reintentar en cada vista: la
     respuesta de privacidad no cambia con reintentos (misma regla que el
     inventario v1.10). */
  async badgesState(userId) {
    const privKey = 'badges_priv_' + userId;
    const priv = await Cache.get(privKey);
    if (priv === true) return { items: [], private: true, slow: false };
    try {
      const items = await this.getBadges(userId, { timeoutMs: RDO.FETCH_TIMEOUT_MS });
      return { items, private: false, slow: false };
    } catch (e) {
      const msg = String((e && e.message) || e);
      if (msg.indexOf('403') !== -1) {
        await Cache.set(privKey, true, RDO.CACHE_TTL_MS.badges);
        return { items: [], private: true, slow: false };
      }
      /* v1.13: abort REAL (DOMException AbortError de fetch) — nunca
         clasificar por coincidencia suelta de texto (p. ej. un
         "AbortController is not defined" NO es un timeout). */
      const aborted = e && (e.name === 'AbortError'
        || /\baborted\b/i.test(msg));
      return aborted
        ? { items: [], private: null, slow: true }
        : { items: [], private: null, slow: false };
    }
  },

  /* v1.13: HUELLA DE AVATAR (avatar.roblox.com/v1/users/{id}/avatar,
     publico). Senal clasica de alt/cuenta recien creada: camiseta y
     pantalon por defecto (defaultShirtApplied/defaultPantsApplied) y NINGUN
     item equipado. Tambien extrae la muestra de items equipados (names de
     items raros/de evento que el objetivo luce). Errores -> null: la
     huella nunca bloquea el panel. */
  async getAvatarMeta(userId) {
    const key = 'avatar_' + userId;
    const hit = await Cache.get(key);
    if (hit !== null && hit !== undefined) return hit;
    let out = null;
    try {
      const res = await this.fetchJSON(
        RDO.AVATAR_API.replace('{userId}', String(userId)),
        { timeoutMs: RDO.FETCH_TIMEOUT_MS }
      );
      const assets = Array.isArray(res.assets) ? res.assets : [];
      const emotes = Array.isArray(res.emotes) ? res.emotes : [];
      const defaultShirt = res.defaultShirtApplied === true;
      const defaultPants = res.defaultPantsApplied === true;
      out = {
        defaultShirt,
        defaultPants,
        equipped: assets.length,
        emotes: emotes.length,
        sample: assets.slice(0, 6).map(a => ({
          name: typeof a.name === 'string' ? a.name.slice(0, 40) : null,
          type: Number.isFinite(Number(a.assetType)) ? Number(a.assetType) : null
        })),
        fresh: defaultShirt && defaultPants && assets.length === 0,
        ts: Date.now()
      };
    } catch (e) {
      out = null;  // sin dato publico: el panel simplemente omite la seccion
    }
    await Cache.set(key, out, RDO.CACHE_TTL_MS.avatar);
    return out;
  },

  /* ===== v1.14: grupo PRINCIPAL del objetivo (groups/v1 primary/role).
     Es la afiliacion identitaria que el propio usuario marco: senal fuerte
     de identidad (el alt suele poner el mismo grupo principal que la
     cuenta original). null si no tiene grupo principal asignado. */
  async getPrimaryGroup(userId) {
    const key = 'primary_' + userId;
    const hit = await Cache.get(key);
    if (hit !== null && hit !== undefined) return hit;
    let out = null;
    try {
      const res = await this.fetchJSON(
        RDO.PRIMARY_GROUP_API.replace('{userId}', String(userId)),
        { timeoutMs: RDO.FETCH_TIMEOUT_MS }
      );
      if (res && RBXCheck.isId(res.groupId)) {
        out = {
          groupId: Number(res.groupId),
          name: typeof res.name === 'string' ? res.name : null,
          role: (res.role && res.role.name) || null,
          rank: (res.role && Number.isFinite(Number(res.role.rank))) ? Number(res.role.rank) : null
        };
      } else {
        out = null;   // sin grupo principal (respuesta vacia legitima)
      }
    } catch (e) {
      out = null;     // sin dato publico: la seccion se omite
    }
    await Cache.set(key, out, RDO.CACHE_TTL_MS.primary);
    return out;
  },

  /* ===== v1.14: jerarquia completa de roles de UN grupo (groups/v1).
     Con el rank del objetivo permite calcular a cuantos roles esta del
     owner (infiltracion de staff) y cuantos roles hay por encima. */
  async getGroupRoles(groupId) {
    const key = 'groles_' + groupId;
    const hit = await Cache.get(key);
    if (hit) return hit;
    const res = await this.fetchJSON(
      RDO.GROUP_ROLES_API.replace('{groupId}', String(groupId)),
      { timeoutMs: RDO.FETCH_TIMEOUT_MS }
    );
    const out = (res.roles || []).map(r => ({
      id: RBXCheck.isId(r.id) ? Number(r.id) : null,
      name: r.name || null,
      rank: Number.isFinite(Number(r.rank)) ? Number(r.rank) : null
    })).filter(r => r.rank != null).sort((a, b) => b.rank - a.rank);
    await Cache.set(key, out, RDO.CACHE_TTL_MS.groupMeta);
    return out;
  },

  /* ===== v1.14: gamepasses VISIBLES del objetivo (apis.roblox.com
     game-passes). Huella de inversion: pases comprados quedan asociados a
     la cuenta y delatan juegos donde jugo o invirtio Robux. Ante 401/403
     se reporta private:true (igual que inventario/badges). */
  async getGamePasses(userId) {
    const key = 'passes_' + userId;
    const hit = await Cache.get(key);
    if (hit !== null && hit !== undefined) return hit;
    let out = { private: false, items: [] };
    try {
      const res = await this.fetchJSON(
        RDO.GAMEPASSES_API.replace('{userId}', String(userId)),
        { timeoutMs: RDO.FETCH_TIMEOUT_MS }
      );
      const rows = Array.isArray(res) ? res
        : (res && Array.isArray(res.data)) ? res.data : [];
      out = {
        private: false,
        items: rows.map(p => ({
          id: RBXCheck.isId(p.id) ? Number(p.id) : null,
          name: typeof p.name === 'string' ? p.name.slice(0, 60) : null,
          price: Number.isFinite(Number(p.price)) ? Number(p.price) : null
        })).filter(p => p.id != null)
      };
    } catch (e) {
      const msg = String((e && e.message) || e);
      out = { private: /40[13]/.test(msg), items: [] };  // 401/403 = privado
    }
    await Cache.set(key, out, RDO.CACHE_TTL_MS.passes);
    return out;
  },

  /* v1.14: miniaturas de gamepasses por lote (thumbnails game-passes). */
  async getGamePassIcons(passIds) {
    const uniq = [...new Set((passIds || []).map(Number).filter(n => Number.isFinite(n) && n > 0))];
    if (!uniq.length) return {};
    const key = 'picons_' + uniq.sort((a, b) => a - b).join('_');
    const hit = await Cache.get(key);
    if (hit) return hit;
    const out = {};
    for (const ids of chunk(uniq, 50)) {
      try {
        const res = await this.fetchJSON(
          RDO.GAMEPASS_THUMB_API.replace('{ids}', ids.join(',')));
        for (const t of (res.data || [])) if (t.state === 'Completed') out[t.targetId] = t.imageUrl;
      } catch (e) { /* degrada a inicial */ }
    }
    await Cache.set(key, out, RDO.CACHE_TTL_MS.thumb);
    return out;
  },

  /* ===== v1.14: coleccionables/limitados VISIBLES (inventory/v1 assets
     collectibles). Huella economica clasica: los limitados y sus serial
     numbers son de las mejores senales para cruzar alts (el mismo item
     identificador raro aparece en cuentas del mismo dueno). 403 ->
     private:true (mismo contrato que inventario/badges). */
  async getCollectibles(userId) {
    const key = 'collect_' + userId;
    const hit = await Cache.get(key);
    if (hit !== null && hit !== undefined) return hit;
    let out = { private: false, items: [] };
    try {
      const res = await this.fetchJSON(
        RDO.COLLECTIBLES_API.replace('{userId}', String(userId)),
        { timeoutMs: RDO.FETCH_TIMEOUT_MS }
      );
      out = {
        private: false,
        items: (res.data || []).map(c => ({
          name: typeof c.name === 'string' ? c.name.slice(0, 60) : null,
          assetId: RBXCheck.isId(c.assetId) ? Number(c.assetId) : null,
          serialNumber: RBXCheck.isId(c.serialNumber) ? Number(c.serialNumber) : null,
          userAssetId: RBXCheck.isId(c.userAssetId) ? Number(c.userAssetId) : null
        }))
      };
    } catch (e) {
      const msg = String((e && e.message) || e);
      if (msg.indexOf('403') !== -1) out = { private: true, items: [] };
      else out = { private: null, items: [] };  // error distinto: sin dato
    }
    await Cache.set(key, out, RDO.CACHE_TTL_MS.collectibles);
    return out;
  },

  /* ===== v1.14: ¿el inventario del objetivo es visible? (inventory/v1
     can-view-inventory). 1 llamada barata: el escaneo bajo demanda deja
     de disparar 5 peticiones condenadas a 403 cuando hay privacidad. */
  async canViewInventory(userId) {
    const key = 'canview_' + userId;
    const hit = await Cache.get(key);
    if (hit !== null && hit !== undefined) return hit;
    let out = null;
    try {
      const res = await this.fetchJSON(
        RDO.CAN_VIEW_INVENTORY_API.replace('{userId}', String(userId)),
        { timeoutMs: RDO.FETCH_TIMEOUT_MS }
      );
      out = res && typeof res.canView === 'boolean' ? res.canView : null;
    } catch (e) {
      out = null;  // sin dato: el escaneo sigue su curso normal
    }
    await Cache.set(key, out, RDO.CACHE_TTL_MS.inventory);
    return out;
  },

  /* ===== v1.14: ¿posee el objetivo este item concreto? (inventory/v1
     items/{itemType}/{itemId}). Herramienta de verificacion MANUAL del
     investigador: dos cuentas que comparten un item identificador raro
     son el mismo dueno. itemType: Asset | GamePass | Badge. */
  async checkItem(userId, itemType, itemId) {
    const key = 'own_' + itemType + '_' + itemId + '_' + userId;
    const hit = await Cache.get(key);
    if (hit !== null && hit !== undefined) return hit;
    let out = { owned: null, private: false, count: null };
    try {
      const res = await this.fetchJSON(
        RDO.ITEM_OWNERSHIP_API
          .replace('{userId}', String(userId))
          .replace('{itemType}', String(itemType))
          .replace('{itemId}', String(Number(itemId))),
        { timeoutMs: RDO.FETCH_TIMEOUT_MS }
      );
      const rows = Array.isArray(res && res.data) ? res.data : [];
      out = { owned: rows.length > 0, private: false, count: rows.length };
    } catch (e) {
      const msg = String((e && e.message) || e);
      out = msg.indexOf('403') !== -1
        ? { owned: null, private: true, count: null }
        : { owned: null, private: null, count: null };
    }
    await Cache.set(key, out, RDO.CACHE_TTL_MS.itemOwn);
    return out;
  },

  /* ===== v1.14: diagnostico de SESION del VISITOR (users/v1 authenticated).
     200 = hay cuenta logueada en el navegador (el investigador): explica
     por que presence/CSRF y las llamadas con cookie funcionan; 401 = sin
     sesion. SOLO lee la cuenta del propio investigador: nunca toca al
     objetivo. */
  async getSessionInfo() {
    try {
      const res = await this.fetchJSON(RDO.SESSION_API, { timeoutMs: RDO.FETCH_TIMEOUT_MS });
      return { ok: true, userId: RBXCheck.isId(res.id) ? Number(res.id) : null,
        name: typeof res.name === 'string' ? res.name : null };
    } catch (e) {
      const msg = String((e && e.message) || e);
      return { ok: false, reason: msg.indexOf('401') !== -1 ? 'sin sesion (401)' : msg }; 
    }
  },

  /* ===== v1.15: VERIFICACION CRUZADA de presencia (get-profiles POST,
     captura verificada: acepta el campo userPresenceType en fields).
     Cuando presence.roblox.com reporta Offline (privacidad) o no responde
     (401/sin sesion), este lote multi-ID puede confirmar el TIPO real.
     Limites eticos y tecnicos:
     - SOLO el tipo: NUNCA trae placeId/universeId, asi que no genera
       avistamiento nuevo ni co-presencia (menos datos, misma politica).
     - Solo se consulta a sujetos que el investigador YA sondea
       (watchlist/tracking: los mismos ids de pollPresence).
     Parse defensivo con las mismas claves candidatas que getUsersBatch. */
  async getPresenceViaProfiles(userIds) {
    const ids = [...new Set((userIds || []).map(Number).filter(n => Number.isFinite(n) && n > 0))];
    const out = {};
    if (!ids.length) return out;
    try {
      const res = await this.postJSON(RDO.PRESENCE_PROFILES_API, {
        userIds: ids,
        fields: RDO.PRESENCE_PROFILES_FIELDS
      });
      const rows = (res && Array.isArray(res.profileDetails)) ? res.profileDetails
        : (res && Array.isArray(res.data)) ? res.data
        : (Array.isArray(res) ? res : []);
      for (const p of rows) {
        if (!RBXCheck.isRecord(p)) continue;
        const id = Number(p.targetId != null ? p.targetId
          : (p.id != null ? p.id : (p.userId != null ? p.userId : NaN)));
        if (!RBXCheck.isId(id)) continue;
        const t = p.userPresenceType;
        out[id] = {
          type: Number.isFinite(Number(t)) ? Number(t) : null,
          ts: Date.now()
        };
      }
    } catch (e) {
      return {};   // sin dato: el sondeo oficial sigue siendo la fuente
    }
    return out;
  },

  /* ===== v1.15: historial de RENAMES de un GRUPO (groups/v1, publico,
     captura verificada: JSON paginado { data: [...] }). Evidencia de
     REBRANDING: una comunidad que cambia de nombre tras un baneo o
     escandalo conserva miembros y actividad. Bajo demanda (boton "intel").
     Parse defensivo: la clave del nombre puede variar entre formas de la
     API (name/newName/oldName); se conservan las cadenas encontradas. */
  async getGroupNameHistory(groupId) {
    const key = 'gnamehist_' + groupId;
    const hit = await Cache.get(key);
    if (hit !== null && hit !== undefined) return hit;
    let out = [];
    try {
      const res = await this.fetchJSON(
        RDO.GROUP_NAME_HISTORY_API.replace('{groupId}', String(groupId)),
        { timeoutMs: RDO.FETCH_TIMEOUT_MS }
      );
      out = (res.data || []).map(x => {
        if (!RBXCheck.isRecord(x)) return null;
        const name = (typeof x.name === 'string' && x.name) ? x.name
          : (typeof x.newName === 'string' && x.newName) ? x.newName
          : (typeof x.oldName === 'string' && x.oldName) ? x.oldName : null;
        const tsRaw = x.created || x.newNameDateTime || x.updated || null;
        const ts = tsRaw ? Date.parse(tsRaw) : NaN;
        return { name, ts: Number.isFinite(ts) ? ts : null };
      }).filter(x => x && x.name);
    } catch (e) {
      out = null;   // sin dato publico: la seccion se omite en la UI
    }
    await Cache.set(key, out, RDO.CACHE_TTL_MS.groupNameHist);
    return out;
  },

  /* ===== v1.15: juegos PUBLICOS asociados a un GRUPO (games/v2 groups,
     captura verificada). Cadena grupo->juegos: estudios/duplitas del
     mismo owner reaparecen en varias comunidades. Enriquece los primeros
     GROUP_INTEL_FAV_CAP con favoritesCount del universo (popularidad).
     Bajo demanda: 0 requests al abrir la ficha del usuario. */
  async getGroupGames(groupId) {
    const key = 'ggames_' + groupId;
    const hit = await Cache.get(key);
    if (hit !== null && hit !== undefined) return hit;
    let out = [];
    try {
      const res = await this.fetchJSON(
        RDO.GROUP_GAMES_API.replace('{groupId}', String(groupId)),
        { timeoutMs: RDO.FETCH_TIMEOUT_MS }
      );
      const rows = (res.data || []).map(g => ({
        id: RBXCheck.isId(g.id) ? Number(g.id) : null,
        name: typeof g.name === 'string' ? g.name : null,
        rootPlaceId: RBXCheck.isId(g.rootPlaceId) ? Number(g.rootPlaceId) : null,
        placeVisits: Number.isFinite(Number(g.placeVisits)) ? Number(g.placeVisits) : 0,
        updated: typeof g.updated === 'string' ? g.updated : null,
        favorites: null
      })).filter(g => g.id != null);
      await Promise.all(rows.slice(0, RDO.GROUP_INTEL_FAV_CAP).map(async g => {
        g.favorites = await this.getGameFavoritesCount(g.id).catch(() => null);
      }));
      out = rows;
    } catch (e) {
      out = null;
    }
    await Cache.set(key, out, RDO.CACHE_TTL_MS.groupGames);
    return out;
  },

  /* ===== v1.15: favoritesCount de un UNIVERSO (games/v1, publico,
     captura verificada: { favoritesCount: N }). NO confundir con el
     endpoint MUERTO documentado en v1.10 (games/v1/users/{id}/favorite/
     games/count, favoritos DEL usuario): este es por-universo y vivo. */
  async getGameFavoritesCount(universeId) {
    const key = 'gfav_' + universeId;
    const hit = await Cache.get(key);
    if (hit !== null && hit !== undefined) return hit;
    let out = null;
    try {
      const res = await this.fetchJSON(
        RDO.GAME_FAVORITES_API.replace('{universeId}', String(universeId)),
        { timeoutMs: RDO.FETCH_TIMEOUT_MS }
      );
      out = RBXCheck.isRecord(res) && Number.isFinite(Number(res.favoritesCount))
        ? Number(res.favoritesCount) : null;
    } catch (e) {
      out = null;
    }
    await Cache.set(key, out, RDO.CACHE_TTL_MS.gameFav);
    return out;
  },

  /* ===== v1.15: media de un UNIVERSO (games/v1, publico): cuenta total
     y muestra de hasta 3 entradas. Valor OSINT menor: contexto visual del
     juego en la ficha de intel. */
  async getGameMedia(universeId) {
    const key = 'gmedia_' + universeId;
    const hit = await Cache.get(key);
    if (hit !== null && hit !== undefined) return hit;
    let out = { count: 0, sample: [] };
    try {
      const res = await this.fetchJSON(
        RDO.GAME_MEDIA_API.replace('{universeId}', String(universeId)),
        { timeoutMs: RDO.FETCH_TIMEOUT_MS }
      );
      const rows = Array.isArray(res.data) ? res.data : [];
      out = {
        count: rows.length,
        sample: rows.slice(0, 3).map(m => ({
          type: (m && typeof m.targetType === 'string') ? m.targetType : null,
          target: (m && RBXCheck.isId(m.targetId)) ? Number(m.targetId) : null
        }))
      };
    } catch (e) {
      out = null;
    }
    await Cache.set(key, out, RDO.CACHE_TTL_MS.gameMedia);
    return out;
  },

  /* ===== v1.15: bundles que contienen un ASSET (catalog/v1, publico).
     Un item equipado/coleccionable que pertenece a un bundle de EVENTO
     indica cuando se obtuvo: huella temporal para cruzar alts. */
  async getAssetBundles(assetId) {
    const key = 'bundles_' + assetId;
    const hit = await Cache.get(key);
    if (hit !== null && hit !== undefined) return hit;
    let out = { count: 0, sample: [] };
    try {
      const res = await this.fetchJSON(
        RDO.ASSET_BUNDLES_API.replace('{assetId}', String(assetId)),
        { timeoutMs: RDO.FETCH_TIMEOUT_MS }
      );
      const rows = Array.isArray(res.data) ? res.data : [];
      out = {
        count: rows.length,
        sample: rows.slice(0, 5).map(b => ({
          id: RBXCheck.isId(b.id) ? Number(b.id) : null,
          name: typeof b.name === 'string' ? b.name.slice(0, 60) : null
        }))
      };
    } catch (e) {
      out = null;
    }
    await Cache.set(key, out, RDO.CACHE_TTL_MS.bundles);
    return out;
  },

  /* ===== v1.10: counts sociales PUBLICOS (verificado en vivo, sin auth).
     friends/count | followers/count | followings/count salen SIEMPRE,
     incluso cuando la lista completa de amigos es privada (la lista da 403
     y los counts 200 con la misma privacidad). Cada count se cachea por
     separado para que un fallo no tire los tres. */
  async _socialCount(userId, kind) {
    const key = 'soc_' + kind + '_' + userId;
    const hit = await Cache.get(key);
    if (hit !== null && hit !== undefined) return hit;
    const res = await this.fetchJSON(
      RDO.SOCIAL_COUNTS_API.replace('{userId}', String(userId)).replace('{kind}', kind)
    );
    const n = RBXCheck.isRecord(res) && Number.isFinite(Number(res.count))
      ? Number(res.count) : null;
    await Cache.set(key, n, RDO.CACHE_TTL_MS.social);
    return n;
  },

  async getSocialCounts(userId) {
    const [friends, followers, followings] = await Promise.all([
      this._socialCount(userId, 'friends').catch(() => null),
      this._socialCount(userId, 'followers').catch(() => null),
      this._socialCount(userId, 'followings').catch(() => null)
    ]);
    return { friends, followers, followings };
  },

  /* v1.10: juegos CREADOS por el usuario (games/v2, publico, verificado).
     Huella de desarrollador OSINT: nombre, rootPlaceId (icono), visitas y
     ultima actualizacion. Un juego con visits>0 dice DONDE estuvo activo
     incluso con la presencia oculta. */
  async getCreatedGames(userId) {
    const key = 'cgames_' + userId;
    const hit = await Cache.get(key);
    if (hit) return hit;
    const res = await this.fetchJSON(
      RDO.CREATED_GAMES_API.replace('{userId}', String(userId))
    );
    const out = (res.data || []).map(g => ({
      id: g.id || null,
      name: g.name || null,
      rootPlaceId: RBXCheck.isId(g.rootPlaceId) ? Number(g.rootPlaceId) : null,
      placeVisits: Number.isFinite(Number(g.placeVisits)) ? Number(g.placeVisits) : 0,
      updated: typeof g.updated === 'string' ? g.updated : null
    }));
    await Cache.set(key, out, RDO.CACHE_TTL_MS.createdGames);
    return out;
  },

  /* v1.10: avatar de CUERPO ENTERO 420x420 (thumbnails, publico). Para el
     dossier y la ficha grande; cache con el mismo TTL que el headshot. */
  async getUserFullBody(userId) {
    const key = 'fullbody_' + userId;
    const hit = await Cache.get(key);
    if (hit !== null && hit !== undefined) return hit;
    const res = await this.fetchJSON(
      RDO.FULLBODY_THUMB_API.replace('{userId}', String(userId))
    );
    const t = res.data && res.data[0];
    const url = (t && t.state === 'Completed') ? t.imageUrl : null;
    await Cache.set(key, url, RDO.CACHE_TTL_MS.thumb);
    return url;
  },

  /* v1.10: inventario BAJO DEMANDA (no va en getPanelData para no sumar
     requests a cada vista). Endpoint inventory/v2 por tipo; SOLO sale si el
     objetivo tiene el inventario publico: ante 403 se reporta "privado"
     y no se reintenta (la respuesta de privacidad no cambia con reintentos).
     El endpoint es Experimental y la doc no publica el enum de tipos, asi
     que el bucket se etiqueta "tipo N" y los nombres REALES salen de los
     propios items que devuelve la API. */
  async getInventoryType(userId, assetTypeId) {
    const key = 'inv_' + assetTypeId + '_' + userId;
    const hit = await Cache.get(key);
    if (hit) return hit;
    let out;
    try {
      const res = await this.fetchJSON(
        'https://inventory.roblox.com/v2/users/' + userId + '/inventory/' +
        Number(assetTypeId) + '?limit=100&sortOrder=Desc'
      );
      const items = (res.data || []).map(x => ({
        id: RBXCheck.isId(x.id) ? Number(x.id) : null,
        name: (x.name || '').slice(0, 60),
        assetId: RBXCheck.isId(x.assetId) ? Number(x.assetId) : null,
        serialNumber: RBXCheck.isId(x.serialNumber) ? Number(x.serialNumber) : null
      }));
      out = { type: Number(assetTypeId), private: false, count: items.length, sample: items.slice(0, 8) };
    } catch (e) {
      out = String(e.message).includes('403')
        ? { type: Number(assetTypeId), private: true, count: null, sample: [] }
        : { type: Number(assetTypeId), private: null, count: null, sample: [] }; // null = error distinto (no privado confirmado)
    }
    await Cache.set(key, out, RDO.CACHE_TTL_MS.inventory);
    return out;
  },

  async getPlaceIcon(placeIds) {
    const out = {};
    for (const ids of chunk(placeIds, 20)) {
      const res = await this.fetchJSON(
        'https://thumbnails.roblox.com/v1/places/gameicons?placeIds=' + ids.join(',') +
        '&size=150x150&format=Png&isCircular=false'
      );
      for (const t of (res.data || [])) if (t.state === 'Completed') out[t.targetId] = t.imageUrl;
    }
    return out;
  },

  /* v1.8: iconos de los grupos/comunidades (thumbnails por lotes con
     cache compartida por conjunto de ids). Endpoint publico:
     GET thumbnails.roblox.com/v1/groups/icons?groupIds=...&size=150x150 */
  async getGroupIcons(groupIds) {
    const uniq = [...new Set((groupIds || []).map(Number).filter(n => Number.isFinite(n) && n > 0))];
    if (!uniq.length) return {};
    const key = 'gicons_' + uniq.sort((a, b) => a - b).join('_');
    const hit = await Cache.get(key);
    if (hit) return hit;
    const out = {};
    for (const ids of chunk(uniq, 50)) {
      const res = await this.fetchJSON(
        'https://thumbnails.roblox.com/v1/groups/icons?groupIds=' + ids.join(',') +
        '&size=150x150&format=Png&isCircular=false'
      );
      for (const t of (res.data || [])) if (t.state === 'Completed') out[t.targetId] = t.imageUrl;
    }
    await Cache.set(key, out, RDO.CACHE_TTL_MS.thumb);
    return out;
  },

  /* Escaneo de servidores (endpoint heredado del sitio). Si Roblox lo retira,
     devuelve lista vacia sin romper el resto (degradacion elegante). */
  async scanPlace(placeId, pages = 3) {
    const players = [];
    for (let i = 0; i < pages; i++) {
      try {
        const res = await this.fetchJSON(
          'https://www.roblox.com/games/getgameinstancesjson?placeId=' + placeId +
          '&startIndex=' + (i * 10) + '&count=10'
        );
        for (const inst of (res.Collection || [])) {
          for (const p of (inst.CurrentPlayers || [])) {
            players.push({ userId: Number(p.id || p.userId), name: p.name, instanceId: inst.InstanceId });
          }
        }
      } catch (e) { break; }
    }
    return players;
  }
};

/* --- Watchlist: cuentas bajo observacion (expira en 24 h) --- */
const Watch = {
  async add(userId, ttl = RDO.WATCH_TTL_MS) {
    await Store.update(KEYS.WATCH, map => {
      map = map || {};
      map[String(userId)] = Date.now() + ttl;
      return map;
    }, {});
    await History.pollPresence([Number(userId)]).catch(() => {});
  },

  async list() {
    const map = (await Store.getOne(KEYS.WATCH, {})) || {};
    const now = Date.now();
    const alive = Object.entries(map).filter(([, exp]) => exp > now);
    if (alive.length !== Object.keys(map).length) {
      await Store.set({ [KEYS.WATCH]: Object.fromEntries(alive) });
    }
    return alive.map(([id]) => Number(id));
  }
};

/* ===== v1.11: AMIGOS con minimizacion de terceros =====
   cross(): lo UNICO que el panel recibe por defecto. count agregado +
   SOLO los amigos que YA estan en el expediente local (roles: cadena de
   alts, tracking, watchlist, nota del caso, encuentro en servidor).
   Nunca incluye nombres de extranos: la gente inocente del objetivo no
   se expone ni en pantalla ni en exportaciones.
   reveal(): acto EXCEPCIONAL de investigacion — exige consentimiento
   fresco (Ethics.consentValid), justificacion escrita, tope duro
   FRIENDS_REVEAL_CAP y registro de auditoria. Resultado marcado como
   datos de terceros, SOLO para pantalla local (no exportable). */
const Friends = {
  /* v1.12: opts.full = MODO COMPLETO (edicion testers, cfg.fullSocial).
     Con full:true devuelve TAMBIEN la lista publica completa para pantalla
     (cap FRIENDS_PANEL_CAP) y para exportaciones (sin cap). Sin opts.full
     se comporta estricto (v1.11): solo cruce con el expediente. */
  async cross(userId, opts = {}) {
    const uid = Number(userId);
    const [list, known, enc] = await Promise.all([
      RDOAPI.getFriendsList(uid),
      Ethics.knownIndex(),
      Ethics.encounterIdsFor(uid)
    ]);
    const roles = new Map();
    const merge = (id, role) => {
      const k = Number(id);
      if (!Number.isFinite(k) || k <= 0) return;
      if (!roles.has(k)) roles.set(k, new Set());
      roles.get(k).add(role);
    };
    for (const [id, s] of (known || new Map())) for (const r of s) merge(id, r);
    for (const [id, s] of (enc || new Map())) for (const r of s) merge(id, r);
    const crossed = [];
    for (const f of (list || [])) {
      const r = roles.get(Number(f.id));
      if (r && r.size) crossed.push({ id: Number(f.id), name: f.name, roles: [...r] });
    }
    const out = {
      count: list ? list.length : null,   // null = lista privada (403)
      knownCount: crossed.length,
      crossed,                            // SOLO personas del expediente
      hiddenCount: list ? Math.max(0, list.length - crossed.length) : null,
      revealCap: RDO.FRIENDS_REVEAL_CAP,
      exported: false                     // la lista completa jamas se exporta
    };
    if (opts.full) {
      out.fullMode = true;
      out.full = list ? {
        total: list.length,
        shown: list.slice(0, RDO.FRIENDS_PANEL_CAP).map(f => ({ id: f.id, name: f.name })),
        export: list.map(f => ({ id: f.id, name: f.name })),
        /* v1.16: lista para la ZONA DE AMIGOS del panel (visordeskrolleable
           con filtro y render por tandas). Tope FRIENDS_ZONE_CAP: la
           plataforma limita la lista de amigos a ~200, asi que en la
           practica es la lista entera; es dato publico del propio objetivo
           en MODO COMPLETO, igual que shown/export. */
        zone: list.slice(0, RDO.FRIENDS_ZONE_CAP).map(f => ({ id: f.id, name: f.name }))
      } : null;
    }
    return out;
  },

  async reveal(userId, reason) {
    const uid = Number(userId);
    const why = String(reason || '').trim();
    if (why.length < RDO.FRIENDS_REVEAL_MIN_REASON) {
      throw new Error('Justificacion insuficiente (minimo ' +
        RDO.FRIENDS_REVEAL_MIN_REASON + ' caracteres): describe el caso de ' +
        'investigacion antes de revelar la lista.');
    }
    const consent = await Ethics.consentValid(CONSENT_KINDS.FRIENDS_FULL);
    if (!consent) {
      return { needConsent: true,
        error: 'Consentimiento expirado o ausente: confirma primero el aviso de uso responsable.' };
    }
    const list = await RDOAPI.getFriendsList(uid);
    await Ethics.audit('friends_reveal', uid, {
      reason: why,
      total: list ? list.length : null,
      cap: RDO.FRIENDS_REVEAL_CAP
    });
    return {
      ok: true,
      total: list ? list.length : null,
      private: !list,
      cap: RDO.FRIENDS_REVEAL_CAP,
      thirdParty: true,
      note: 'Datos de TERCEROS: la mayoria no tiene relacion con el caso. ' +
        'Prohibido contactarlas, hostigarlas o exponerlas fuera del equipo de investigacion.',
      reason: why,
      consentedAt: consent.grantedAt,
      list: list ? list.slice(0, RDO.FRIENDS_REVEAL_CAP).map(f => ({ id: f.id, name: f.name })) : []
    };
  }
};

/* --- Motor: agregacion y router --- */
const Engine = {
  /* Agrega TODO lo que el panel necesita en una sola llamada. */
  async getPanelData(userId) {
    userId = Number(userId);
    const cfg = await Lists.cfg();
    /* v1.6: estado de tracking del perfil (registro pequeno, lectura local) */
    const trackedMap = await Track.list();

    const [user, thumb, groupsRaw, namesHist, chain, notes, listsStatus, friends, badgesState, baseline, insights, about, social, createdGames, fullBody, avatarMeta] =
      await Promise.all([
        RDOAPI.getUser(userId).catch(() => null),
        RDOAPI.getUserThumb(userId).catch(() => null),
        RDOAPI.getGroups(userId).catch(() => []),
        RDOAPI.getNameHistory(userId).catch(() => []),
        Alts.chain(userId),
        Store.getOne(KEYS.NOTES, {}),
        Lists.status(),
        /* v1.11 cruce con el expediente; v1.12: MODO COMPLETO cuando
           cfg.fullSocial esta activo (edicion testers): incluye la lista
           publica para pantalla y exportaciones. */
        Friends.cross(userId, { full: !!(cfg && cfg.fullSocial) }).catch(() => null),
        /* v1.13: estado de medallas (publica / PRIVADA 403 / sin respuesta
           a los 3 s). Nunca se pinta "0 badges" por un error de red. */
        RDOAPI.badgesState(userId).catch(() => ({ items: [], private: null, slow: false })),
        Baseline.load(userId),
        RDOAPI.getProfileInsights(userId).catch(() => null),
        RDOAPI.getProfileAbout(userId).catch(() => null),
        /* v1.10: counts sociales publicos (siempre disponibles, aunque la
           lista de amigos sea privada) + juegos creados + avatar fullbody */
        RDOAPI.getSocialCounts(userId).catch(() => null),
        RDOAPI.getCreatedGames(userId).catch(() => []),
        RDOAPI.getUserFullBody(userId).catch(() => null),
        /* v1.13: huella de avatar (alta por defecto aplicada = alt probable) */
        RDOAPI.getAvatarMeta(userId).catch(() => null)
      ]);
    const badges = badgesState.items;

    /* v1.10: iconos de los rootPlaceId de los juegos creados (reusa el
       conector por lotes del historial; una sola llamada para todos). */
    const gameIcons = await RDOAPI.getPlaceIcon(
      createdGames.map(g => g.rootPlaceId).filter(Boolean)
    ).catch(() => ({}));
    const games = createdGames.map(g =>
      Object.assign({}, g, { icon: gameIcons[g.rootPlaceId] || null }));

    /* v1.4: flags de grupos y owners con cruce MASIVO en rust-core (WASM):
       una interseccion por lote (Bridge.crossIds sobre dos arrays ordenados)
       en lugar de un isGroupFlagged por grupo: menos lecturas de storage y
       el computo corre en el modulo nativo. La meta de grupo sigue cacheada
       y limitada (owners para correlacion). */
    const groupSlice = groupsRaw.slice(0, 30);
    const gCross = await Lists.crossFlaggedGroups(groupSlice.map(g => g.id));
    const flaggedDetail = [];
    let flaggedGroups = 0;
    const groupOwners = [];
    const metaNeeded = [];
    const groups = [];
    for (const g of groupSlice) {
      const flagged = gCross.hitIds.has(Number(g.id));
      if (flagged) {
        flaggedGroups++;
        flaggedDetail.push(g.name + ' [' +
          (gCross.remoteHitIds.has(Number(g.id)) ? 'remota' : 'local') + ']');
        metaNeeded.push(g);
      }
      groups.push(Object.assign({}, g, {
        flagged,
        flagSource: flagged
          ? (gCross.remoteHitIds.has(Number(g.id)) ? 'remota' : 'local')
          : null
      }));
    }
    /* Meta para owners: grupos marcados + primeros 10 (igual que v1.3). */
    for (const g of groupSlice) {
      if (metaNeeded.length < 10 && !metaNeeded.includes(g)) metaNeeded.push(g);
      if (metaNeeded.length >= 10) break;
    }
    for (const g of metaNeeded) {
      const meta = await RDOAPI.getGroupMeta(g.id).catch(() => null);
      if (meta && meta.owner) {
        groupOwners.push({ ownerId: meta.owner.ownerId, groupId: g.id, groupName: g.name });
        const row = groups.find(x => Number(x.id) === Number(g.id));
        if (row) row.ownerId = meta.owner.ownerId;
      }
    }
    const oCross = await Lists.crossFlaggedOwners(groupOwners.map(o => o.ownerId));
    const flaggedOwners = oCross.hitIds.size;

    /* v1.8: iconos de los grupos (thumbnails por lotes, cache 30 min).
       Una sola llamada cubre hasta 50 grupos; sin icono publico el panel
       pinta la inicial del nombre en su lugar. */
    const gIcons = await RDOAPI.getGroupIcons(groups.map(g => g.id)).catch(() => ({}));
    for (const g of groups) g.iconUrl = gIcons[Number(g.id)] || null;

    /* v1.16: ORDEN ESTABLE de la lista de grupos (antes salian en el orden
       arbitrario de la API: el reporte era ilegible). Criterio, de mayor a
       menor relevancia para el investigador:
       1. MARCADOS (flagged): los que cruzan con tus listas.
       2. RANGO: owner (255) y admin (>= HIGH_RANK_MIN) primero.
       3. TAMANO: comunidades masivas primero (rango 1 en un grupo grande
          aporta poco; en uno pequeno es senal).
       4. Nombre A-Z como desempate estable. */
    groups.sort((a, b) => {
      if (!!a.flagged !== !!b.flagged) return a.flagged ? -1 : 1;
      const ra = a.rank == null ? -1 : a.rank;
      const rb = b.rank == null ? -1 : b.rank;
      if (ra !== rb) return rb - ra;
      const ma = a.memberCount || 0;
      const mb = b.memberCount || 0;
      if (ma !== mb) return mb - ma;
      return String(a.name || '').localeCompare(String(b.name || ''));
    });

    /* v1.13: rangos altos (>= 200; 255 = owner): afiliacion real de
       administracion/propiedad que el informe debe destacar. */
    const highRoles = groups
      .filter(g => g.rank != null && g.rank >= RDO.HIGH_RANK_MIN)
      .sort((a, b) => b.rank - a.rank)
      .slice(0, 8)
      .map(g => ({ id: g.id, name: g.name, rank: g.rank, role: g.role }));

    /* v1.14: jerarquia de los grupos de ALTO RANGO (max 3): con la lista
       completa de roles se calcula a cuantos roles esta del owner y
       cuantos hay por encima (contexto de infiltracion de staff). */
    for (const h of highRoles.slice(0, 3)) {
      try {
        const hierarchy = await RDOAPI.getGroupRoles(h.id);
        h.totalRoles = hierarchy.length;
        h.rolesAbove = hierarchy.filter(r => r.rank > h.rank).length;
      } catch (e) { /* degrada sin jerarquia */ }
    }

    /* v1.14: grupo PRINCIPAL (afiliacion identitaria marcada por el
       objetivo) + gamepasses visibles (huella de inversion) +
       coleccionables/limitados visibles (huella economica con serials). */
    const [primaryGroup, passesRes, collectRes] = await Promise.all([
      RDOAPI.getPrimaryGroup(userId).catch(() => null),
      RDOAPI.getGamePasses(userId).catch(() => ({ private: null, items: [] })),
      RDOAPI.getCollectibles(userId).catch(() => ({ private: null, items: [] }))
    ]);
    const passIcons = await RDOAPI.getGamePassIcons(
      passesRes.items.slice(0, 8).map(p => p.id)).catch(() => ({}));
    const gamePasses = {
      count: passesRes.items.length,
      private: passesRes.private,
      sample: passesRes.items.slice(0, 6).map(p =>
        Object.assign({}, p, { icon: passIcons[p.id] || null }))
    };
    const collectibles = {
      count: collectRes.items.length,
      private: collectRes.private,
      sample: collectRes.items.slice(0, 6)
    };

    /* Historial 45d + iconos del grid 4x4 */
    const hist45 = await History.get45(userId);
    const icons = await RDOAPI.getPlaceIcon(
      hist45.slice(0, RDO.HISTORY_GRID).map(e => e.placeId)
    ).catch(() => ({}));
    const entries = hist45.map(e => Object.assign({}, e, { icon: icons[e.placeId] || null }));

    /* Encuentros con nombre resuelto (best-effort, max 50).
       v1.11: resolucion EN LOTE (user-profile-api, 1 peticion por 50) en
       lugar de 50 llamadas secuenciales a users/v1. */
    const enc = await History.encounters(userId);
    const encNamed = [];
    const encBatch = await RDOAPI.getUsersBatch(enc.slice(0, 50).map(x => x.other))
      .catch(() => ({}));
    for (const x of enc.slice(0, 50)) {
      const u2 = encBatch[Number(x.other)]
        || await RDOAPI.getUser(x.other).catch(() => null);
      encNamed.push(Object.assign({}, x, { name: (u2 && u2.name) || String(x.other) }));
    }

    /* Alts: sync de owners de grupo + senales */
    await Alts.setOwners(userId, groupOwners);
    const ownerEdges = await Alts.syncGroupOwnerEdges(userId, groupOwners);
    const edges = chain.edges;
    const countType = t => edges.filter(e => e.type === t).length;

    const bloxRaw = (cfg.guildIds || []).length ? await Bloxlink.lookupRoblox(userId) : [];
    /* v1.1: Discord Snowflake query -> fecha de creacion de cada ID */
    const blox = bloxRaw.map(b => Object.assign({}, b, {
      discordUsers: (b.discordUsers || []).map(id => ({
        id,
        creado: snowflakeDate(id)
      }))
    }));
    const bloxHits = blox.filter(b => b.ok && b.linked).length;
    const churn90 = namesHist.filter(n => Date.now() - n.ts < 90 * 24 * 3600 * 1000).length;

    /* v1.4: gaps (dias) entre cambios de nombre -> heuristica de anomalia.
       El z-score del lote lo calcula cpp_math.wasm (Bridge.anomalyZ). */
    const nameGapDays = namesHist
      .map(n => Number(n.ts)).filter(t => Number.isFinite(t) && t > 0)
      .sort((a, b) => a - b)
      .map((t, i, arr) => (i ? Math.round((t - arr[i - 1]) / 86400000) : null))
      .filter(g => g != null);

    /* v1.3: edad de la cuenta (insights de perfil, endpoint actual).
       Cuentas recientes = senal clasica de alt/re-registro. */
    const createdMs = insights && insights.accountCreatedMs;
    const ageDays = createdMs
      ? Math.max(0, Math.floor((Date.now() - createdMs) / 86400000))
      : null;

    /* Detector de alts competitivos (v1.1, capa azul):
       - guild comun PEQUENA (< SMALL_GUILD_THRESHOLD) entre el objetivo y
         cada cuenta de la cadena -> senal fuerte de re-registro.
       - solapamiento de medallas publicas -> senal complementaria.
       Nota: el "pico de Robux" no existe como endpoint publico; se
       documentó como senal manual (nota del moderador). */
    let smallGuildHits = 0;
    let badgeOverlapHits = 0;
    const myGroupIds = new Set(groupsRaw.map(g => g.id));
    const myBadgeIds = new Set((badges || []).map(b => b.id));
    for (const m of chain.members) {
      if (Number(m.userId) === userId) continue;
      const their = await RDOAPI.getGroups(m.userId).catch(() => []);
      const shared = their.filter(g => myGroupIds.has(g.id));
      const smallShared = shared.filter(g => g.memberCount && g.memberCount < RDO.SMALL_GUILD_THRESHOLD);
      if (smallShared.length) {
        smallGuildHits++;
        await Alts.addEdge(userId, m.userId, RDO.EDGE_TYPES.SHARED_SMALL_GUILD, {
          guilds: smallShared.slice(0, 5).map(g => ({ id: g.id, nombre: g.name, miembros: g.memberCount }))
        });
      }
      if (myBadgeIds.size >= RDO.BADGE_OVERLAP_MIN_COUNT) {
        const theirBadges = await RDOAPI.getBadges(m.userId, { timeoutMs: RDO.FETCH_TIMEOUT_MS }).catch(() => []);
        const overlap = theirBadges.filter(b => myBadgeIds.has(b.id));
        const ratio = myBadgeIds.size ? overlap.length / myBadgeIds.size : 0;
        if (overlap.length >= RDO.BADGE_OVERLAP_MIN_COUNT && ratio >= RDO.BADGE_OVERLAP_MIN_RATIO) {
          badgeOverlapHits++;
          await Alts.addEdge(userId, m.userId, RDO.EDGE_TYPES.BADGE_OVERLAP, {
            compartidas: overlap.length,
            ratio: Math.round(ratio * 100) + '%'
          });
        }
      }
    }

    /* La cadena puede haber crecido con las aristas nuevas */
    const freshChain = await Alts.chain(userId);
    chain.members = freshChain.members;
    chain.edges = freshChain.edges;

    const risk = await Risk.evaluate({
      flaggedGroups,
      flaggedOwners,
      sessionSwitchEdges: countType(RDO.EDGE_TYPES.SESSION_SWITCH),
      copresenceEdges: countType(RDO.EDGE_TYPES.COPRESENCE),
      bloxlinkHits: bloxHits + countType(RDO.EDGE_TYPES.BLOXLINK),
      manualEdges: countType(RDO.EDGE_TYPES.MANUAL),
      smallGuildHits,
      badgeOverlapHits,
      nameChanges90d: churn90,
      nameChangeGaps: nameGapDays,
      accountAgeDays: ageDays,
      flaggedDetail
    });

    /* v1.4: escala de intensidad para la UI (variable CSS del glow del
       riesgo), calculada con la curva de cpp-math (Bridge.intensity). */
    const riskGlow = Bridge.intensity(risk.score / 100, 1);

    /* v1.4: resumen EN LOTE del historial 45d (agregacion rust-core). */
    const histSummary = await History.aggregate45(userId).catch(() => null);

    /* Guarda usernames de la cadena para futuras vistas
       (v1.11: resolucion en lote primero, fallback por id despues) */
    if (user) {
      await Alts.touchNode(userId, { username: user.name, displayName: user.displayName });
      const missingNames = chain.members.filter(m => !m.username).map(m => m.userId);
      const chainBatch = await RDOAPI.getUsersBatch(missingNames).catch(() => ({}));
      for (const m of chain.members) {
        if (!m.username) {
          const u2 = chainBatch[Number(m.userId)]
            || await RDOAPI.getUser(m.userId).catch(() => null);
          if (u2) await Alts.touchNode(m.userId, { username: u2.name, displayName: u2.displayName });
        }
      }
      const fresh = await Alts.chain(userId);
      chain.members = fresh.members;
    }

    /* Linea base: alertas de diferencia contra el snapshot fijado.
       v1.10: si la lista de amigos es privada, el count PUBLICO la sustituye
       (baseline.friendsCount no queda a null por un 403 de la lista). */
    const friendsCountForBase = friends && friends.count != null
      ? friends.count
      : (social && social.friends != null ? social.friends : null);
    const baseDiff = baseline
      ? Baseline.diff(baseline, {
          riskScore: risk.score,
          riskLevel: risk.level,
          flaggedCount: flaggedGroups + flaggedOwners,
          altCount: chain.members.length,
          historyCount: hist45.length,
          friendsCount: friendsCountForBase,
          /* v1.13: badges PRIVADOS (403) o sin respuesta (timeout) -> null:
             la linea base no registra una caida falsa a 0 medallas. */
          badgeCount: (badgesState.private === true || badgesState.slow === true)
            ? null
            : (badges || []).length
        })
      : [];

    /* v1.5: vinculo Discord del perfil (pestaña Discord). Una sola lectura
       de storage; las colisiones (mismo Discord en otras cuentas) alimentan
       el dossier y la subvista Conexiones. */
    const discLink = await DiscordOSINT.linkFor(userId);
    const discReverse = discLink
      ? await DiscordOSINT.reverseLinks(discLink.discordId, userId)
      : [];

    /* v1.7: estado de presencia con privacidad. Nunca pinta "Jugando" sin
       confirmacion fresca; con privacidad activa muestra la actividad
       inferida por badges publicos (siguen otorgandose en el juego). */
    const presSnap = (await Store.getOne(KEYS.PRESENCE_SNAP, {})) || {};
    const presence = this.presenceState(
      presSnap[String(userId)] || null,
      badges || [],
      hist45.length ? hist45[0].last : null
    );
    /* v1.11: nombre REAL del juego para la actividad inferida: el
       awarder.id del badge (universeId) se resuelve en lote contra
       games/v1. "badge X hace 2h" pasa a decir en que juego. */
    try {
      const uniNames = await RDOAPI.getUniverseNames(
        presence.inferred.map(i => i.universeId).filter(Boolean));
      for (const i of presence.inferred) i.universeName = uniNames[i.universeId] || null;
    } catch (e) { /* degrada a badge sin nombre de juego */ }

    return {
      user: user ? Object.assign({}, user, { thumb, fullBody }) : null,
      groups: {
        all: groups,
        flaggedCount: flaggedGroups,
        flaggedDetail,
        /* v1.13: comunidades donde el rango revela admin/owner (>= 200) */
        highRoles,
        highRoleCount: groups.filter(g => g.rank != null && g.rank >= RDO.HIGH_RANK_MIN).length,
        /* v1.14: grupo principal + membresias en grupos bloqueados */
        primary: primaryGroup,
        lockedCount: groups.filter(g => g.locked).length
      },
      chain,
      history: { entries, total: hist45.length, summary: histSummary },
      encounters: encNamed,
      bloxlink: blox,
      risk,
      notes: (notes && notes[String(userId)]) || '',
      lists: listsStatus,
      ownerEdges,
      friends: friends || null,
      /* v1.13: badges con estado (private=403, slow=timeout a los 3 s):
         el panel distingue "0 medallas" de "medallas privadas/sin respuesta". */
      badges: {
        count: (badges || []).length,
        top: (badges || []).slice(0, 8).map(b => b.name),
        private: badgesState.private === true,
        slow: badgesState.slow === true
      },
      /* v1.13: huella de avatar (null si no hay dato publico) */
      avatarMeta: avatarMeta || null,
      /* v1.14: gamepasses visibles + coleccionables/limitados visibles */
      gamePasses,
      collectibles,
      /* v1.10: counts sociales publicos + juegos creados (con icono) */
      social: social || { friends: null, followers: null, followings: null },
      createdGames: games,
      /* v1.3: datos del perfil actual (insights + componente About)
         v1.15: + socialLinks (componente SocialLinks del mismo POST) */
      account: {
        createdMs: createdMs || null,
        created: createdMs ? new Date(createdMs).toISOString().slice(0, 10) : null,
        ageDays,
        joined: about && about.joinDateTime
          ? about.joinDateTime.slice(0, 10)
          : (createdMs ? new Date(createdMs).toISOString().slice(0, 10) : null),
        profileNames: about ? about.nameHistory : [],
        socialLinks: (about && Array.isArray(about.socialLinks)) ? about.socialLinks : [],
        playedTogetherUniverseId: insights ? insights.playedTogetherUniverseId : null
      },
      baseline: { pinned: !!baseline, ts: baseline ? baseline.ts : null, alerts: baseDiff },
      /* v1.5: pestaña Discord (vinculo persistente + colisiones) */
      discord: { link: discLink, reverse: discReverse },
      /* v1.7: estado de presencia (confirmado/oculto/inferido por badges) */
      presence,
      /* v1.4: estado del motor nativo + variable de intensidad para CSS */
      wasm: { status: Bridge.status, used: Bridge.lastUsed() },
      ui: { riskGlow },
      watched: true,
      /* v1.6: modo de interfaz (web/compacto) + estado de tracking del perfil */
      cfg: { webMode: !!(cfg && cfg.webMode), fullSocial: !!(cfg && cfg.fullSocial) },
      track: (() => {
        const since = (trackedMap || {})[String(userId)];
        return { tracked: since != null, since: since || null };
      })()
    };
  },

  /* v1.15: intel BAJO DEMANDA de un GRUPO: renames (rebranding) + juegos
     publicos asociados con favoritesCount. No entra en getPanelData
     (0 requests al abrir la ficha: solo al pulsar "intel"). */
  async groupIntel(groupId) {
    groupId = Number(groupId);
    const [renames, games] = await Promise.all([
      RDOAPI.getGroupNameHistory(groupId).catch(() => null),
      RDOAPI.getGroupGames(groupId).catch(() => null)
    ]);
    return { groupId, renames, games };
  },

  /* ===== v1.7/1.8: estado de presencia con PRIVACIDAD =====
     La API de Roblox devuelve Offline (tipo 0) cuando el usuario oculta su
     estado, AUNQUE ESTE JUGANDO. Por eso la UI nunca dice "Jugando" con:
     - un snapshot viejo (> PRESENCE_FRESH_MS): se degrada a "sin confirmacion
       en vivo"; y si ademas hay actividad publica reciente (badges o
       avistamiento), se muestra como ESTADO OCULTO probable (v1.8: este era
       el caso que pintaba "jugando" a usuarios con privacidad activada);
     - un Offline que sospechamos oculto: si hay badges ganados hace < 24 h
       o avistamiento hace < 15 min, el estado es OCULTO (privacidad) y se
       muestra la actividad INFERIDA por badges publicos (los badges se
       siguen otorgando aunque la presencia este oculta).
     states: 'game' | 'web' | 'studio' | 'offline' | null (sin sondeo). */
  presenceState(pres, badges, lastSighting) {
    const now = Date.now();
    const fresh = !!pres && (now - pres.ts) < RDO.PRESENCE_FRESH_MS;
    const out = {
      state: null,
      confirmed: false,
      asOf: pres ? pres.ts : null,
      placeId: pres ? (pres.placeId || null) : null,
      lastLocation: pres ? (pres.lastLocation || null) : null,
      privacySuspected: false,
      privacyReasons: [],
      lastSighting: lastSighting || null,
      inferred: []
    };
    if (pres) {
      if (pres.type === 2) out.state = 'game';
      else if (pres.type === 1) out.state = 'web';
      else if (pres.type === 3) out.state = 'studio';
      else out.state = 'offline';
      /* v1.15: el fallback via get-profiles (src:'profiles') NO cuenta como
         confirmacion: trae el TIPO sin ubicacion y no viene del sondeo
         oficial presence.roblox.com. La UI distingue confirmado de solo-tipo. */
      out.confirmed = fresh && pres.src !== 'profiles';
    }
    /* Actividad publica reciente: badges ganados (siempre visibles aunque
       la presencia este oculta). awardedAt viene en ISO de la API. */
    const inferred = [];
    for (const b of (badges || [])) {
      const at = b.awardedAt ? Date.parse(b.awardedAt) : NaN;
      if (Number.isFinite(at) && at > 0 && now - at < RDO.PRESENCE_BADGE_INFERRED_DAYS * 86400000) {
        inferred.push({ badge: b.name || 'badge', at, universeId: b.universeId || null });
      }
    }
    inferred.sort((a, b) => b.at - a.at);
    out.inferred = inferred.slice(0, 6);

    /* Evidencia de privacidad (se evalua UNA vez y se aplica a los dos
       casos: Offline "limpio" y sondeo viejo que decia EN JUEGO). */
    const badgeRecent = inferred.some(i => now - i.at < RDO.PRIVACY_BADGE_WINDOW_MS);
    const seenRecent = !!(out.lastSighting
      && (now - out.lastSighting) < RDO.PRIVACY_SIGHTING_WINDOW_MS);

    /* Caso A: presencia Offline PERO hay actividad publica reciente que la
       API no puede ver. Nunca se afirma: se marca como "estado oculto
       probable" con la evidencia al lado. */
    if (out.state === 'offline' || (!pres && out.lastSighting)) {
      if (badgeRecent) out.privacyReasons.push('badge ganado ' + relTime(inferred[0].at));
      if (seenRecent) out.privacyReasons.push('avistamiento ' + relTime(out.lastSighting));
      out.privacySuspected = badgeRecent || seenRecent;
    }

    /* Caso B (v1.8, correccion del falso "esta jugando"): el ultimo sondeo
       vio EN JUEGO pero ya esta VIEJO y hay senal de actividad publica
       reciente. Con privacidad activada la API deja de reportar el juego,
       asi que un "en juego" viejo + actividad actual = estado oculto
       probable. La UI lo pinta como OCULTO, nunca como jugando ahora. */
    if (out.state === 'game' && !fresh && (badgeRecent || seenRecent)) {
      out.privacySuspected = true;
      if (badgeRecent) out.privacyReasons.push('badge ganado ' + relTime(inferred[0].at));
      if (seenRecent) out.privacyReasons.push('avistamiento ' + relTime(out.lastSighting));
      out.privacyReasons.push('ultimo sondeo lo vio en juego ' + relTime(out.asOf)
        + ' (sin confirmacion fresca)');
    }

    /* Caso C (v1.15): VERIFICACION CRUZADA con get-profiles
       (userPresenceType). Si el sondeo oficial dice Offline o esta viejo
       y el lote de perfiles FRESCO reporta EN JUEGO, hay estado oculto por
       privacidad con evidencia DIRECTA (sin necesitar badges ni
       avistamientos). El cross-check no trae ubicacion: nunca cuenta como
       avistamiento ni genera co-presencia. */
    const xc = pres && pres.xc;
    const xcFresh = !!xc && typeof xc.type === 'number'
      && (now - xc.ts) < RDO.PRESENCE_FRESH_MS;
    out.crossChecked = xcFresh;
    if (xcFresh && xc.type === 2 && out.state !== 'game') {
      out.privacySuspected = true;
      if (!out.privacyReasons.some(r => r.indexOf('cross-check') !== -1)) {
        out.privacyReasons.push('cross-check get-profiles lo reporta EN JUEGO ' + relTime(xc.ts));
      }
    }
    /* Fuente del dato cuando el sondeo oficial fallo (v1.15: fallback a
       get-profiles sin ubicacion). La UI puede distinguirlo con out.src. */
    out.src = (pres && pres.src) || null;
    return out;
  },

  /* Escaneo de servidores de un juego: registra co-presencia de cuentas vigiladas
     y encuentros con co-jugadores (cap 50 por usuario). */
  async scanForWatched(placeId) {
    const watched = await Watch.list();
    const players = await RDOAPI.scanPlace(placeId, 3);
    const watchedSet = new Set(watched);
    const hits = players.filter(p => watchedSet.has(Number(p.userId)));
    const now = Date.now();

    for (const h of hits) {
      await History.record(h.userId, placeId, { source: 'Servidor', ts: now });
      for (const o of hits) {
        if (o.userId !== h.userId) {
          await History.recordEncounter(h.userId, o.userId, placeId, now);
          await Alts.addEdge(h.userId, o.userId, RDO.EDGE_TYPES.COPRESENCE, { placeId, ts: now });
        }
      }
      const others = players.filter(p => p.userId !== h.userId).slice(0, 50);
      for (const o of others) await History.recordEncounter(h.userId, o.userId, placeId, now);
    }
    return { players: players.length, watchedHits: hits };
  },

  /* Sondeo completo: presencia + deteccion de switches + co-presencia.
     Autoprotegido: en Modo Normal retorna sin tocar la red (la alarma
     rdo_presence se cancela, asi que esto solo aplica a llamadas manuales). */
  async pollAll() {
    if ((await getMode()) !== RDO.MODE.OSINT) return { skipped: 'normal' };
    /* v1.6: sondea watchlist (24h) + trackeados persistentes (sin expiracion) */
    const watchIds = await Watch.list();
    const trackedIds = Object.keys(await Track.list()).map(Number);
    const ids = [...new Set([...watchIds, ...trackedIds])];
    if (!ids.length) return 0;
    const prev = (await Store.getOne(KEYS.PRESENCE_SNAP, {})) || {};
    const next = await History.pollPresence(ids);
    await Alts.detectSwitches(prev, next);

    /* v1.6: auto-guardado delta en IndexedDB (solo escribe si cambio el estado) */
    try { await Track.pollDelta(prev, next); } catch (e) { /* IDB no disponible */ }

    const cfg = await Lists.cfg();
    if (cfg.copresenceEnabled) {
      const byPlace = {};
      for (const [id, p] of Object.entries(next)) {
        if (p.type === 2 && p.placeId) {
          (byPlace[p.placeId] = byPlace[p.placeId] || []).push(Number(id));
        }
      }
      for (const [placeId, group] of Object.entries(byPlace)) {
        for (let i = 0; i < group.length; i++) {
          for (let j = i + 1; j < group.length; j++) {
            await History.recordEncounter(group[i], group[j], Number(placeId), next[String(group[i])].ts);
            await Alts.addEdge(group[i], group[j], RDO.EDGE_TYPES.COPRESENCE, {
              placeId: Number(placeId),
              sondeo: true,
              ts: next[String(group[i])].ts
            });
          }
        }
      }
    }
    await Store.set({ [KEYS.PRESENCE_SNAP]: next });
    return Object.keys(next).length;
  },

  /* Direccion 4: snapshots compartibles entre moderadores. */
  async snapshotExport() {
    const all = await new Promise(res => chrome.storage.local.get(null, d => res(d || {})));
    const keepExact = [KEYS.ALTGRAPH, KEYS.NOTES, KEYS.LOCAL_LIST, KEYS.REMOTE_LIST, KEYS.CFG];
    const pick = {};
    for (const k of Object.keys(all)) {
      if (k.startsWith('rdo_hist_') || k.startsWith('rdo_enc_') || keepExact.includes(k)) {
        pick[k] = all[k];
      }
    }
    return {
      schema: RDO.SNAPSHOT_SCHEMA,
      exportedAt: new Date().toISOString(),
      ext: RDO.VERSION,
      data: pick
    };
  },

  async snapshotImport(snap) {
    if (!snap || snap.schema !== RDO.SNAPSHOT_SCHEMA || !snap.data) {
      throw new Error('Snapshot invalido (se espera schema ' + RDO.SNAPSHOT_SCHEMA + ')');
    }
    const stats = { history: 0, encounters: 0, edges: 0 };
    const patch = {};
    for (const [k, v] of Object.entries(snap.data)) {
      if (k.startsWith('rdo_hist_') && Array.isArray(v)) {
        patch[k] = mergeHistory(await Store.getOne(k, []), v);
        stats.history++;
      } else if (k.startsWith('rdo_enc_') && Array.isArray(v)) {
        patch[k] = mergeEncounters(await Store.getOne(k, []), v);
        stats.encounters++;
      } else if (k === KEYS.ALTGRAPH) {
        const cur = await Alts.load();
        cur.edges = dedupeEdges((cur.edges || []).concat(v.edges || []));
        cur.nodes = Object.assign({}, v.nodes || {}, cur.nodes || {});
        patch[KEYS.ALTGRAPH] = cur;
        stats.edges = cur.edges.length;
      } else if ([KEYS.NOTES, KEYS.LOCAL_LIST, KEYS.REMOTE_LIST].includes(k)) {
        patch[k] = Object.assign({}, v);
      } else if (k === KEYS.CFG) {
        const cur = await Store.getOne(KEYS.CFG, DEFAULT_CFG);
        patch[KEYS.CFG] = Object.assign({}, cur, v, {
          weights: Object.assign({},
            RDO.DEFAULT_WEIGHTS,
            (cur && cur.weights) || {},
            (v && v.weights) || {})
        });
      }
    }
    await Store.set(patch);
    return stats;
  },

  /* Router central de acciones. */
  async handle(action, payload = {}) {
    /* v1.2: en Modo Normal se rechazan las acciones OSINT pesadas. La
       configuracion (listas, pesos, snapshots, notas) sigue disponible. */
    if (OSINT_ACTIONS.has(action) && (await getMode()) !== RDO.MODE.OSINT) {
      return {
        ok: false,
        modeBlocked: true,
        error: 'Modo Normal activo: cambia a Detective OSINT en el boton flotante.'
      };
    }
    switch (action) {
      case 'getPanelData':
        return this.getPanelData(payload.userId);
      case 'watch':
        await Watch.add(Number(payload.userId));
        return { ok: true };
      case 'presenceNow': {
        /* v1.8: sondea watchlist + trackeados (el panel deja el perfil en
           watchlist al montarse, asi que siempre cubre al objetivo) */
        const ids = [...new Set([...(await Watch.list()), ...Object.keys(await Track.list()).map(Number)])];
        return History.pollPresence(ids);
      }
      case 'presenceUser':
        /* v1.8: sondeo puntual de UN usuario (boton "sondear" del Estado).
           Escribe el snapshot y devuelve el estado calculado para pintarlo
           sin refrescar todo el panel. */
        return History.pollPresence([Number(payload.userId)])
          .then(async map => {
            const snap = (await Store.getOne(KEYS.PRESENCE_SNAP, {})) || {};
            if (map[String(Number(payload.userId))]) {
              snap[String(Number(payload.userId))] = map[String(Number(payload.userId))];
              await Store.set({ [KEYS.PRESENCE_SNAP]: snap });
            }
            return map[String(Number(payload.userId))] || null;
          });
      case 'resolveUsername':
        return RDOAPI.usernameToId(payload.username);
      case 'addAltEdge':
        return Alts.linkManually(Number(payload.userId), payload.target, payload.note);
      case 'saveNote': {
        const notes = (await Store.getOne(KEYS.NOTES, {})) || {};
        notes[String(payload.userId)] = String(payload.note || '');
        await Store.set({ [KEYS.NOTES]: notes });
        return { ok: true };
      }
      case 'refreshLists':
        return Lists.refresh(true);
      case 'listsStatus':
        return Lists.status();
      case 'saveLocalList':
        return Lists.setLocal(payload.list);
      case 'exportGraph':
        /* v1.9: grafo de relaciones (idea BloxFinder): amigos 1 hop +
           cadena de alts local, nodos/aristas en JSON o Markdown Obsidian */
        return Graph.export(Number(payload.userId),
          payload.format === 'md' ? 'md' : 'json');
      case 'exportDossier': {
        const d = await Dossier.build(Number(payload.userId));
        const fname = payload.format === 'json'
          ? 'dossier_' + payload.userId + '.json'
          : 'dossier_' + payload.userId + '.txt';
        const content = payload.format === 'json'
          ? JSON.stringify(d.json, null, 2)
          : d.text;
        return Dossier.download(fname, content);
      }
      case 'dossierText': {
        const d = await Dossier.build(Number(payload.userId));
        return d;
      }
      case 'scanPlace':
        return this.scanForWatched(Number(payload.placeId));
      case 'exportSnapshot':
        return this.snapshotExport();
      case 'importSnapshot':
        return this.snapshotImport(payload.snapshot);
      case 'recordSighting':
        return History.record(Number(payload.userId), Number(payload.placeId), {
          source: payload.source || 'DOM',
          ts: Date.now()
        });
      case 'pinBaseline': {
        const d = await this.getPanelData(Number(payload.userId));
        const rec = await Baseline.pin(Number(payload.userId), {
          riskScore: d.risk.score,
          riskLevel: d.risk.level,
          flaggedCount: d.groups.flaggedCount,
          altCount: d.chain.members.length,
          historyCount: d.history.total,
          friendsCount: d.friends && d.friends.count != null
            ? d.friends.count
            : (d.social && d.social.friends != null ? d.social.friends : null),
          badgeCount: d.badges ? d.badges.count : null
        });
        return { ok: true, ts: rec.ts };
      }
      case 'unpinBaseline':
        return { ok: await Baseline.unpin(Number(payload.userId)) };
      case 'pollNow':
        return this.pollAll();
      /* ---- v1.5: pestaña Discord (OSINT) ---- */
      case 'discordLookup':
        return DiscordOSINT.profile(String(payload.discordId || '').trim());
      case 'discordLink':
        return DiscordOSINT.link(Number(payload.userId), payload.discordId, payload.note);
      case 'discordUnlink':
        return DiscordOSINT.unlink(Number(payload.userId));
      case 'discordConnections':
        return DiscordOSINT.connections(Number(payload.userId), payload.discordId);
      case 'discordInvites':
        return DiscordOSINT.resolveInvites(String(payload.discordId || '').trim());
      case 'discordInviteAdd':
        return DiscordOSINT.addInvite(String(payload.discordId || '').trim(), payload.code);
      case 'discordInviteRemove':
        return DiscordOSINT.removeInvite(String(payload.discordId || '').trim(), payload.code);
      case 'discordReviews':
        return DiscordOSINT.reviews(String(payload.discordId || '').trim());
      case 'discordSaveNote':
        return DiscordOSINT.saveNote(String(payload.discordId || '').trim(), payload.note);
      /* v1.7: decodificador de Snowflakes: matematica pura en local, cero
         red; disponible tambien en Modo Normal (no consulta nada). */
      case 'discordSnowflake':
        return DiscordOSINT.decode(payload.id);
      /* v1.7: pivoteo de alias (Maigret local) sobre los indices propios */
      case 'pivotScan':
        return Pivot.scan(payload.term);
      /* Config del conector Discord: disponible en ambos modos (no consulta) */
      case 'discordGetCfg':
        return DiscordOSINT.cfg();
      case 'discordSetCfg':
        return DiscordOSINT.setCfg(payload.cfg);
      /* ===== v1.6: tracking persistente + DeepScan + linea de tiempo ===== */
      case 'track':
        return Track.add(Number(payload.userId));
      case 'untrack':
        return Track.remove(Number(payload.userId), { clearEvents: payload.clearEvents !== false });
      case 'trackStatus':
        return { tracked: Object.keys(await Track.list()).map(Number) };
      case 'deepScan':
        return DeepAlts.scan(Number(payload.userId), payload.candidateId ? Number(payload.candidateId) : null);
      case 'trackTimeline':
        return Track.rebuildTimeline(Number(payload.userId));
      case 'trackEvents':
        return { events: await Track.timeline(Number(payload.userId), payload.limit) };
      /* v1.10: inventario bajo demanda (tipos clasicos en paralelo con el
         rate limiter por host; cada tipo degrada a "privado" con 403).
         v1.14: can-view-inventory PRIMERO — si el objetivo tiene el
         inventario oculto no se disparan 5 peticiones condenadas a 403. */
      case 'inventoryScan': {
        const canView = await RDOAPI.canViewInventory(Number(payload.userId)).catch(() => null);
        if (canView === false) {
          return {
            userId: Number(payload.userId),
            hidden: true,
            types: RDO.INVENTORY_ASSET_TYPES.map(t =>
              ({ type: t, private: true, count: null, sample: [] }))
          };
        }
        return {
          userId: Number(payload.userId),
          hidden: false,
          types: await Promise.all(RDO.INVENTORY_ASSET_TYPES.map(t =>
            RDOAPI.getInventoryType(Number(payload.userId), t).catch(() =>
              ({ type: t, private: null, count: null, sample: [] })))
          )
        };
      }
      /* v1.14: ¿posee el objetivo este item concreto? (verificacion manual
         del investigador: mismo item identificador raro = mismo dueno). */
      case 'itemCheck':
        return RDOAPI.checkItem(
          Number(payload.userId),
          String(payload.itemType || 'Asset'),
          Number(payload.itemId));
      /* v1.14: diagnostico de sesion del investigador (users/authenticated) */
      case 'sessionCheck':
        return RDOAPI.getSessionInfo();
      /* ===== v1.15: intel de GRUPOS y universos (bajo demanda) =====
         Todo publico y sin datos de terceros: renames de la comunidad,
         juegos publicos del grupo, favorites/media del universo y bundles
         del asset. Bajo demanda: no suma requests a getPanelData. */
      case 'groupIntel':
        return this.groupIntel(Number(payload.groupId));
      case 'gameIntel':
        return {
          universeId: Number(payload.universeId),
          favorites: await RDOAPI.getGameFavoritesCount(Number(payload.universeId)).catch(() => null),
          media: await RDOAPI.getGameMedia(Number(payload.universeId)).catch(() => null)
        };
      case 'assetBundles':
        return RDOAPI.getAssetBundles(Number(payload.assetId));
      /* ===== v1.16: card de medallas paginada (sin freeze ni RAM) =====
         Tanda por cursor: el panel pide la primera pagina y va pidiendo
         la siguiente al llegar al final del scroll (IntersectionObserver).
         La lista completa NUNCA vive de golpe en el content script. */
      case 'badgesLoad':
        return RDOAPI.badgesPage(Number(payload.userId), payload.cursor || null);
      /* ===== v1.16: Discord SOLO REVISAR (lectura pura, sin vincular) ===== */
      case 'discordReview':
        return DiscordOSINT.review(String(payload.discordId || '').trim());
      /* ===== v1.16: correccion del grafo de alts =====
         removeAltEdge: quita UNA arista concreta (par + tipo).
         purgeWeakEdges: limpia las aristas debiles del DeepScan que tocan
         al objetivo (falsos positivos anteriores guardados en el grafo).
         deepDismiss: declara un candidato como falso positivo y deja de
         cruzarlo en futuros escaneos. */
      case 'removeAltEdge':
        return { ok: await Alts.removeEdge(Number(payload.userId), Number(payload.other), String(payload.type || '')) };
      case 'purgeWeakEdges':
        return Alts.purgeWeak(Number(payload.userId));
      case 'deepDismiss':
        return DeepAlts.dismiss(Number(payload.candidateId), payload.note);
      case 'deepDismissed':
        return DeepAlts.dismissedList();
      /* ===== v1.11: minimizacion de terceros (amigos) + auditoria =====
         friendsReveal es un acto OSINT excepcional (bloqueado en Modo
         Normal, exige consentimiento fresco y justificacion). Las demas
         acciones eticas son locales y siempre disponibles. */
      case 'friendsReveal':
        return Friends.reveal(Number(payload.userId), payload.reason);
      case 'ethicsConsent':
        return payload.grant
          ? Ethics.grant(CONSENT_KINDS.FRIENDS_FULL, payload.reason)
          : Ethics.revoke(CONSENT_KINDS.FRIENDS_FULL);
      case 'ethicsAudit':
        return {
          audit: await Ethics.auditLog(payload.limit),
          consent: await Ethics.consentState(),
          consentTtlMs: RDO.CONSENT_TTL_MS,
          purposes: REVEAL_PURPOSES,
          rules: ETHICS_RULES,
          rejected: REJECTED_ENDPOINTS.map(k => ({ api: k, reason: REJECTED_REASON[k] }))
        };
      case 'ping':
        return { pong: true, version: RDO.VERSION };
      default:
        throw new Error('Accion desconocida: ' + action);
    }
  }
};

/* --- Utilidades de merge para snapshots --- */
function mergeHistory(cur, inc) {
  const now = Date.now();
  const map = new Map();
  for (const e of (cur || [])) map.set(Number(e.placeId), Object.assign({}, e));
  for (const e of (inc || [])) {
    const k = Number(e.placeId);
    const c = map.get(k);
    if (!c) map.set(k, Object.assign({}, e));
    else {
      c.first = Math.min(c.first || 0, e.first || 0);
      c.last = Math.max(c.last || 0, e.last || 0);
      c.count = (c.count || 0) + (e.count || 1);
      c.name = c.name || e.name;
      c.universeId = c.universeId || e.universeId;
      c.sources = [...new Set([].concat(c.sources || [], e.sources || []))];
    }
  }
  return [...map.values()]
    .filter(e => e.last >= now - RDO.HISTORY_TTL_MS)
    .sort((a, b) => b.last - a.last)
    .slice(0, RDO.MAX_HISTORY_ENTRIES);
}

function mergeEncounters(cur, inc) {
  const map = new Map();
  for (const e of (cur || [])) map.set(String(e.other) + '_' + e.placeId, Object.assign({}, e));
  for (const e of (inc || [])) {
    const k = String(e.other) + '_' + e.placeId;
    const c = map.get(k);
    if (!c) map.set(k, Object.assign({}, e));
    else {
      c.ts = Math.max(c.ts, e.ts);
      c.count = Math.max(c.count || 1, e.count || 1);
    }
  }
  return [...map.values()].sort((a, b) => b.ts - a.ts).slice(0, RDO.MAX_ENCOUNTERS);
}

function dedupeEdges(edges) {
  const seen = new Set();
  const out = [];
  for (const e of edges) {
    const k = Alts.pairKey(e.a, e.b) + ':' + e.type;
    if (!seen.has(k)) { seen.add(k); out.push(e); }
  }
  return out;
}
