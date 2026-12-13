/* RBLX Detective OSINT - background/pivot.js (v1.7, NUEVO)
   Pivoteo recursivo de alias, estilo Maigret/Sherlock pero 100% LOCAL:
   cuando el moderador encuentra un nick, un ID o un fragmento de texto,
   se busca ESE MISMO termino en todos los indices que la extension ya
   acumulo en el disco, sin inventar datos ni tirar peticiones masivas:

   1. Grafo de alts (nodos: username/displayName, id exacto).
   2. Notas del moderador por cuenta Roblox.
   3. Vinculos Roblox<->Discord (discordId exacto o fragmento en la nota).
   4. Notas de Discord por snowflake.
   5. Listas vivas: trackeados, watchlist y ultimo snapshot de presencia
      (para terminos numericos).
   6. RECURSION tipo Maigret (1 hop): de cada cuenta encontrada se bajan
      sus usernames historicos publicos (username-history) y las cuentas
      vecinas de su cadena de alts, para ver si el mismo alias reaparece
      en otras identidades.

   Reglas:
   - Las consultas de red de la recursividad son las MISMAS APIs publicas
     que ya usa el panel (users + username-history), cacheadas y limitadas
     por el RateQueue a ~3 cuentas por escaneo. Nunca se enumeran sitios
     externos ni se consulta nada que no este ya en el alcance del panel.
   - Todo lo que no este en los indices locales aparece como "sin
     coincidencias", nunca como dato inventado. */

