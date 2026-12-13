/* RBLX Detective OSINT - background/alts.js
   Direccion 1 del proyecto: grafo de relaciones de alts.
   - Nodos: userId (con username/displayName cacheados y owners de grupos).
   - Aristas: {a, b, type, weight, evidence[], ts, hits}.
     Tipos: SESSION_SWITCH (~60 s), COPRESENCE, BLOXLINK, GROUP_OWNER (mismo
     ownerId de grupo), MANUAL (nota del moderador).
   - Deteccion de cadenas: componente conexa A-B-C con BFS. */

const Alts = {
  async load() {
    return await Store.getOne(KEYS.ALTGRAPH, { nodes: {}, edges: [] });
  },

  async save(g) {
    await Store.set({ [KEYS.ALTGRAPH]: g });
    return g;
  },

  pairKey(a, b) {
    return [Number(a), Number(b)].sort((x, y) => x - y).join(':');
  },

  async touchNode(id, extra = {}) {
    return Store.update(KEYS.ALTGRAPH, g => {
      g = g || { nodes: {}, edges: [] };
      const idn = String(id);
      g.nodes[idn] = Object.assign({ updatedAt: Date.now() }, g.nodes[idn] || {}, extra);
      return g;
    }, { nodes: {}, edges: [] });
  },

  mergeEvidence(oldList, incoming) {
    const list = Array.isArray(oldList) ? oldList.slice() : [];
    const key = JSON.stringify(incoming);
    if (!list.some(x => JSON.stringify(x) === key)) list.push(incoming);
    return list.slice(-10); // evidencia mas reciente
  },

  /* Anade (o refuerza) una arista con tipo, peso y evidencia. */
  async addEdge(a, b, type, evidence = {}) {
    a = Number(a); b = Number(b);
    if (!a || !b || a === b) return null;
    const weight = RDO.EDGE_WEIGHTS[type] != null ? RDO.EDGE_WEIGHTS[type] : 10;
    let result = null;
    await Store.update(KEYS.ALTGRAPH, g => {
      g = g || { nodes: {}, edges: [] };
      g.nodes[String(a)] = Object.assign({}, g.nodes[String(a)] || {}, { updatedAt: Date.now() });
      g.nodes[String(b)] = Object.assign({}, g.nodes[String(b)] || {}, { updatedAt: Date.now() });

      const pk = this.pairKey(a, b);
      let e = g.edges.find(x => x.type === type && this.pairKey(x.a, x.b) === pk);
      if (e) {
        e.ts = Date.now();
        e.hits = (e.hits || 1) + 1;
        e.evidence = this.mergeEvidence(e.evidence, evidence);
        result = e;
      } else {
        e = { a, b, type, weight, evidence: this.mergeEvidence([], evidence), ts: Date.now(), hits: 1 };
        g.edges.push(e);
        result = e;
      }
      if (g.edges.length > 2000) g.edges = g.edges.slice(-2000); // tope de seguridad
      return g;
    }, { nodes: {}, edges: [] });
    return result;
  },

  /* Vinculo manual: target puede ser userId numerico o username. */
  async linkManually(userId, target, note) {
    let t = Number(target);
    if (!Number.isFinite(t)) {
      const res = await RDOAPI.usernameToId(String(target).trim());
      if (!res) throw new Error('No se pudo resolver el objetivo: ' + target);
      t = res;
    }
    const ev = { note: note || 'vinculo manual del moderador', ts: Date.now() };
    await this.touchNode(t);
    return this.addEdge(userId, t, RDO.EDGE_TYPES.MANUAL, ev);
  },

  async edgesOf(userId) {
    const g = await this.load();
    return g.edges.filter(e => Number(e.a) === Number(userId) || Number(e.b) === Number(userId));
  },

  /* v1.16: QUITAR una arista concreta (par + tipo). El moderador corrige
     el grafo a mano (p. ej. el falso positivo del DeepScan de v1.15 que
     se habia guardado). Devuelve true si existia y se quito. */
  async removeEdge(a, b, type) {
    a = Number(a); b = Number(b);
    if (!a || !b || a === b) return false;
    let removed = false;
    await Store.update(KEYS.ALTGRAPH, g => {
      g = g || { nodes: {}, edges: [] };
      const pk = this.pairKey(a, b);
      const before = g.edges.length;
      g.edges = g.edges.filter(e =>
        !(e.type === type && this.pairKey(e.a, e.b) === pk));
      removed = g.edges.length < before;
      return g;
    }, { nodes: {}, edges: [] });
    return removed;
  },

  /* v1.16: PURGAR aristas DEBILES del DeepScan (sin corroboracion en su
     momento) que tocan a userId: FAVORITES, NAME_SIMILAR,
     SHARED_SMALL_GROUP, MUTUAL_FRIENDS y BADGE_OVERLAP, mas los
     GROUP_OWNER de tipo admin_shared (tambien derivados del DeepScan).
     NUNCA toca MANUAL, BLOXLINK, SESSION_SWITCH, COPRESENCE, DISCORD ni
     los GROUP_OWNER por owner real de grupo: observacion directa o
     decision explicita del moderador. */
  async purgeWeak(userId) {
    userId = Number(userId);
    const weak = new Set(RDO.WEAK_EDGE_TYPES || []);
    let removed = 0;
    await Store.update(KEYS.ALTGRAPH, g => {
      g = g || { nodes: {}, edges: [] };
      const before = g.edges.length;
      g.edges = g.edges.filter(e => {
        const touches = Number(e.a) === userId || Number(e.b) === userId;
        if (!touches) return true;
        const isWeakAdmin = e.type === 'GROUP_OWNER'
          && Array.isArray(e.evidence)
          && e.evidence.some(x => x && x.tipo === 'admin_shared');
        if (weak.has(e.type) || isWeakAdmin) return false;
        return true;
      });
      removed = before - g.edges.length;
      return g;
    }, { nodes: {}, edges: [] });
    return { ok: true, removed };
  },

  /* Cadena completa (componente conexa) a la que pertenece userId.
     v1.4: el recorrido BFS lo ejecuta rust_core.wasm (Bridge.graphChain);
     si el modulo no esta compilado o falla, Bridge usa el mismo BFS en JS.
     Los miembros salen del motor nativo y las aristas se recortan al
     componente: mismo resultado, mismo orden BFS que en v1.3. */
  async chain(userId) {
    const g = await this.load();

    /* Miembros del componente conexo (excluye al origen; lo re-anadimos). */
    const found = Bridge.graphChain(g.edges, Number(userId));
    const seen = new Set([String(Number(userId))]);
    for (const id of found) seen.add(String(Number(id)));

    /* Aristas del componente: ambas puntas dentro del componente. */
    const edges = g.edges.filter(e =>
      seen.has(String(Number(e.a))) && seen.has(String(Number(e.b)))
    );

    return {
      members: [...seen].map(id => ({
        userId: Number(id),
        username: (g.nodes[id] && g.nodes[id].username) || null
      })),
      edges,
      engine: Bridge.lastUsed().rust
    };
  },

  /* Guarda los owners de grupos del usuario para correlacionar "mismo ownerId". */
  async setOwners(userId, owners) {
    await this.touchNode(userId, { owners: (owners || []).slice(0, 50) });
  },

  /* Compara los owners de este usuario con los guardados de otras cuentas ya
     investigadas; si comparten owner de grupo, crea arista GROUP_OWNER. */
  async syncGroupOwnerEdges(userId, owners) {
    const g = await this.load();
    const added = [];
    for (const [id, node] of Object.entries(g.nodes)) {
      if (Number(id) === Number(userId)) continue;
      const their = Array.isArray(node.owners) ? node.owners : [];
      for (const mine of (owners || [])) {
        const match = their.find(t => t && t.ownerId === mine.ownerId);
        if (match) {
          await this.addEdge(userId, id, RDO.EDGE_TYPES.GROUP_OWNER, {
            ownerId: mine.ownerId,
            groupId: mine.groupId,
            grupo: mine.groupName
          });
          added.push({ userId: Number(id), ownerId: mine.ownerId });
        }
      }
    }
    return added;
  },

  /* Deteccion de cambio de sesion (~60 s): A estaba en un juego y ya no,
     y B (que no estaba en juego) entro dentro de la ventana. */
  async detectSwitches(prev, next) {
    const found = [];
    const win = RDO.SESSION_SWITCH_WINDOW_MS;
    const ids = Object.keys(next);
    for (const a of ids) {
      const pa = prev[a];
      const na = next[a];
      if (!pa || !na) continue;
      const aLeft = pa.type === 2 && na.type !== 2 && pa.placeId;
      if (!aLeft) continue;

      for (const b of ids) {
        if (b === a) continue;
        const pb = prev[b];
        const nb = next[b];
        if (!pb || !nb) continue;
        const bJoined = pb.type !== 2 && nb.type === 2 && nb.placeId;
        if (!bJoined) continue;

        const gap = Math.abs(nb.ts - pa.ts);
        if (gap <= win) {
          found.push({ a: Number(a), b: Number(b), gapMs: gap, placeId: nb.placeId, sameGame: pa.placeId === nb.placeId });
          await this.addEdge(a, b, RDO.EDGE_TYPES.SESSION_SWITCH, {
            gapSeg: Math.round(gap / 1000),
            juego: nb.placeId,
            mismoJuego: pa.placeId === nb.placeId,
            ts: Date.now()
          });
        }
      }
    }
    return found;
  }
};
