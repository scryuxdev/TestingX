/* RBLX Detective OSINT - background/graph.js (v1.9, minimizado v1.11)
   Grafo de relaciones exportable (idea portable de BloxFinder,
   github.com/mateocallec/bloxfinder, licencia MIT): la extension YA acumula
   amigos, cadena de alts, notas del moderador, watchlist y tracking; aqui
   se ensamblan en UNA estructura de nodos/aristas y se exporta para
   analizarla en Obsidian (vista de grafo, Graph Analysis, Juggl) o en
   cualquier herramienta que acepte JSON.

   Reglas honestas:
   - v1.11 MINIMIZACION DE TERCEROS: el grafo SOLO incluye los amigos del
     objetivo que ya figuran en el expediente local (Friends.cross: alts,
     tracking, watchlist, notas, encuentros) + la cadena de alts. La lista
     COMPLETA de amigos JAMAS se exporta: contiene a personas inocentes
     (amigos, familiares, menores) que pueden estar siendo acosadas por el
     mismo agresor investigado, y un archivo de grafo circulando fuera de
     la extension es exactamente el doble uso que la capa etica bloquea.
   - NO se recorren amigos de amigos (maximo 1 hop): dispararia una
     peticion por amigo y no aporta senal nueva sin confirmacion.
   - Las aristas de la cadena de alts salen del grafo local (Alts.chain,
     motor WASM o JS); cada una conserva su tipo y peso.
   - Cada nodo lleva attrs derivados SOLO de datos locales: roles del
     expediente, tracked, watchlist, nota del moderador.
   - Formatos:
       json -> {schema, meta, nodes[{id,userId,label,type,attrs}],
                edges[{a,b,type,weight?}]} para herramientas de grafos.
       md   -> archivo Obsidian con [[wikilinks]]: el archivo es el nodo
               central y cada enlace crea un nodo (grafo estrella);
               las aristas de alts se escriben como enlaces etiquetados.
   - Descarga via Dossier.download (chrome.downloads + data URL). */

