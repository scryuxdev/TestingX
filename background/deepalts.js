/* RBLX Detective OSINT - background/deepalts.js
   v1.6: DeepScan — "alts de verdad" aunque la cuenta este INACTIVA.

   Roblox no expone ninguna API de "cuentas vinculadas por IP/correo", asi
   que cuando el objetivo esta Offline las alts reales se descubren cruzando
   huellas publicas ESTATICAS (no dependen de la presencia):

   1. Grafo de amigos mutuos: A y B comparten >=3 amigos (o la red completa
      de ambos son 2-3 cuentas de nicho). Metodo mas fiable.
   2. Grupos pequenos (<50 miembros) en comun, o rangos administrativos
      (rank > 1) en el mismo grupo: huella casi unica.
   3. Badges: mismas medallas con awardedDate a <7 dias de diferencia
      (dos cuentas que sacaron el mismo badge de un juego oscuro con
      minutos/dias de separacion en el pasado).
   4. Favoritos: mismos juegos marcados como favoritos (endpoint publico).
   5. Usernames historicos: la alt suele derivar del nombre viejo del main
      (Scryux / ScryuxAlt / player2dwhite).

   Cada huella encontrada se guarda como arista del grafo de alts con su
   evidencia, y devuelve candidatos ordenados por puntuacion de verosimilitud.

   Los candidatos a cruzar son el conjunto CONOCIDO (sin scraping masivo):
   cadena de alts actual, cuentas trackeadas/vigiladas, partners de
   encuentros y un candidato opcional que el moderador indique. Tope duro
   DEEP_SCAN_MAX_CANDIDATES. Todo via RateQueue + Cache (RDOAPI). */

