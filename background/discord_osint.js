/* RBLX Detective OSINT - background/discord_osint.js (v1.5, NUEVO)
   Pestaña "Discord" del Modo Detective: visor OSINT del vinculo
   Roblox <-> Discord, sin self-bots, sin tokens de usuario de Discord
   y sin scraping de paginas internas.

   Fuentes y trazabilidad (referencias conceptuales del enfoque):
   - awesome-osint (github.com/jbarnett/awesome-osint): pautas de OSINT
     responsable; fuentes declaradas, cache y limites de datos publicos.
   - Maigret / Sherlock (busqueda de perfiles por identificador): un
     conector por fuente, respuesta normalizada y "found / not found"
     explicito en lugar de errores silenciosos.
   - nrmu9/ReBTRoblox: base de la extension (selectores/ruta del revival).

   Reglas estrictas del modulo:
   1. Solo endpoints PUBLICOS o conectores que el moderador configura.
   2. fetch con credentials:'omit': nunca se envian cookies, tokens de
      usuario de Discord ni sesiones del navegador.
   3. Todo pasa por RateQueue (350 ms por host + backoff 429/503).
   4. Cache TTL en Cache (memoria + chrome.storage.local).
   5. Ante fuente ausente, 404 o formato desconocido: aviso limpio
      ("sin fuente" / "no publico" / "formato no reconocido"), nunca un
      dato inventado.

   Conector de perfil (configurable por el moderador, ejemplo publico
   verificado: https://japi.rest/discord/v1/user/{id}): el endpoint es una
   URL con {id}; las cabeceras extra opcionales van en la config local.
   Mapeo tolerante a las formas mas comunes de respuesta:
     - objeto directo de usuario de Discord {id, username, global_name...}
     - envoltorio {data: {...}} (japi.rest) o {user: {...}}
     - avatar como URL lista (avatarURL/avatar_link) o como hash
   La fecha de creacion se calcula SIEMPRE en local desde el snowflake
   (sin consultas) y se muestra junto a la de la fuente si existe. */