const Graph = {

  /* ---------- Construcion del grafo (modo segun cfg.fullSocial) ----------
     v1.12 edicion testers: con fullSocial=true el grafo incluye la lista
     publica completa de amigos (sin cap) con la etiqueta "modo completo";
     con false vuelve el modo estricto v1.11 (solo cruce + alts). */
  async build(userId, opts = {}) {
    const uid = Number(userId);
    if (!uid || uid < 1) throw new Error('UserID invalido para el grafo.');

    const cfg = await Lists.cfg().catch(() => ({}));
    const full = !!(opts.full || (cfg && cfg.fullSocial));

    /* v1.11: Friends.cross en vez de getFriendsFull — v1.12: con modo
       completo la llamada devuelve ademas la lista publica entera. */
    const [user, friends, chain, notes, trackedMap, watched] = await Promise.all([
      RDOAPI.getUser(uid).catch(() => null),
      Friends.cross(uid, { full }),
      Alts.chain(uid).catch(() => ({ members: [], edges: [], engine: null })),
      Store.getOne(KEYS.NOTES, {}),
      Track.list(),
      Watch.list()
    ]);

    const notesMap = notes || {};
    const trackedSet = new Set(Object.keys(trackedMap || {}).map(Number));
    const watchedSet = new Set((watched || []).map(Number));
    const chainIds = new Set(chain.members.map(m => String(m.userId)));

    /* Marca de cada nodo SOLO con lo que ya existe en el disco local */
    const mark = id => {
      const bits = [];
      if (trackedSet.has(id)) bits.push('tracked');
      if (watchedSet.has(id)) bits.push('watchlist');
      if (notesMap[String(id)]) bits.push('nota');
      return bits;
    };

    const targetName = (user && (user.displayName || user.name)) || String(uid);
    const nodes = [{
      id: 'r' + uid, userId: uid, label: targetName,
      type: 'target', attrs: mark(uid)
    }];
    const seen = new Set([String(uid)]);
    const edges = [];

    /* Amigos. v1.12: en MODO COMPLETO entran TODOS los amigos publicos
       (los del expediente conservan sus roles); en modo estricto (v1.11)
       solo el cruce con el expediente. */
    const crossedById = new Map(((friends && friends.crossed) || [])
      .map(f => [String(f.id), f]));
    const friendRows = (full && friends && friends.full && friends.full.export)
      ? friends.full.export
      : ((friends && friends.crossed) || []);
    for (const f of friendRows) {
      if (seen.has(String(f.id))) continue;
      seen.add(String(f.id));
      const kn = crossedById.get(String(f.id));
      const roles = kn ? (kn.roles || []).filter(r => KNOWN_ROLES[r]) : [];
      nodes.push({
        id: 'r' + f.id, userId: f.id, label: f.name,
        type: chainIds.has(String(f.id)) ? 'alt' : 'friend',
        attrs: [...roles, ...mark(f.id)]
      });
      edges.push({ a: 'r' + uid, b: 'r' + f.id, type: 'FRIEND', roles });
    }

    /* Miembros de la cadena de alts que no son amigos */
    for (const m of chain.members) {
      if (seen.has(String(m.userId))) continue;
      seen.add(String(m.userId));
      nodes.push({
        id: 'r' + m.userId, userId: m.userId,
        label: m.username || ('id ' + m.userId),
        type: 'alt', attrs: mark(m.userId)
      });
    }

    /* Aristas de la cadena de alts (tipo + peso de evidencia) */
    for (const e of chain.edges) {
      edges.push({
        a: 'r' + Number(e.a), b: 'r' + Number(e.b),
        type: e.type || 'ALT', weight: e.weight
      });
    }

    return {
      nodes, edges,
      meta: {
        target: { id: uid, name: targetName },
        friendsCount: friends ? friends.count : null,
        friendsKnownCount: friends ? friends.knownCount : 0,
        friendsThirdPartyHidden: friends ? friends.hiddenCount : null,
        /* v1.12: etiqueta honesta del modo en TODA exportacion */
        friendsRosterIncluded: !!(full && friends && friends.full),
        fullSocialMode: !!full,
        ethicsNote: full
          ? 'MODO COMPLETO (edicion testers): este grafo incluye la lista PUBLICA de amigos. Usar solo para investigacion; no contactar ni hostigar a las personas listadas.'
          : 'Por minimizacion de terceros este grafo NO incluye la lista completa de amigos: solo el cruce con el expediente local y la cadena de alts.',
        altMembers: chain.members.length,
        altEngine: chain.engine || null,
        generatedAt: new Date().toISOString()
      }
    };
  },

  /* ---------- Formato Obsidian (wikilinks) ---------- */
  toMarkdown(g) {
    const m = g.meta;
    const labelOf = {};
    for (const n of g.nodes) labelOf[n.id] = n.label + ' (id ' + n.userId + ')';
    const lines = [];
    lines.push('# Grafo de relaciones — ' + m.target.name + ' (id ' + m.target.id + ')');
    lines.push('');
    lines.push('Exportado ' + m.generatedAt + ' · amigos (count publico): ' + m.friendsCount
      + ' · amigos del expediente: ' + m.friendsKnownCount
      + ' · cadena de alts: ' + m.altMembers + ' cuentas'
      + (m.altEngine ? ' · motor alts: ' + m.altEngine : ''));
    lines.push('');
    lines.push(m.fullSocialMode
      ? 'MODO COMPLETO (edicion testers): incluye la lista publica de amigos. Usar solo para investigacion.'
      : 'Politica: la lista completa de amigos NO se exporta (minimizacion de terceros). Solo aparecen personas del expediente.');
    lines.push('');
    lines.push('Abre este archivo en Obsidian y activa la vista de grafo: cada [[enlace]] crea un nodo conectado.');
    lines.push('');
    lines.push('## Objetivo');
    lines.push('- [[' + labelOf['r' + m.target.id] + ']]');
    lines.push('');
    const friendNodes = g.nodes.filter(n => n.type === 'friend' || n.type === 'known');
    lines.push('## Amigos (' + friendNodes.length
      + (m.fullSocialMode ? ' · MODO COMPLETO' : ' · solo expediente') + ')');
    for (const n of friendNodes) {
      lines.push('- [[' + labelOf[n.id] + ']]'
        + (n.attrs.length ? ' · ' + n.attrs.join(', ') : ''));
    }
    if (m.altMembers) {
      lines.push('');
      lines.push('## Cadena de alts (' + m.altMembers + ')');
      for (const n of g.nodes) {
        if (n.type === 'alt') {
          lines.push('- [[' + labelOf[n.id] + ']]'
            + (n.attrs.length ? ' · ' + n.attrs.join(', ') : ''));
        }
      }
      lines.push('');
      lines.push('### Aristas de la cadena');
      for (const e of g.edges) {
        if (e.type === 'FRIEND') continue;
        lines.push('- [[' + (labelOf[e.a] || e.a) + ']] —[' + e.type
          + (e.weight != null ? ' w' + e.weight : '') + ']→ [[' + (labelOf[e.b] || e.b) + ']]');
      }
    }
    return lines.join('\n') + '\n';
  },

  /* ---------- Exportacion ---------- */
  async export(userId, format) {
    const g = await this.build(userId);
    const uid = Number(userId);
    if (format === 'md') {
      const fname = 'grafo_' + uid + '.md';
      await Dossier.download(fname, this.toMarkdown(g));
      return {
        ok: true, format: 'md', filename: fname,
        nodes: g.nodes.length, edges: g.edges.length,
        altMembers: g.meta.altMembers
      };
    }
    const fname = 'grafo_' + uid + '.json';
    await Dossier.download(fname, JSON.stringify({
      schema: 'rdo.graph.v1',
      meta: g.meta,
      nodes: g.nodes,
      edges: g.edges
    }, null, 2));
    return {
      ok: true, format: 'json', filename: fname,
      nodes: g.nodes.length, edges: g.edges.length,
      altMembers: g.meta.altMembers
    };
  }
};