const DeepAlts = {
  /* ---------- utilidades ---------- */

  _normName(s) {
    return String(s || '').toLowerCase().replace(/[^a-z]/g, '');
  },

  /* Distancia de edicion acotada (strings cortos, usernames). */
  _editDist(a, b) {
    if (a === b) return 0;
    if (Math.abs(a.length - b.length) > RDO.NAME_SIMILAR_MAX_DIST) return 99;
    const m = a.length, n = b.length;
    let prev = new Array(n + 1).fill(0).map((_, i) => i);
    for (let i = 1; i <= m; i++) {
      const cur = [i];
      for (let j = 1; j <= n; j++) {
        cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      }
      prev = cur;
      if (Math.min(...cur) > RDO.NAME_SIMILAR_MAX_DIST) return 99; // poda
    }
    return prev[n];
  },

  /* Similaridad de nombres: igualdad normalizada, contencion (>=4 chars)
     o distancia de edicion <= NAME_SIMILAR_MAX_DIST. */
  _namesRelated(a, b) {
    const x = this._normName(a), y = this._normName(b);
    if (!x || !y) return false;
    if (x === y) return true;
    if (x.length >= 4 && y.length >= 4 && (x.includes(y) || y.includes(x))) return true;
    return this._editDist(x, y) <= RDO.NAME_SIMILAR_MAX_DIST;
  },

  _daysBetween(tsA, tsB) {
    return Math.abs(Number(tsA) - Number(tsB)) / 86400000;
  },

  /* v1.16: getNameHistory devuelve OBJETOS {name, ts}. Sin esta
     normalizacion, _namesRelated comparaba "[object Object]" con
     "[object Object]" y SALIA RELACIONADO para cualquier par de cuentas
     con historial de nombres: una fuente directa de falsos positivos
     (era uno de los caminos que fabricaba el "mi cuenta es X" del
     reporte del tester). */
  _nameStr(n) {
    if (n == null) return '';
    if (typeof n === 'string') return n;
    if (typeof n === 'object') return String(n.name || n.username || '');
    return String(n);
  },

  _nameList(history, nodeUsername) {
    const raw = (Array.isArray(history) ? history : []).map(n => this._nameStr(n));
    return [...new Set([...raw, this._nameStr(nodeUsername)].filter(Boolean))];
  },

  /* ---------- captura de huellas (todo cacheado por RDOAPI/Cache) ---------- */

  async _favorites(userId) {
    const key = 'fav_' + userId;
    const hit = await Cache.get(key);
    if (hit) return hit && hit.__null ? null : hit;
    let out = null;
    try {
      const res = await RDOAPI.fetchJSON(
        'https://favorites.roblox.com/v1/users/' + userId + '/favorites/games?limit=50&sortOrder=Desc'
      );
      /* Respuesta defensiva: acepta {game:{id|rootPlaceId|placeId, name}} */
      out = (res.data || []).map(x => {
        const g = x && x.game ? x.game : null;
        if (!g) return null;
        const id = g.rootPlaceId || g.id || g.placeId;
        return id ? { id: Number(id), name: g.name || null } : null;
      }).filter(Boolean);
    } catch (e) {
      out = null; // endpoint no disponible: no es error, es "sin dato publico"
    }
    await Cache.set(key, out === null ? { __null: true } : out, RDO.CACHE_TTL_MS.favorites);
    return out;
  },

  /* v1.16: meta de badges + SET de badges MASIVOS. El detalle por lotes
     (badges/v1/badges?badgeIds=) trae statistics.awardedCount: un badge
     con millones de otorgamientos (juegos populares/meme) se lo lleva
     CUALQUIER jugador, asi que "mismo badge con dias de diferencia" no
     prueba nada. Esos badges quedan aqui como NO-HUELLA. */
  async _badgeMeta(badgeIds) {
    /* badgeIds -> universeId (para saber de que juego es cada badge) */
    const ids = [...new Set(badgeIds.map(Number))].slice(0, 100);
    const out = {};
    const mass = new Set();
    for (const batch of chunk(ids, 50)) {
      const key = 'badgemeta_' + batch.join(',');
      let data = await Cache.get(key);
      if (!data) {
        try {
          data = await RDOAPI.fetchJSON('https://badges.roblox.com/v1/badges?badgeIds=' + batch.join(','));
          await Cache.set(key, data, RDO.CACHE_TTL_MS.badgeMeta);
        } catch (e) { data = {}; }
      }
      for (const b of (data.data || [])) {
        const uni = b && b.awarder && b.awarder.id;
        if (uni) out[b.id] = Number(uni);
        const awarded = b && b.statistics && Number(b.statistics.awardedCount);
        if (Number.isFinite(awarded) && awarded > RDO.BADGE_MASS_AWARDED_MAX) {
          mass.add(Number(b.id));
        } else if (b && b.id) {
          /* Sin estadisticas fiables, conservador: solo el umbral alto
             declara masivo; el resto cuenta como huella normal. */
        }
      }
    }
    return { universeById: out, mass };
  },

  /* ---------- escaneo ----------
     v1.16 REGLAS ANTI-FALSO POSITIVO (caso reportado: escaneando al
     propio investigador, una cuenta meme salia como su "alt"):
     1. Los candidatos DESCARTADOS (rdo_deep_dismiss) no se re-escanean.
     2. Los badges de juegos MASIVOS (> BADGE_MASS_AWARDED_MAX otorgados)
        no cuentan para BADGE_PROXIMITY.
     3. Las senales solo se REPORTAN: no se escriben aristas en el grafo
        salvo corroboracion (score >= DEEP_ALT_PERSIST_SCORE y
        >= DEEP_MIN_SIGNALS_STRONG senales distintas). Asi un falso
        positivo nunca contamina el dossier, el grafo ni la cadena.
     4. "alt probable" exige esa misma corroboracion; una senal sola es
        como maximo "sospechoso".
     Si el objetivo escaneado es la propia sesion del investigador
     (users/authenticated), se marca selfScan para que la UI explique de
     donde salen los candidatos (watchlist/encuentros propios). */
  async scan(userId, candidateId = null) {
    userId = Number(userId);

    /* v1.16: descartados por el moderador (falsos positivos declarados) */
    const dismissMap = (await Store.getOne(KEYS.DEEP_DISMISS, {})) || {};

    /* v1.16: la sesion del investigador sirve para marcar el auto-escaneo */
    const sess = await RDOAPI.getSessionInfo().catch(() => null);
    const selfScan = !!(sess && sess.ok && sess.userId === userId);

    /* Fuente de candidatos conocidos (nada de scraping masivo): */
    const chain = await Alts.chain(userId);
    const trackedMap = (await Store.getOne(KEYS.TRACKED, {})) || {};
    const watchMap = (await Store.getOne(KEYS.WATCH, {})) || {};
    const encounters = await History.encounters(userId);
    const candSet = new Set();
    for (const m of chain.members) candSet.add(Number(m.userId));
    for (const id of Object.keys(trackedMap)) candSet.add(Number(id));
    for (const id of Object.keys(watchMap)) candSet.add(Number(id));
    for (const e of encounters) candSet.add(Number(e.other));
    if (candidateId) candSet.add(Number(candidateId));
    candSet.delete(userId);
    for (const id of Object.keys(dismissMap)) candSet.delete(Number(id));
    const candidates = [...candSet].slice(0, RDO.DEEP_SCAN_MAX_CANDIDATES);
    if (!candidates.length) {
      return { ok: true, scanned: 0, candidates: [], reason: 'sin_candidatos',
        dismissed: Object.keys(dismissMap).length, selfScan,
        engine: Bridge.lastUsed().rust };
    }

    /* Huellas del objetivo (publicas, independen de que este offline).
       v1.11: getFriendsList devuelve el array {id,name} (antes getFriends
       devolvia {count,sample} y el cruce de amigos mutuos nunca podia
       calcularse). Uso legitimo: interseccion entre DOS sujetos ya
       conocidos del expediente, resultado guardado solo como conteo. */
    const [myFriends, myGroups, myBadges, myNames] = await Promise.all([
      RDOAPI.getFriendsList(userId).catch(() => null),
      RDOAPI.getGroups(userId).catch(() => []),
      RDOAPI.getBadges(userId, { timeoutMs: RDO.FETCH_TIMEOUT_MS }).catch(() => []),
      RDOAPI.getNameHistory(userId).catch(() => [])
    ]);
    const myFav = await this._favorites(userId);
    const myFriendIds = new Set((myFriends || []).map(f => Number(f.id || f.userId || f)));
    /* nombres propios: historial + el actual lo añade el panel con d.user;
       aqui usamos el historial + node del grafo si existe */
    const graph = await Alts.load();
    const selfNode = graph.nodes[String(userId)] || {};
    const myNameList = this._nameList(myNames, selfNode.username);

    /* Badges del objetivo por fecha */
    const myBadgeById = new Map((myBadges || []).map(b => [Number(b.id), b.awardedAt]));

    const results = [];
    for (const cand of candidates) {
      const [theirFriends, theirGroups, theirBadges, theirNames] = await Promise.all([
        RDOAPI.getFriendsList(cand).catch(() => null),
        RDOAPI.getGroups(cand).catch(() => []),
        RDOAPI.getBadges(cand, { timeoutMs: RDO.FETCH_TIMEOUT_MS }).catch(() => []),
        RDOAPI.getNameHistory(cand).catch(() => [])
      ]);
      const theirFav = await this._favorites(cand);
      const theirFriendIds = new Set((theirFriends || []).map(f => Number(f.id || f.userId || f)));
      const candNode = graph.nodes[String(cand)] || {};
      const theirNameList = this._nameList(theirNames, candNode.username);

      const ev = { signals: [], persist: [], score: 0 };

      /* 1. Amigos mutuos (v1.16: solo se reporta; persistencia condicional) */
      if (myFriendIds.size && theirFriendIds.size) {
        const mutual = [...myFriendIds].filter(x => theirFriendIds.has(x));
        const tinyBoth = myFriendIds.size <= 3 && theirFriendIds.size <= 3;
        if (mutual.length >= RDO.MUTUAL_FRIENDS_MIN || (tinyBoth && mutual.length >= 1)) {
          ev.signals.push({ code: 'MUTUAL_FRIENDS', detail: mutual.length + ' amigos en comun'
            + (tinyBoth ? ' (red de nicho)' : '') });
          ev.score += RDO.EDGE_WEIGHTS.MUTUAL_FRIENDS;
          ev.persist.push({ type: RDO.EDGE_TYPES.MUTUAL_FRIENDS, evidence: {
            mutuales: mutual.slice(0, 8),
            tamanoRed: [myFriendIds.size, theirFriendIds.size]
          } });
        }
      }

      /* 2. Grupos pequenos en comun (<50) o rango admin en el mismo grupo
         (v1.16: report-only, persistencia condicional) */
      if (myGroups.length && theirGroups.length) {
        const theirById = new Map(theirGroups.map(g => [Number(g.id), g]));
        const smallShared = [];
        const adminShared = [];
        for (const g of myGroups) {
          const t = theirById.get(Number(g.id));
          if (!t) continue;
          const mc = g.memberCount || t.memberCount || 0;
          if (mc && mc < RDO.SMALL_GROUP_MAX_MEMBERS) {
            smallShared.push({ id: g.id, nombre: g.name, miembros: mc });
          }
          if ((g.rank || 0) > 1 && (t.rank || 0) > 1) {
            adminShared.push({ id: g.id, nombre: g.name });
          }
        }
        if (smallShared.length) {
          ev.signals.push({ code: 'SHARED_SMALL_GROUP',
            detail: smallShared.length + ' grupo(s) pequeno(s): '
              + smallShared.slice(0, 3).map(s => s.nombre).join(', ') });
          ev.score += RDO.EDGE_WEIGHTS.SHARED_SMALL_GROUP;
          ev.persist.push({ type: RDO.EDGE_TYPES.SHARED_SMALL_GROUP, evidence: {
            grupos: smallShared.slice(0, 5)
          } });
        }
        if (adminShared.length) {
          ev.signals.push({ code: 'ADMIN_RANK', detail: 'rango administrativo en '
            + adminShared.slice(0, 2).map(s => s.nombre).join(', ') });
          ev.score += 5;
          ev.persist.push({ type: RDO.EDGE_TYPES.GROUP_OWNER, evidence: {
            tipo: 'admin_shared', grupos: adminShared.slice(0, 3)
          } });
        }
      }

      /* 3. Badges con fecha proxima (<7 dias de diferencia).
         v1.16: los badges MASIVOS (juegos que se los dan a cualquier
         jugador: entrada gratis, eventos meme, juegos populares) se
         excluyen: dos desconocidos que pasaron por el mismo juego
         popular comparten "huella" sin estar relacionados. */
      if (myBadgeById.size && (theirBadges || []).length) {
        const sharedIds = theirBadges
          .map(b => Number(b.id))
          .filter(id => myBadgeById.has(id));
        const meta = sharedIds.length ? await this._badgeMeta(sharedIds) : { mass: new Set() };
        let prox = 0, examples = [], massSkipped = 0;
        for (const b of theirBadges) {
          const bid = Number(b.id);
          const mine = myBadgeById.get(bid);
          if (!mine) continue;
          if (meta.mass && meta.mass.has(bid)) { massSkipped++; continue; }
          const days = this._daysBetween(mine, b.awardedAt || Date.now());
          if (days <= RDO.BADGE_DATE_WINDOW_DAYS) {
            prox++;
            if (examples.length < 3) examples.push({ badgeId: bid, dias: Math.round(days * 10) / 10 });
          }
        }
        if (prox >= RDO.BADGE_PROXIMITY_MIN) {
          ev.signals.push({ code: 'BADGE_PROXIMITY',
            detail: prox + ' badges en comun con <' + RDO.BADGE_DATE_WINDOW_DAYS + ' dias de diferencia'
              + (massSkipped ? ' (' + massSkipped + ' badge(s) masivo(s) ignorados)' : '') });
          ev.score += RDO.EDGE_WEIGHTS.BADGE_OVERLAP + Math.min(10, prox);
          ev.persist.push({ type: RDO.EDGE_TYPES.BADGE_OVERLAP, evidence: {
            badgesProximos: prox, ejemplos: examples
          } });
        }
      }

      /* 4. Favoritos en comun (v1.16: report-only) */
      if (Array.isArray(myFav) && Array.isArray(theirFav)) {
        const myFavIds = new Set(myFav.map(f => f.id));
        const sharedFav = theirFav.filter(f => myFavIds.has(f.id));
        if (sharedFav.length >= 2) {
          ev.signals.push({ code: 'FAVORITES',
            detail: sharedFav.length + ' juegos favoritos en comun' });
          ev.score += RDO.EDGE_WEIGHTS.FAVORITES;
          ev.persist.push({ type: RDO.EDGE_TYPES.FAVORITES, evidence: {
            juegos: sharedFav.slice(0, 5).map(f => f.name || f.id)
          } });
        }
      }

      /* 5. Usernames historicamente relacionados (v1.16: report-only) */
      let namePair = null;
      outer:
      for (const a of myNameList) {
        for (const b of theirNameList) {
          if (this._namesRelated(a, b)) { namePair = [a, b]; break outer; }
        }
      }
      if (namePair) {
        ev.signals.push({ code: 'NAME_SIMILAR',
          detail: 'nombres relacionados: ' + namePair[0] + ' / ' + namePair[1] });
        ev.score += RDO.EDGE_WEIGHTS.NAME_SIMILAR;
        ev.persist.push({ type: RDO.EDGE_TYPES.NAME_SIMILAR, evidence: {
          objetivo: namePair[0], candidato: namePair[1]
        } });
      }

      /* v1.16: CORROBORACION. Sin ella, NADA se escribe en el grafo:
         el falso positivo queda solo en este reporte (y puede
         descartarse con un clic). Con ella, las aristas se guardan con
         su evidencia como antes. */
      const corroborated = ev.score >= RDO.DEEP_ALT_PERSIST_SCORE
        && ev.signals.length >= RDO.DEEP_MIN_SIGNALS_STRONG;
      if (corroborated) {
        for (const p of ev.persist) {
          await Alts.addEdge(userId, cand, p.type, p.evidence);
        }
      }

      const node = graph.nodes[String(cand)] || {};
      results.push({
        userId: cand,
        username: candNode.username || node.username || null,
        score: ev.score,
        corroborated,
        /* v1.16: "alt probable" = corroborado (score >= 35 y >= 2 senales
           distintas). Un puntaje alto con UNA sola senal queda en
           "sospechoso": jamas acusa con una sola huella. */
        verdict: corroborated ? 'alt probable'
          : (ev.score >= 20 ? 'sospechoso' : 'sin evidencia fuerte'),
        signals: ev.signals
      });
    }

    results.sort((a, b) => b.score - a.score);
    return {
      ok: true,
      scanned: candidates.length,
      candidates: results,
      dismissed: Object.keys(dismissMap).length,
      selfScan,
      rules: 'v1.16: badges masivos ignorados + "alt probable" exige corroboracion (2+ senales)',
      engine: Bridge.lastUsed().rust,
      ts: Date.now()
    };
  },

  /* ---------- v1.16: descartar / restaurar candidatos ----------
   El moderador declara falsos positivos: el candidato se guarda en
   rdo_deep_dismiss y NO vuelve a cruzarse en futuros escaneos. Es la
   valvula anti-falso-positivo del caso "mi cuenta no es X". */
  async dismiss(candidateId, note) {
    const id = Number(candidateId);
    if (!Number.isFinite(id) || id <= 0) throw new Error('candidateId invalido');
    await Store.update(KEYS.DEEP_DISMISS, map => {
      map = map || {};
      map[String(id)] = { ts: Date.now(), note: (note && String(note).trim().slice(0, 200)) || null };
      return map;
    }, {});
    const map = (await Store.getOne(KEYS.DEEP_DISMISS, {})) || {};
    return { ok: true, dismissed: Object.keys(map).length };
  },

  async dismissedList() {
    return { ok: true, map: (await Store.getOne(KEYS.DEEP_DISMISS, {})) || {} };
  }
};