const DiscordOSINT = {
  DEFAULT_CFG: {
    userEndpoint: '',      // URL con {id}; vacio = sin fuente propia
    userHeaders: {},       // cabeceras extra {Nombre: valor}
    reviewsEndpoint: '',   // URL con {id}; vacio = sin fuente de resenas
    reviewsHeaders: {},
    /* v1.16: opt-in de la fuente PUBLICA (japi.rest) cuando no hay
       conector propio. OFF por defecto: consultar un tercero exige
       consentimiento explicito del moderador, aunque sea publico. */
    usePublicConnector: false
  },

  /* ---------- Configuracion (guardada solo en chrome.storage.local) ---------- */

  async cfg() {
    const cur = (await Store.getOne(KEYS.DISCORD_CFG, null)) || {};
    return Object.assign({}, this.DEFAULT_CFG, cur, {
      userHeaders: Object.assign({}, cur.userHeaders || {}),
      reviewsHeaders: Object.assign({}, cur.reviewsHeaders || {})
    });
  },

  async setCfg(patch) {
    const p = patch || {};
    const clean = {};
    for (const field of ['userEndpoint', 'reviewsEndpoint']) {
      const v = String(p[field] == null ? '' : p[field]).trim();
      if (v && !/^https?:\/\//i.test(v)) {
        throw new Error('El endpoint debe empezar por http:// o https://');
      }
      clean[field] = v;
      if (v) new URL(v); // lanza si la URL es invalida
    }
    clean.userHeaders = this.sanitizeHeaders(p.userHeaders);
    clean.reviewsHeaders = this.sanitizeHeaders(p.reviewsHeaders);
    /* v1.16: opt-in booleano de la fuente publica */
    clean.usePublicConnector = p.usePublicConnector === true;
    const next = Object.assign({}, this.DEFAULT_CFG, clean);
    await Store.set({ [KEYS.DISCORD_CFG]: next });
    return { ok: true, cfg: next };
  },

  sanitizeHeaders(h) {
    const out = {};
    if (!h || typeof h !== 'object') return out;
    let n = 0;
    for (const [k, v] of Object.entries(h)) {
      const name = String(k).trim();
      const value = String(v == null ? '' : v).trim();
      if (!name || !value || n >= 8) continue;
      if (!/^[A-Za-z0-9-]+$/.test(name)) continue; // nombre de cabecera valido
      out[name] = value;
      n++;
    }
    return out;
  },

  /* ---------- v1.7: decodificador de Snowflakes (solo local, cero red) ----------
   Herramienta del toolkit OSINT adaptada al panel: pega CUALQUIER ID de
   Discord (usuario, guild, mensaje, canal) y obtiene al instante la fecha
   exacta de creacion (al milisegundo) mas el worker/proceso/incremento
   interno. Es matematica pura: (id >> 22) + epoch de Discord. */
  decode(id) {
    const d = snowflakeDecode(id);
    return Object.assign({ ok: true }, d, d.valid ? {} : {
      hint: d.reason === 'futuro'
        ? 'El ID decodifica a una fecha futura: no es un snowflake real.'
        : 'Se esperan 16-21 digitos (snowflake de Discord).'
    });
  },

  /* ---------- Validacion de snowflake (solo local) ---------- */

  isValidSnowflake(id) {
    if (!/^\d{16,21}$/.test(String(id || ''))) return false;
    try {
      const n = BigInt(id);
      if (n <= 0n) return false;
      const ms = (n >> 22n) + BigInt(RDO.DISCORD_EPOCH);
      return ms <= BigInt(Date.now() + 86400000); // no admite fechas futuras
    } catch (e) {
      return false;
    }
  },

  /* ---------- Conector de perfil (fuente configurada) ---------- */

  async fetchUser(discordId) {
    const cfg = await this.cfg();
    /* v1.16: sin conector propio, se permite la fuente publica SOLO si el
       moderador la activo (usePublicConnector). La URL es la misma
       plantilla {id} y pasa por el mismo Queue/Cache que cualquier fuente. */
    const template = cfg.userEndpoint
      || (cfg.usePublicConnector ? RDO.DISCORD_PUBLIC_PROFILE_API : '');
    if (!template) return { found: false, reason: 'sin_fuente' };

    const url = template.replace('{id}', encodeURIComponent(discordId));
    const isPublic = !cfg.userEndpoint; // v1.16: marca de trazabilidad
    let host;
    try { host = new URL(url).host; } catch (e) {
      return { found: false, reason: 'endpoint_invalido' };
    }
    const res = await Queue.enqueue(host, () => fetch(url, {
      credentials: 'omit',           // regla 2: sin cookies ni sesiones
      headers: Object.assign({}, cfg.userHeaders)
    }));
    if (res.status === 404) return { found: false, reason: 'no_publico', source: host };
    if (!res.ok) return { found: false, reason: 'error', status: res.status, source: host };

    let j = null;
    try { j = await res.json(); } catch (e) {
      return { found: false, reason: 'formato', source: host };
    }
    if (!j || typeof j !== 'object') return { found: false, reason: 'formato', source: host };

    /* Desenvuelve las formas tipicas: {user:{...}} y {data:{...}} (japi.rest) */
    let u = j;
    if (u.user && typeof u.user === 'object' && !Array.isArray(u.user) && (u.user.id || u.user.username)) u = u.user;
    else if (u.data && typeof u.data === 'object' && !Array.isArray(u.data) && (u.data.id || u.data.username)) u = u.data;

    const firstStr = (...vals) => {
      for (const v of vals) if (typeof v === 'string' && v.trim()) return v.trim();
      return null;
    };
    const username = firstStr(u.username, u.name, u.tag, j.username, j.name);
    const hasId = (typeof u.id === 'string' && u.id) || (typeof j.id === 'string' && j.id);
    if (!username && !hasId) return { found: false, reason: 'formato', source: host };

    /* Avatar: URL directa, o hash -> CDN publico (gif si es animado a_...) */
    let avatarUrl = firstStr(u.avatarURL, u.avatar_url, u.avatar_link, j.avatarURL, j.avatar_url, j.avatar_link);
    const avatarHash = firstStr(u.avatar, j.avatar);
    if (!avatarUrl && avatarHash && /^[a-zA-Z0-9_-]+$/.test(avatarHash)) {
      avatarUrl = 'https://cdn.discordapp.com/avatars/' + encodeURIComponent(discordId) + '/'
        + encodeURIComponent(avatarHash) + (avatarHash.startsWith('a_') ? '.gif' : '.png') + '?size=64';
    }
    if (!avatarUrl) avatarUrl = firstStr(u.defaultAvatarURL, u.default_avatar_url) || null;

    /* Fecha de creacion: de la fuente si la trae; si no, del snowflake */
    let createdAt = null;
    let createdAtSource = null;
    if (Number.isFinite(Number(u.createdTimestamp)) && Number(u.createdTimestamp) > 0) {
      createdAt = new Date(Number(u.createdTimestamp)).toISOString().slice(0, 10);
      createdAtSource = 'fuente';
    } else if (typeof u.createdAt === 'string' && u.createdAt) {
      createdAt = u.createdAt.slice(0, 10);
      createdAtSource = 'fuente';
    }
    const createdAtLocal = snowflakeDate(discordId);
    if (!createdAt) { createdAt = createdAtLocal; createdAtSource = createdAtLocal ? 'snowflake' : null; }

    return {
      found: true,
      source: host,
      sourceKind: isPublic ? 'publica (opt-in)' : 'conector propio',
      id: discordId,
      username,
      globalName: firstStr(u.global_name, u.globalName, u.display_name, j.global_name, j.display_name),
      discriminator: (typeof u.discriminator === 'string' && u.discriminator !== '0') ? u.discriminator : null,
      avatarUrl,
      bio: firstStr(u.bio, j.bio),
      bot: u.bot === true || j.bot === true,
      createdAt,
      createdAtSource,
      createdAtLocal
    };
  },

  /* Subvista "Perfil": datos del ID + fuente si existe. Nunca lanza. */
  async profile(discordId) {
    discordId = String(discordId || '').trim();
    if (!this.isValidSnowflake(discordId)) {
      return { ok: true, valid: false, found: false, reason: 'id_invalido' };
    }
    let user;
    try {
      user = await this.fetchUser(discordId);
    } catch (e) {
      user = { found: false, reason: 'error', status: String((e && e.message) || e) };
    }
    return Object.assign({ ok: true, valid: true, createdAtLocal: snowflakeDate(discordId) }, user);
  },

  /* ===== v1.16: SOLO REVISAR (lecture pura, cero escritura) =====
     El moderador pega un Discord ID y obtiene TODO lo revisable de una
     vez (local + fuentes) SIN vincular nada al dossier ni al grafo:
     - decode del snowflake: fecha exacta de creacion al milisegundo.
     - perfil via conector (propio o publico opt-in) si lo hay.
     - vinculos EXISTENTES de ese Discord con cuentas Roblox (lectura).
     - invitaciones y notas locales guardadas para ese ID (lectura).
     Explicitamente: no se escribe DISCORD_LINKS, no se crean aristas,
     no se toca el dossier. Vincular sigue siendo un acto aparte
     (boton Vincular o el sandbox). Nunca lanza. */
  async review(discordId) {
    discordId = String(discordId || '').trim();
    if (!this.isValidSnowflake(discordId)) {
      return { ok: true, mode: 'review', valid: false,
        hint: 'Se esperan 16-21 digitos (snowflake de Discord).' };
    }
    const dec = snowflakeDecode(discordId);
    const [user, linksMap, invitesMap, notesMap] = await Promise.all([
      this.fetchUser(discordId).catch(e => ({ found: false, reason: 'error', status: String((e && e.message) || e) })),
      Store.getOne(KEYS.DISCORD_LINKS, {}),
      Store.getOne(KEYS.DISCORD_INVITES, {}),
      Store.getOne(KEYS.DISCORD_NOTES, {})
    ]);
    /* Cuentas Roblox YA ligadas a este Discord (lectura, sin tocar) */
    const linkedRoblox = [];
    for (const [rid, rec] of Object.entries(linksMap || {})) {
      if (rec && rec.discordId === discordId) {
        const u = await RDOAPI.getUser(Number(rid)).catch(() => null);
        linkedRoblox.push({ userId: Number(rid), username: u ? u.name : null, linkedAt: rec.linkedAt || null });
      }
    }
    return {
      ok: true,
      mode: 'review',
      valid: true,
      write: false,
      id: discordId,
      decode: dec,
      user,
      linkedRoblox,
      invites: (Array.isArray(invitesMap && invitesMap[discordId]) ? invitesMap[discordId] : []).slice(-12),
      notes: (Array.isArray(notesMap && notesMap[discordId]) ? notesMap[discordId] : []).slice(-5),
      note: 'SOLO REVISION: nada se guardo ni se vinculo. Para crear el conector usa "Sandbox" o "Vincular".'
    };
  },

  /* ---------- API publica de invitaciones (sin autenticacion) ---------- */

  async fetchInvite(code) {
    code = String(code || '').trim();
    const cacheKey = 'disc_i_' + code.toLowerCase();
    const hit = await Cache.get(cacheKey);
    if (hit) return hit;

    const url = RDO.DISCORD_INVITES_API.replace('{code}', encodeURIComponent(code));
    const out = await (async () => {
      try {
        const res = await Queue.enqueue('discord.com', () => fetch(url, { credentials: 'omit' }));
        if (res.status === 404) return { code, ok: false, reason: 'invalida' };
        if (!res.ok) return { code, ok: false, reason: 'error', status: res.status };
        const j = await res.json();
        if (!j || typeof j !== 'object') return { code, ok: false, reason: 'formato' };
        if (j.type === 1) return { code, ok: false, reason: 'grupo_privado' }; // DM grupal, no guild
        const g = (j.guild && typeof j.guild === 'object') ? j.guild : null;
        if (!g || !g.id) return { code, ok: false, reason: 'sin_guild_publica' };
        return {
          code,
          ok: true,
          invite: code,
          vanity: (typeof g.vanity_url_code === 'string' && g.vanity_url_code) || null,
          guildId: String(g.id),
          name: typeof g.name === 'string' ? g.name : null,
          description: typeof g.description === 'string' && g.description ? g.description : null,
          memberCount: Number.isFinite(Number(j.approximate_member_count)) ? Number(j.approximate_member_count) : null,
          onlineCount: Number.isFinite(Number(j.approximate_presence_count)) ? Number(j.approximate_presence_count) : null,
          iconUrl: (typeof g.icon === 'string' && g.icon)
            ? 'https://cdn.discordapp.com/icons/' + g.id + '/' + g.icon + (g.icon.startsWith('a_') ? '.gif' : '.png') + '?size=64'
            : null,
          channel: (j.channel && typeof j.channel.name === 'string') ? j.channel.name : null,
          expiresAt: typeof j.expires_at === 'string' && j.expires_at ? j.expires_at.slice(0, 10) : null
        };
      } catch (e) {
        return { code, ok: false, reason: 'error', status: String((e && e.message) || e) };
      }
    })();

    await Cache.set(cacheKey, out, RDO.CACHE_TTL_MS.discordInvite);
    return out;
  },

  /* ---------- Codigos de invitacion conocidos (por Discord ID) ---------- */

  async invitesOf(discordId) {
    const map = (await Store.getOne(KEYS.DISCORD_INVITES, {})) || {};
    const list = map[discordId];
    return Array.isArray(list) ? list.slice(0, 12) : [];
  },

  normalizeInviteCode(raw) {
    const s = String(raw || '').trim();
    if (!s) return null;
    const m = s.match(/(?:discord\.gg|discord\.com\/invite|discordapp\.com\/invite)\/([A-Za-z0-9_-]+)/);
    return m ? m[1] : (/^[A-Za-z0-9_-]{2,64}$/.test(s) ? s : null);
  },

  async addInvite(discordId, raw) {
    const code = this.normalizeInviteCode(raw);
    if (!code) throw new Error('Codigo de invitacion no valido (se acepta codigo, vanity o URL)');
    await Store.update(KEYS.DISCORD_INVITES, map => {
      map = map || {};
      const list = Array.isArray(map[discordId]) ? map[discordId] : [];
      if (!list.some(c => c.toLowerCase() === code.toLowerCase())) list.push(code);
      map[discordId] = list.slice(-12);
      return map;
    }, {});
    return { ok: true, codes: await this.invitesOf(discordId) };
  },

  async removeInvite(discordId, raw) {
    const code = String(raw || '').trim().toLowerCase();
    await Store.update(KEYS.DISCORD_INVITES, map => {
      map = map || {};
      const list = (Array.isArray(map[discordId]) ? map[discordId] : [])
        .filter(c => c.toLowerCase() !== code);
      if (list.length) map[discordId] = list;
      else delete map[discordId];
      return map;
    }, {});
    return { ok: true, codes: await this.invitesOf(discordId) };
  },

  /* Subvista "Servidores": resuelve cada codigo conocido contra la API
     publica; un servidor privado o sin invitacion valida simplemente no
     aparece (o muestra su aviso), nunca se intenta extraer nada oculto. */
  async resolveInvites(discordId) {
    const codes = await this.invitesOf(discordId);
    const cards = [];
    for (const c of codes) cards.push(await this.fetchInvite(c));
    return { ok: true, codes, cards };
  },

  /* ---------- Vinculo persistente Roblox <-> Discord ---------- */

  async linkFor(robloxUserId) {
    const map = (await Store.getOne(KEYS.DISCORD_LINKS, {})) || {};
    const rec = map[String(Number(robloxUserId))];
    return rec && rec.discordId ? rec : null;
  },

  /* Todas las cuentas Roblox ligadas a un mismo Discord ID (senal de alt). */
  async reverseLinks(discordId, excludeUserId) {
    const map = (await Store.getOne(KEYS.DISCORD_LINKS, {})) || {};
    return Object.entries(map)
      .filter(([rid, rec]) =>
        rec && rec.discordId === discordId && Number(rid) !== Number(excludeUserId || 0))
      .map(([rid]) => Number(rid))
      .slice(0, 10);
  },

  /* Subvista "Conexiones": vinculo manual + mismo Discord en otras cuentas
     + mapeo Bloxlink (discord-to-roblox) por cada guild configurada. */
  async connections(robloxUserId, discordIdParam) {
    const manual = await this.linkFor(robloxUserId);
    const did = String(discordIdParam || '').trim() || (manual && manual.discordId) || null;
    if (!did || !this.isValidSnowflake(did)) {
      return { ok: true, hasDiscord: false };
    }
    const guilds = await Bloxlink.guildIds();
    const blox = [];
    for (const g of guilds.slice(0, 8)) {
      const r = await Bloxlink.lookupDiscord(g, did).catch(() => ({ ok: false, status: 'error' }));
      blox.push({
        guildId: g,
        ok: !!r.ok,
        robloxId: (r.ok && (r.robloxId != null)) ? String(r.robloxId) : null
      });
    }
    const reverse = await this.reverseLinks(did, robloxUserId);
    const reverseNamed = [];
    for (const rid of reverse) {
      const u = await RDOAPI.getUser(rid).catch(() => null);
      reverseNamed.push({ userId: rid, username: u ? u.name : null });
    }
    return {
      ok: true,
      hasDiscord: true,
      discordId: did,
      createdAt: snowflakeDate(did),
      manual,
      bloxlink: blox,
      reverse: reverseNamed
    };
  },

  /* "Buscar y vincular": guarda el vinculo en chrome.storage.local y, si el
     mismo Discord ya estaba ligado a OTRAS cuentas Roblox, crea aristas
     DISCORD en el grafo de alts (fuente: mismo Discord compartido). */
  async link(robloxUserId, discordId, note) {
    discordId = String(discordId || '').trim();
    if (!this.isValidSnowflake(discordId)) {
      throw new Error('Discord ID invalido: se esperan 16-21 digitos de snowflake');
    }
    const collisions = await this.reverseLinks(discordId, robloxUserId);
    const rec = {
      discordId,
      linkedAt: Date.now(),
      source: 'manual',
      note: (note && String(note).trim()) || null
    };
    await Store.update(KEYS.DISCORD_LINKS, map => {
      map = map || {};
      map[String(Number(robloxUserId))] = rec;
      return map;
    }, {});
    let edge = null;
    for (const other of collisions.slice(0, 5)) {
      edge = await Alts.addEdge(robloxUserId, other, RDO.EDGE_TYPES.DISCORD, {
        discordId,
        fuente: 'mismo Discord vinculado a varias cuentas',
        ts: Date.now()
      });
    }
    const collisionNames = [];
    for (const rid of collisions.slice(0, 5)) {
      const u = await RDOAPI.getUser(rid).catch(() => null);
      collisionNames.push({ userId: rid, username: u ? u.name : null });
    }
    return {
      ok: true,
      discordId,
      createdAt: snowflakeDate(discordId),
      already: false,
      collisions: collisionNames,
      edge: !!edge
    };
  },

  async unlink(robloxUserId) {
    await Store.update(KEYS.DISCORD_LINKS, map => {
      map = map || {};
      delete map[String(Number(robloxUserId))];
      return map;
    }, {});
    return { ok: true };
  },

  /* ---------- Subvista "Reseñas": fuente externa + notas locales ---------- */

  async fetchReviews(discordId) {
    const cfg = await this.cfg();
    if (!cfg.reviewsEndpoint) {
      return { available: false, reason: 'sin_fuente', source: null, reviews: null };
    }
    const url = cfg.reviewsEndpoint.replace('{id}', encodeURIComponent(discordId));
    let host;
    try { host = new URL(url).host; } catch (e) {
      return { available: false, reason: 'endpoint_invalido', source: null, reviews: null };
    }
    const cacheKey = 'disc_r_' + discordId;
    const hit = await Cache.get(cacheKey);
    if (hit) return hit;

    const out = await (async () => {
      try {
        const res = await Queue.enqueue(host, () => fetch(url, {
          credentials: 'omit',
          headers: Object.assign({}, cfg.reviewsHeaders)
        }));
        if (res.status === 404) return { available: true, reason: 'sin_datos', source: host, reviews: [] };
        if (!res.ok) return { available: true, reason: 'error', status: res.status, source: host, reviews: null };
        const j = await res.json();
        const list = Array.isArray(j) ? j
          : (Array.isArray(j && j.reviews) ? j.reviews
          : (Array.isArray(j && j.data) ? j.data : null));
        if (!list) return { available: true, reason: 'formato', source: host, reviews: null };
        const reviews = list.slice(0, 20).map(r => {
          if (!r || typeof r !== 'object') return null;
          return {
            author: (typeof r.author === 'string' && r.author)
              || (typeof r.user === 'string' && r.user) || null,
            rating: Number.isFinite(Number(r.rating)) ? Number(r.rating) : null,
            comment: (typeof r.comment === 'string' && r.comment)
              || (typeof r.text === 'string' && r.text)
              || (typeof r.body === 'string' && r.body) || null,
            ts: (typeof r.ts === 'number' && r.ts)
              || (typeof r.created === 'number' && r.created)
              || (typeof r.date === 'string' && Date.parse(r.date) || null) || null
          };
        }).filter(Boolean);
        return { available: true, reason: 'ok', source: host, reviews };
      } catch (e) {
        return { available: true, reason: 'error', status: String((e && e.message) || e), source: host, reviews: null };
      }
    })();

    if (out.reason === 'ok') await Cache.set(cacheKey, out, RDO.CACHE_TTL_MS.discordReviews);
    return out;
  },

  async notesOf(discordId) {
    const map = (await Store.getOne(KEYS.DISCORD_NOTES, {})) || {};
    const list = map[discordId];
    return Array.isArray(list) ? list.slice(-20) : [];
  },

  async saveNote(discordId, text) {
    const t = String(text == null ? '' : text).trim();
    await Store.update(KEYS.DISCORD_NOTES, map => {
      map = map || {};
      if (!t) { delete map[discordId]; return map; }
      const list = Array.isArray(map[discordId]) ? map[discordId] : [];
      list.push({ ts: Date.now(), text: t.slice(0, 500) });
      map[discordId] = list.slice(-20);
      return map;
    }, {});
    return { ok: true, local: await this.notesOf(discordId) };
  },

  async reviews(discordId) {
    discordId = String(discordId || '').trim();
    if (!discordId) return { ok: true, external: { available: false, reason: 'sin_id' }, local: [] };
    const [external, local] = await Promise.all([
      this.fetchReviews(discordId),
      this.notesOf(discordId)
    ]);
    return { ok: true, external, local };
  }
};