const Pivot = {
  MAX_RESULTS: 60,
  MAX_RECURSE_USERS: 3,   // cuentas de las que se baja el username-history

  async scan(term) {
    term = String(term == null ? '' : term).trim();
    if (term.length < 2) {
      return { ok: true, term, total: 0, groups: [], note: 'Termino demasiado corto (minimo 2 caracteres).' };
    }
    const t = term.toLowerCase();
    const hits = [];
    const seen = new Set();
    const push = (type, label, detail, ref, ts, extra) => {
      const key = type + ':' + String(ref);
      if (seen.has(key)) return;
      seen.add(key);
      hits.push(Object.assign({ type, label, detail, ref, ts: ts || null }, extra || {}));
    };

    /* ---------- 1) Grafo de alts ---------- */
    const graph = (await Alts.load()) || { nodes: {}, edges: [] };
    const matchedUsers = [];
    for (const [uid, node] of Object.entries(graph.nodes || {})) {
      const names = [node.username, node.displayName].filter(Boolean);
      const byId = String(uid) === t;
      if (byId || names.some(n => String(n).toLowerCase().includes(t))) {
        push('alt_node', node.username || ('id ' + uid),
          byId ? 'UserID exacto en el grafo de alts' : 'nombre en el grafo de alts',
          Number(uid), node.ts || node.updatedAt || null);
        matchedUsers.push(Number(uid));
      }
    }

    /* ---------- 2) Notas del moderador (por cuenta Roblox) ---------- */
    const notes = (await Store.getOne(KEYS.NOTES, {})) || {};
    for (const [uid, txt] of Object.entries(notes)) {
      if (txt && String(txt).toLowerCase().includes(t)) {
        push('note', 'nota de ' + uid, String(txt).slice(0, 140), Number(uid), null);
        if (!matchedUsers.includes(Number(uid)) && matchedUsers.length < 12) {
          matchedUsers.push(Number(uid));
        }
      }
    }

    /* ---------- 3) Vinculos Roblox<->Discord ---------- */
    const links = (await Store.getOne(KEYS.DISCORD_LINKS, {})) || {};
    for (const [uid, rec] of Object.entries(links)) {
      if (!rec) continue;
      const dId = String(rec.discordId || '');
      const inNote = rec.note && String(rec.note).toLowerCase().includes(t);
      if (dId.includes(t) || inNote) {
        push('discord_link', 'Discord ' + (dId || '?'),
          'vinculo con Roblox ' + uid +
          (snowflakeDate(dId) ? ' · creado ' + snowflakeDate(dId) : '') +
          (inNote ? ' · nota: ' + String(rec.note).slice(0, 80) : ''),
          Number(uid), rec.linkedAt || null, { discordId: dId || null });
      }
    }

    /* ---------- 4) Notas de Discord ---------- */
    const dnotes = (await Store.getOne(KEYS.DISCORD_NOTES, {})) || {};
    for (const [did, list] of Object.entries(dnotes)) {
      for (const n of (Array.isArray(list) ? list : [])) {
        if (n && n.text && String(n.text).toLowerCase().includes(t)) {
          push('discord_note', 'nota de Discord ' + did,
            String(n.text).slice(0, 140), did, n.ts || null, { discordId: did });
          break; // una coincidencia por snowflake basta
        }
      }
    }

    /* ---------- 5) Listas vivas (solo terminos numericos) ---------- */
    if (/^\d{3,}$/.test(t)) {
      const id = Number(t);
      const tracked = await Track.list();
      if (tracked[String(id)]) {
        push('tracked', 'id ' + id,
          'cuenta TRACKED desde ' + relTime(tracked[String(id)]), id, tracked[String(id)]);
      }
      const watch = (await Store.getOne(KEYS.WATCH, {})) || {};
      if (watch[String(id)] && watch[String(id)] > Date.now()) {
        push('watch', 'id ' + id, 'en watchlist (24 h)', id, null);
      }
      const snap = (await Store.getOne(KEYS.PRESENCE_SNAP, {})) || {};
      if (snap[String(id)]) {
        const p = snap[String(id)];
        push('presence', 'id ' + id,
          'ultima presencia registrada: tipo ' + p.type +
          (p.placeId ? ' · place ' + p.placeId : '') + ' (' + relTime(p.ts) + ')',
          id, p.ts);
      }
    }

    /* ---------- 6) Recursion tipo Maigret (1 hop, max 3 cuentas) ----------
       De las primeras cuentas encontradas: usernames historicos publicos y
       vecinos de la cadena de alts, buscando el MISMO termino. */
    const recurse = [...new Set(matchedUsers)].slice(0, this.MAX_RECURSE_USERS);
    for (const uid of recurse) {
      /* Vecinos de la cadena (grafo, sin red) */
      for (const m of (graph.edges || [])) {
        const other = Number(m.a) === uid ? Number(m.b) : (Number(m.b) === uid ? Number(m.a) : null);
        if (other == null) continue;
        const node = (graph.nodes || {})[String(other)];
        const names = [node && node.username, node && node.displayName].filter(Boolean);
        if (String(other) === t || names.some(n => String(n).toLowerCase().includes(t))) {
          push('alt_neighbor', (node && node.username) || ('id ' + other),
            'vecino de ' + uid + ' en la cadena de alts (' + (m.type || 'arista') + ')',
            other, null);
        }
      }
      /* Usernames historicos publicos (API cacheada; silencioso si falla) */
      try {
        const hist = await RDOAPI.getNameHistory(uid);
        for (const n of hist) {
          if (n.name && String(n.name).toLowerCase().includes(t)) {
            push('past_name', n.name,
              'username historico de ' + uid + ' (' + relTime(n.ts) + ')', uid, n.ts);
          }
        }
        /* Tambien los nombres previos del perfil (componente About) */
        const about = await RDOAPI.getProfileAbout(uid).catch(() => null);
        for (const n of (about && about.nameHistory) || []) {
          if (n && String(n).toLowerCase().includes(t)) {
            push('past_name', n, 'nombre previo (perfil) de ' + uid, uid, null);
          }
        }
      } catch (e) { /* sin red o sin sesion: se omite la recursion */ }
    }

    /* ---------- Respuesta agrupada ---------- */
    hits.sort((a, b) => (b.ts || 0) - (a.ts || 0));
    const capped = hits.slice(0, this.MAX_RESULTS);
    const order = ['alt_node', 'past_name', 'alt_neighbor', 'discord_link',
      'discord_note', 'note', 'tracked', 'watch', 'presence'];
    const groups = [];
    for (const type of order) {
      const list = capped.filter(h => h.type === type);
      if (!list.length) continue;
      const labels = {
        alt_node: 'Grafo de alts',
        past_name: 'Usernames historicos',
        alt_neighbor: 'Vecinos de la cadena',
        discord_link: 'Vinculos Roblox<->Discord',
        discord_note: 'Notas de Discord',
        note: 'Notas del moderador',
        tracked: 'Tracking activo',
        watch: 'Watchlist',
        presence: 'Ultima presencia'
      };
      groups.push({ type, label: labels[type] || type, items: list });
    }
    return {
      ok: true,
      term,
      total: capped.length,
      truncated: hits.length > capped.length,
      groups,
      recursed: recurse,
      scope: 'indices locales de la extension + username-history publico de hasta '
        + this.MAX_RECURSE_USERS + ' cuentas encontradas'
    };
  }
};
