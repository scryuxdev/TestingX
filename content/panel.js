/* RBLX Detective OSINT - content/panel.js
   Panel Detective OSINT (UI principal), montado dentro del modal flotante
   que construye content/ui.js.
   v1.8: LAYOUT ORGANIZADO estilo BetterBlox — nav de pestañas numeradas
   (Resumen / Alts / Historial / Discord / Grupos / Red / Datos) y SOLO se
   monta el contenido de la pestaña activa (menos DOM, menos RAM). Estilo
   visual monocromo tipo intelbyte (negro/blanco, hairlines, mono labels),
   sin verde. Los GRUPOS ahora muestran su icono (thumbnails por lotes).
   Contenido por pestaña:
   - Resumen: Grid 4 celdas de identidad (Username, @DisplayName, UserID,
     antiguedad), Estado de presencia con privacidad + boton "sondear",
     riesgo con senales y cuenta.
   - Alts: grafo de cadena, conectar alt y pivoteo local de alias (v1.7).
   - Historial: grid 4x4 de 45 dias + linea de tiempo (modo web).
   - Discord: tarjeta OSINT completa (perfil/servidores/conexiones/
     resenas + decodificador de Snowflakes local).
   - Grupos: comunidades con icono, miembros, rol, owner y marca MARCADO.
   - Red: encuentros/co-presencia + amigos y medallas.
   - Datos: Bloxlink, linea base, DeepScan (modo web), nota y dossier.
   - Barra de acciones global (Conectar Alt / Copiar Dossier / wasm). */

function RDOPanel(root, userId) {
  const state = {
    data: null, page: 0, loading: true, minimized: false,
    /* v1.5: pestaña Discord — entrada actual, subvista activa, datos por
       subvista, config del conector y flag de autocarga del perfil */
    disc: { input: '', tab: 'perfil', data: {}, cfg: null, loaded: false, decoded: null },
    /* v1.6: datos diferidos de las secciones del modo web (se leen del
       disco/SW al pulsar el boton; nada queda precargado en memoria) */
    timeline: null, deep: null,
    /* v1.7: pivoteo de alias (resultado + termino conservado entre renders) */
    pivot: null, pivotTerm: '',
    /* v1.10: inventario bajo demanda (cache de la sesion del panel) */
    inventory: null,
    /* v1.11: revelacion excepcional de amigos (armado + resultado local) */
    fr: { armed: false, revealed: null, reason: '', revealedAt: null },
    /* v1.8: pestaña activa del layout BetterBlox (nav lateral) */
    tab: 'resumen',
    /* v1.16: ZONA DE AMIGOS (lista filtrable renderizada por tandas) */
    fzList: [], fzFilter: '',
    /* v1.16: CARD DE MEDALLAS (paginada por cursor, render por tandas) */
    bdg: { items: [], nextCursor: null, done: false, loading: false, opened: false, filter: '' },
    /* v1.16: revision solo-lectura de Discord (no escribe nada) */
    discReview: null,
    /* v1.16: SANDBOX de conectores (baseplate 4x4). cells[i] = nodo
       {kind:'roblox'|'discord', id, label} | null; edges = [{a,b,kind}]. */
    sbx: { open: false, cells: Array(16).fill(null), sel: null, edges: [], pendingRemove: null }
  };

  const el = (tag, cls, html) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (html != null) n.innerHTML = html;
    return n;
  };
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));

  /* Portapapeles con fallback (execCommand) para contextos sin Clipboard API */
  async function copyText(txt) {
    try {
      await navigator.clipboard.writeText(txt);
      return true;
    } catch (e) {
      try {
        const ta = el('textarea');
        ta.value = txt;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand('copy');
        ta.remove();
        return ok;
      } catch (e2) {
        return false;
      }
    }
  }

  root.innerHTML = [
    '<div class="rdo-panel rdo-loading" id="rdo-panel">',
    '  <div class="rdo-head">',
    '    <div class="rdo-head-info">',
    '      <div class="rdo-title">DETECTIVE OSINT</div>',
    '      <div class="rdo-sub">cargando...</div>',
    '    </div>',
    '    <div class="rdo-head-btns">',
    '      <button class="rdo-btn rdo-refresh" title="Actualizar">R</button>',
    '      <button class="rdo-btn rdo-max" title="Interfaz extendida (modo web): pantalla grande con linea de tiempo y DeepScan de alts">⤢</button>',
    '      <button class="rdo-btn rdo-min" title="Minimizar">_</button>',
    '    </div>',
    '  </div>',
    '  <div class="rdo-body"><div class="rdo-empty">Consultando APIs de Roblox...</div></div>',
    '</div>'
  ].join('');

  const panel = root.querySelector('#rdo-panel');
  const body = root.querySelector('.rdo-body');
  const sub = root.querySelector('.rdo-sub');

  const LEVEL_CLASS = { CRITICO: 'crit', ALTO: 'alto', MEDIO: 'medio', BAJO: 'bajo' };
  const EDGE_LABEL = {
    SESSION_SWITCH: 'sesion ~60s',
    COPRESENCE: 'co-presencia',
    BLOXLINK: 'bloxlink',
    GROUP_OWNER: 'mismo owner',
    MANUAL: 'manual',
    SHARED_SMALL_GUILD: 'guild pequena',
    BADGE_OVERLAP: 'medallas',
    DISCORD: 'discord',
    /* v1.6: huellas estaticas del DeepScan */
    MUTUAL_FRIENDS: 'amigos mutuos',
    SHARED_SMALL_GROUP: 'grupo <50',
    FAVORITES: 'favoritos',
    NAME_SIMILAR: 'nombres'
  };

  /* ---------- v1.6: interfaz extendida (modo web) ---------- */

  /* Alterna la config rdo_cfg.webMode: storage.onChanged (ui.js y el SW)
     reaccionan al instante, sin recargar la pagina. */
  async function toggleWebMode() {
    const cur = !!(state.data && state.data.cfg && state.data.cfg.webMode);
    const next = !cur;
    const cfg = Object.assign({}, DEFAULT_CFG, await Store.getOne(KEYS.CFG, {}));
    cfg.webMode = next;
    await Store.set({ [KEYS.CFG]: cfg });
    if (state.data) {
      state.data.cfg = Object.assign({}, state.data.cfg, { webMode: next });
    }
    panel.classList.toggle('rdo-web', next);
    render();
  }

  /* v1.12 (edicion testers): alterna cfg.fullSocial — MODO COMPLETO de
     amigos. ON = lista publica en pantalla y exportaciones sin friccion.
     OFF = modo estricto v1.11 (cruce + revelacion auditable, sin export).
     Tras alternar se recarga getPanelData para repintar la Red. */
  async function toggleFullSocial() {
    const cur = !!(state.data && state.data.cfg && state.data.cfg.fullSocial);
    const next = !cur;
    const cfg = Object.assign({}, DEFAULT_CFG, await Store.getOne(KEYS.CFG, {}));
    cfg.fullSocial = next;
    await Store.set({ [KEYS.CFG]: cfg });
    if (state.data) {
      state.data.cfg = Object.assign({}, state.data.cfg, { fullSocial: next });
    }
    sub.textContent = next
      ? 'Modo completo ACTIVADO: recargando Red con la lista publica de amigos...'
      : 'Modo estricto ACTIVADO (v1.11): recargando Red solo con el cruce del expediente...';
    try {
      state.data = Object.assign({}, state.data,
        await window.RDOSend('getPanelData', { userId }));
    } catch (e) { /* mantiene los datos actuales si la recarga falla */ }
    render();
  }

  /* Eventos de la linea de tiempo (leidos de IndexedDB y liberados) */
  function timelineHtml(list) {
    if (!Array.isArray(list) || !list.length) return '<div class="rdo-dim">Sin eventos todavia. Pulsa "Reconstruir linea de tiempo" (badges) o activa el tracking.</div>';
    const TYPE_LABEL = {
      badge: 'badge', join: 'entro a jugar', leave: 'salio del juego',
      'game-change': 'cambio de juego', presence: 'cambio de estado', seen: 'primer estado'
    };
    return list.map(e => {
      const when = e.when ? new Date(Number(e.when)).toISOString().slice(0, 16).replace('T', ' ') : '?';
      let txt = '';
      if (e.type === 'badge') {
        txt = esc((e.data && (e.data.universeName || e.data.badgeName)) || 'badge')
          + ' <span class="rdo-dim">#' + esc(String((e.data && e.data.badgeId) || '')) + '</span>';
      } else if (e.type === 'join' || e.type === 'game-change') {
        txt = 'place ' + esc(String((e.data && (e.data.to || e.data.placeId)) || '?'))
          + ((e.data && e.data.lastLocation) ? ' <span class="rdo-dim">' + esc(e.data.lastLocation) + '</span>' : '');
      } else {
        txt = esc(JSON.stringify(e.data || {}).slice(0, 80));
      }
      return '<div class="rdo-tl-item"><span class="rdo-chip">' + esc(TYPE_LABEL[e.type] || e.type)
        + '</span> ' + txt + ' <span class="rdo-dim">' + when + '</span></div>';
    }).join('');
  }

  /* ===== v1.7/1.8: estado de presencia con privacidad =====
     La API de Roblox devuelve Offline cuando el usuario OCULTA su estado,
     aunque siga jugando. Reglas para NO mentir en la UI (v1.8 corrige el
     falso "esta jugando" de usuarios con privacidad activada):
     - "EN JUEGO — CONFIRMADO" SOLO con sondeo fresco (< 5 min).
     - Sondeo viejo + actividad publica reciente -> "ESTADO OCULTO
       (privacidad probable)": con privacidad la API deja de reportar el
       juego, y un "en juego" viejo ya NO se pinta como jugando ahora.
     - Sondeo viejo sin evidencia -> "SIN CONFIRMACION EN VIVO" (neutro).
     - Offline + actividad reciente -> "ESTADO OCULTO" + actividad INFERIDA
       por badges, que siguen otorgandose aunque la presencia este oculta.
     El orden de las ramas prioriza SIEMPRE privacidad sobre "en juego". */
  function presenceHtml(p) {
    let head = '<div class="rdo-pres rdo-pres-unknown"><b>SIN SONDEO DE PRESENCIA</b>'
      + ' <span class="rdo-dim">pica "sondear" o espera la alarma (1 min).</span></div>';
    if (p && p.asOf != null) {
      if (p.state === 'game' && p.confirmed) {
        head = '<div class="rdo-pres rdo-pres-game"><b>EN JUEGO — CONFIRMADO</b>'
          + ' <span class="rdo-dim">por presencia ' + relTime(p.asOf) + '</span>'
          + (p.lastLocation
              ? '<div class="rdo-dim">' + esc(p.lastLocation)
                + (p.placeId ? ' · place ' + esc(String(p.placeId)) : '') + '</div>'
              : '')
          + '</div>';
      } else if (p.privacySuspected) {
        /* v1.8: rama de privacidad ANTES que "en juego sin confirmacion":
           cubre tanto el Offline con actividad reciente como el sondeo
           viejo que decia EN JUEGO (caso que mentia con privacidad). */
        head = '<div class="rdo-pres rdo-pres-priv"><b>ESTADO OCULTO (PRIVACIDAD PROBABLE)</b>'
          + ' <span class="rdo-dim">la API de presencia devuelve Offline cuando el usuario oculta su '
          + 'estado, aunque siga jugando. Evidencia: ' + esc((p.privacyReasons || []).join('; '))
          + '. Se lista abajo la actividad publica inferida.</span></div>';
      } else if (p.state === 'game') {
        head = '<div class="rdo-pres rdo-pres-stale"><b>EN JUEGO (SIN CONFIRMACION EN VIVO)</b>'
          + ' <span class="rdo-dim">ultimo sondeo ' + relTime(p.asOf)
          + '. No se muestra como "jugando ahora": pudo salir del juego o '
          + 'haber activado privacidad. Pica "sondear" para confirmar.</span></div>';
      } else if (p.state === 'web') {
        head = '<div class="rdo-pres rdo-pres-web"><b>EN LA WEB DE ROBLOX</b>'
          + (p.confirmed ? '' : ' <span class="rdo-dim">(sin confirmacion en vivo)</span>')
          + ' <span class="rdo-dim">· sondeo ' + relTime(p.asOf) + '</span></div>';
      } else if (p.state === 'studio') {
        head = '<div class="rdo-pres rdo-pres-web"><b>EN ROBLOX STUDIO</b>'
          + (p.confirmed ? '' : ' <span class="rdo-dim">(sin confirmacion en vivo)</span>')
          + ' <span class="rdo-dim">· sondeo ' + relTime(p.asOf) + '</span></div>';
      } else {
        head = '<div class="rdo-pres rdo-pres-off"><b>OFFLINE (CONFIRMADO)</b>'
          + ' <span class="rdo-dim">por presencia ' + relTime(p.asOf)
          + ': sin actividad publica reciente que contradiga el sondeo.</span></div>';
      }
    }
    const inf = (p && p.inferred) || [];
    const act = inf.length
      ? '<div class="rdo-pres-inf"><span class="rdo-chip">inferido</span> Actividad publica (badges): '
        + inf.map(i => esc(i.badge)
          + (i.universeName ? ' <span class="rdo-dim">en ' + esc(i.universeName) + '</span>' : '')
          + ' <span class="rdo-dim">' + relTime(i.at) + '</span>').join(' · ')
        + '</div>'
      : '';
    const last = (p && p.lastSighting)
      ? '<div class="rdo-dim">Ultima vista registrada: ' + relTime(p.lastSighting)
        + ' (historial; no es estado en vivo).</div>'
      : '';
    return head + act + last;
  }

  /* ===== v1.7: pivoteo de alias (Maigret local) ===== */
  function pivotHtml(r) {
    if (!r) {
      return '<div class="rdo-dim">Busca un alias/ID en TODO lo que la extension ya registro: '
        + 'grafo de alts, notas del moderador, vinculos y notas de Discord, tracking/watchlist '
        + 'y usernames historicos de las cuentas encontradas (1 hop).</div>';
    }
    if (r.error) return discNotice('Error: ' + esc(String(r.error)));
    if (!r.total) {
      return '<div class="rdo-dim">Sin coincidencias en los indices locales para "'
        + esc(r.term) + '".</div>';
    }
    let h = r.truncated
      ? '<div class="rdo-dim">Resultado truncado a ' + r.total + ' coincidencias.</div>' : '';
    for (const g of (r.groups || [])) {
      h += '<div class="rdo-dsub">' + esc(g.label) + ' (' + g.items.length + ')</div>';
      for (const it of g.items) {
        h += '<div class="rdo-pivot-item"><span class="rdo-chip">' + esc(it.type) + '</span>'
          + '<b>' + esc(it.label) + '</b> <span class="rdo-dim">' + esc(it.detail)
          + (it.ts ? ' · ' + relTime(it.ts) : '') + '</span></div>';
      }
    }
    if (r.scope) h += '<div class="rdo-dim rdo-dsrc">' + esc(r.scope) + '</div>';
    return h;
  }

  /* ===== v1.7: salida del decodificador de Snowflakes (local, cero red) ===== */
  function renderDiscDecode() {
    const out = panel.querySelector('.rdo-disc-decode-out');
    if (!out) return;
    const d = state.disc.decoded;
    if (!d) { out.innerHTML = ''; return; }
    if (!d.valid) {
      out.innerHTML = discNotice('Snowflake invalido: '
        + esc(d.hint || 'se esperan 16-21 digitos.'));
      return;
    }
    out.innerHTML = '<div class="rdo-dkv"><span>Creado (exacto)</span><b>' + esc(d.datetime) + '</b></div>'
      + '<div class="rdo-dkv"><span>Fecha</span><b>' + esc(d.date) + '</b>'
      + '<span class="rdo-dim"> (' + relTime(d.timestampMs) + ')</span></div>'
      + '<div class="rdo-dkv"><span>Worker / proceso / incremento</span><b>'
      + d.workerId + ' / ' + d.processId + ' / ' + d.increment + '</b></div>'
      + '<div class="rdo-dim rdo-dsrc">calculo local (id &gt;&gt; 22 + epoch Discord): cero consultas</div>';
  }

  /* Resultados del DeepScan (candidatos + huellas).
     v1.16: nota de AUTO-ESCANEO (si el objetivo es la propia sesion),
     regla anti-falso-positivo visible, marca CORROBORADO y boton
     "no es alt" que descarta el candidato para futuros escaneos. */
  function deepHtml(scan) {
    if (!scan) return '<div class="rdo-dim">Sin escanear todavia.</div>';
    let head = '';
    if (scan.selfScan) {
      head += '<div class="rdo-dnotice">Estas escaneando TU PROPIA cuenta: los candidatos salen de tu watchlist y tus encuentros (la extension registra cada perfil que abres). Si aparece un falso positivo, quitale el vinculo en la pestana Alts ("limpiar aristas debiles") y descartalo aqui con "no es alt".</div>';
    }
    if (scan.rules) head += '<div class="rdo-dim rdo-dsrc">' + esc(scan.rules) + '.</div>';
    if (scan.dismissed) head += '<div class="rdo-dim">Candidatos descartados (ya no se cruzan): ' + esc(String(scan.dismissed)) + '.</div>';
    if (!scan.candidates || !scan.candidates.length) {
      return head + '<div class="rdo-dim">Sin candidatos conocidos que cruzar (cadena de alts, trackeados, encuentros).</div>';
    }
    return head + scan.candidates.map(c => {
      const sig = (c.signals || []).map(s =>
        '<div class="rdo-reason"><span class="rdo-chip">' + esc(s.code) + '</span> <span class="rdo-dim">'
        + esc(s.detail) + '</span></div>').join('');
      return '<div class="rdo-deep-item'
        + (c.corroborated && c.score >= 40 ? ' rdo-deep-strong' : ((c.score >= 20 || c.corroborated) ? ' rdo-deep-mid' : '')) + '">'
        + '<b>' + esc(c.username || ('id ' + c.userId)) + '</b> <span class="rdo-dim">#' + c.userId
        + '</span> · ' + c.score + ' pts · <i>' + esc(c.verdict) + '</i>'
        + (c.corroborated ? ' <span class="rdo-badge">CORROBORADO</span>' : '')
        + ' <button class="rdo-btn rdo-deep-dismiss" data-uid="' + esc(String(c.userId))
        + '" title="v1.16: declara este candidato como falso positivo. Se guarda en local y NO vuelve a cruzarse en futuros escaneos">no es alt</button>'
        + (sig || '<div class="rdo-dim">sin huellas estaticas en comun</div>')
        + '</div>';
    }).join('');
  }

  /* ===== v1.16: render por TANDAS con IntersectionObserver =====
     Pinta las primeras BATCH filas y sigue cuando el sentinel entra en el
     viewport del contenedor: el DOM nunca recibe cientos de nodos de golpe
     (sin lag, sin freeze, sin pico de RAM). Si el contenedor se desmonta
     (re-render del panel) el observador se desconecta solo. */
  function chunkedList(container, items, rowFn, opts = {}) {
    if (!container) return;
    const BATCH = opts.batch || 30;
    let i = 0;
    const sentinel = el('div', 'rdo-chunk-sentinel');
    container.appendChild(sentinel);
    const drawBatch = () => {
      const frag = document.createDocumentFragment();
      const end = Math.min(items.length, i + BATCH, opts.cap || Infinity);
      for (; i < end; i++) frag.appendChild(rowFn(items[i], i));
      container.insertBefore(frag, sentinel);
      if (opts.onProgress) opts.onProgress(i);
    };
    const io = new IntersectionObserver(entries => {
      if (!container.isConnected) { io.disconnect(); return; }
      for (const en of entries) {
        if (!en.isIntersecting) continue;
        io.disconnect();
        requestAnimationFrame(() => {
          drawBatch();
          if (i < items.length && i < (opts.cap || Infinity)) io.observe(sentinel);
          else { sentinel.remove(); if (opts.onDone) opts.onDone(); }
        });
      }
    }, { root: opts.root || container, rootMargin: '160px' });
    drawBatch();
    if (i < items.length && i < (opts.cap || Infinity)) io.observe(sentinel);
    else { sentinel.remove(); if (opts.onDone) opts.onDone(); }
  }

  /* ===== v1.16: ZONA DE AMIGOS (pestaña Red) =====
     Pedido del usuario: ver los amigos SIN salir del panel (antes solo
     salia el blob de nombres o habia que abrir la pestana de amigos del
     objetivo). Lista filtrable, cada amigo enlaza a su perfil publico,
     render por tandas para listas largas. En MODO COMPLETO muestra la
     lista publica completa (tope FRIENDS_ZONE_CAP); en modo estricto solo
     el cruce con el expediente (misma regla v1.11). */
  function friendsZoneHtml(d) {
    const fr = d.friends || {};
    const hasFull = !!(fr.fullMode && fr.full && Array.isArray(fr.full.zone));
    const list = hasFull ? fr.full.zone : (fr.crossed || []);
    state.fzList = list.map(f => ({ id: Number(f.id), name: f.name || String(f.id) }));
    const total = hasFull ? fr.full.total : list.length;
    return '<div class="rdo-fz">'
      + '<div class="rdo-fz-head">'
      + '<span class="rdo-fz-title">ZONA DE AMIGOS (' + esc(String(total)) + ')'
      + (hasFull ? '' : ' · solo expediente') + '</span>'
      + '<input class="rdo-input rdo-fz-filter" placeholder="filtrar nombre o #id" value="' + esc(state.fzFilter) + '">'
      + '<span class="rdo-dim rdo-fz-count"></span>'
      + '</div>'
      + '<div class="rdo-fz-list"></div>'
      + '<div class="rdo-dim rdo-fz-note">'
      + (hasFull
          ? 'Cada amigo enlaza a su perfil publico: sin abrir la pestana de amigos del objetivo. El render va por tandas de 30 filas para no congelar el panel con listas largas.'
          : 'Modo estricto: esta zona muestra SOLO los amigos que ya estan en tu expediente. Con "modo completo: ON" la lista publica completa aparece aqui (render por tandas).')
      + '</div>'
      + '</div>';
  }

  function mountFriendsZone() {
    const box = panel.querySelector('.rdo-fz');
    if (!box) return;
    const listEl = box.querySelector('.rdo-fz-list');
    const countEl = box.querySelector('.rdo-fz-count');
    const crossedById = new Map(((state.data && state.data.friends && state.data.friends.crossed) || [])
      .map(f => [Number(f.id), f]));
    const fzRender = () => {
      if (!listEl) return;
      listEl.innerHTML = '';
      const q = state.fzFilter.trim().toLowerCase();
      const items = state.fzList.filter(f =>
        !q || String(f.name).toLowerCase().includes(q) || String(f.id).includes(q));
      if (countEl) countEl.textContent = 'visibles: ' + items.length + '/' + state.fzList.length;
      if (!items.length) {
        listEl.innerHTML = '<div class="rdo-dim">'
          + (state.fzList.length ? 'Ningun amigo coincide con el filtro.'
            : 'Sin amigos en esta vista (lista privada, sin MODO COMPLETO o sin cruce todavia).')
          + '</div>';
        return;
      }
      chunkedList(listEl, items, f => {
        const cr = crossedById.get(Number(f.id));
        const row = el('div', 'rdo-fz-row');
        row.innerHTML = (cr && cr.roles && cr.roles.length
            ? '<span class="rdo-chip">' + esc(cr.roles.map(r => KNOWN_ROLES[r] || r).join(' + ')) + '</span> '
            : '')
          + '<a class="rdo-fz-name" href="https://www.roblox.com/users/' + esc(String(f.id))
          + '/profile" target="_blank" rel="noopener noreferrer">' + esc(f.name) + '</a>'
          + ' <span class="rdo-dim">#' + esc(String(f.id)) + '</span>';
        return row;
      }, { batch: 30, root: listEl });
    };
    fzRender();
  }

  async function loadTimeline() {
    sub.textContent = 'Leyendo eventos de disco (IndexedDB)...';
    try {
      const r = await window.RDOSend('trackEvents', { userId, limit: 150 });
      state.timeline = (r && r.events) || [];
      sub.textContent = state.timeline.length + ' evento(s) en los ultimos 45 dias.';
      render();
    } catch (e) { sub.textContent = 'Error: ' + e.message; }
  }
  const DISC_ID_RE = /^\d{16,21}$/;

  /* ===== v1.8: layout organizado estilo BetterBlox =====
     El panel deja de ser una lista larga: una nav lateral (pestañas con
     numeracion mono, como la pagina de ajustes de BetterBlox) separa las
     secciones y SOLO se renderiza el contenido de la pestaña activa
     (menos DOM, menos memoria). En modo web la nav pasa a barra lateral
     vertical; en compacto queda como tira de pestañas horizontal. */
  const TAB_LABEL = {
    resumen: 'Resumen',
    alts: 'Alts · pivoteo',
    historial: 'Historial 45d',
    discord: 'Discord OSINT',
    grupos: 'Grupos',
    red: 'Red · encuentros',
    extras: 'Datos · dossier'
  };
  const TAB_ORDER = ['resumen', 'alts', 'historial', 'discord', 'grupos', 'red', 'extras'];

  function navHtml() {
    return TAB_ORDER.map((id, i) =>
      '<button class="rdo-navbtn' + (state.tab === id ? ' active' : '')
      + '" data-tab="' + id + '" title="' + esc(TAB_LABEL[id]) + '">'
      + '<span class="rdo-navnum">' + String(i + 1).padStart(2, '0') + '</span>'
      + '<span class="rdo-navlabel">' + esc(TAB_LABEL[id]) + '</span>'
      + '</button>'
    ).join('');
  }

  /* ---------- Constructor por pestaña ---------- */

  function secResumen(d) {
    const u = d.user;
    const risk = d.risk;
    const rc = LEVEL_CLASS[risk.level] || 'bajo';
    const acc = d.account || {};
    const ageTxt = acc.ageDays != null
      ? acc.ageDays + ' dias'
      : (acc.created || acc.joined ? (acc.created || acc.joined) : 'sin dato publico');
    let h = '';
    /* Grid de identidad (4 celdas) — siempre visible */
    h += '<section class="rdo-sec">'
      + '<h3><span class="rdo-klabel">Identidad</span></h3>'
      + '<div class="rdo-idgrid">'
      + '<div class="rdo-idcell"><span>USERNAME</span><b>' + esc(u ? u.name : String(userId)) + '</b></div>'
      + '<div class="rdo-idcell"><span>@DISPLAY</span><b>' + esc(u ? u.displayName : '?') + '</b></div>'
      + '<div class="rdo-idcell"><span>USERID</span><b>' + esc(String(userId)) + '</b></div>'
      + '<div class="rdo-idcell"><span>ANTIGUEDAD</span><b>' + esc(ageTxt) + '</b></div>'
      + '</div>'
      + (acc.profileNames && acc.profileNames.length
          ? '<div class="rdo-enc">Nombres previos: '
            + esc(acc.profileNames.slice(0, 8).join(', ')) + '</div>'
          : '')
      + '</section>';
    /* Estado (presencia) con boton de sondeo inmediato (v1.8) */
    h += '<section class="rdo-sec">'
      + '<h3><span class="rdo-klabel">Estado (presencia)</span>'
      + '<button class="rdo-btn rdo-pres-poll" title="Sondea la presencia de este usuario ahora mismo">sondear</button></h3>'
      + presenceHtml(d.presence)
      + '</section>';
    /* Riesgo */
    h += '<section class="rdo-sec">'
      + '<h3><span class="rdo-klabel">Riesgo</span></h3>'
      + '<div class="rdo-risk ' + rc + '"><b>' + esc(risk.level) + '</b> ' + risk.score + '/100</div>'
      + '<div class="rdo-reasons">'
      + (risk.reasons.length ? risk.reasons.map(r =>
          '<div class="rdo-reason"><span class="rdo-chip">' + esc(r.code) + '</span> +'
          + r.points + ' <span class="rdo-dim">' + esc(r.detail) + '</span></div>'
        ).join('') : '<div class="rdo-dim">Sin senales activas.</div>')
      + '</div></section>';
    /* Cuenta (datos de perfil actual) */
    if (acc.created || acc.joined || (acc.profileNames && acc.profileNames.length)) {
      const names = (acc.profileNames || []).slice(0, 6).join(', ');
      h += '<section class="rdo-sec">'
        + '<h3><span class="rdo-klabel">Cuenta</span></h3>'
        + (acc.created || acc.joined
            ? '<div class="rdo-enc">Creada: ' + esc(acc.created || acc.joined)
              + (acc.ageDays != null ? ' · ' + acc.ageDays + ' dias' : '') + '</div>'
            : '')
        + (acc.playedTogetherUniverseId
            ? '<div class="rdo-enc">Universo frecuente (insights): '
              + acc.playedTogetherUniverseId + '</div>'
            : '')
        + (names ? '<div class="rdo-enc">Nombres previos (perfil): ' + esc(names) + '</div>' : '')
        + '</section>';
    }
    /* v1.13: HUELLA DE AVATAR (avatar.roblox.com): camiseta/pantalon por
       defecto + 0 items = cuenta recien creada o alt probable. Solo sale
       con dato publico; nunca bloquea el panel. */
    if (d.avatarMeta) {
      const am = d.avatarMeta;
      const verdict = am.fresh
        ? '<span class="rdo-badge">SIN PERSONALIZAR = ALT PROBABLE</span>'
        : '<span class="rdo-chip">avatar decorado</span>';
      const flags = [];
      if (am.defaultShirt) flags.push('camiseta por defecto');
      if (am.defaultPants) flags.push('pantalon por defecto');
      h += '<section class="rdo-sec">'
        + '<h3><span class="rdo-klabel">Huella de avatar</span></h3>'
        + '<div class="rdo-enc">' + verdict
        + ' <span class="rdo-dim">(' + esc(String(am.equipped)) + ' items equipados'
        + (am.emotes ? ' · ' + esc(String(am.emotes)) + ' emotes' : '')
        + (flags.length ? ' · ' + esc(flags.join(' + ')) : '') + ')</span></div>'
        + (am.sample && am.sample.length
          ? '<div class="rdo-enc">Equipa: '
            + esc(am.sample.map(a => a.name || ('tipo ' + a.type)).filter(Boolean).join(', '))
            + '</div>'
          : '')
        + '</section>';
    }
    return h;
  }

  function secAlts(d) {
    const members = d.chain.members.map(m =>
      '<span class="rdo-member">' + esc(m.username || m.userId) + '</span>'
    ).join('');
    const edges = d.chain.edges.map(e => {
      const other = Number(e.a) === userId ? e.b : e.a;
      const ev = (e.evidence && e.evidence[0]) || {};
      const det = ev.gapSeg != null
        ? ev.gapSeg + 's' + (ev.mismoJuego ? ' mismo juego' : '')
        : (ev.ownerId != null ? 'owner ' + ev.ownerId : (ev.note ? esc(ev.note) : relTime(e.ts)));
      /* v1.16: boton x para QUITAR la arista (corrige falsos positivos,
        p. ej. un DeepScan antiguo que guardo el vinculo equivocado). */
      return '<div class="rdo-edge"><span class="rdo-chip">' + esc(EDGE_LABEL[e.type] || e.type)
        + '</span><b>' + esc(other) + '</b><span class="rdo-dim">' + esc(det)
        + ' · x' + (e.hits || 1) + '</span>'
        + '<button class="rdo-btn rdo-edge-del" data-other="' + esc(String(other))
        + '" data-type="' + esc(String(e.type))
        + '" title="v1.16: quita ESTA arista del grafo (corrige falsos positivos). No borra notas ni tracking">x</button></div>';
    }).join('');
    return '<section class="rdo-sec">'
      + '<h3><span class="rdo-klabel">Alts (cadena)</span>' + (d.chain.engine
        ? '<span class="rdo-dim rdo-enginetag">' + esc(d.chain.engine === 'wasm' ? 'rust WASM' : 'rust JS') + '</span>' : '')
      + '</h3>'
      + '<div class="rdo-members">' + (members || '<span class="rdo-dim">Sin vinculos registrados.</span>') + '</div>'
      + edges
      /* v1.16: purga de aristas debiles (falsos positivos de versiones
         anteriores que SI se guardaban en el grafo). */
      + '<div class="rdo-btnrow"><button class="rdo-btn rdo-purge-weak"'
      + ' title="v1.16: limpia TODAS las aristas debiles del DeepScan que tocan a este usuario (favoritos, nombres, grupos pequenos, amigos mutuos, medallas). NO toca vinculos MANUALES, Bloxlink, switches de sesion, co-presencia ni Discord.">limpiar aristas debiles</button>'
      + '<span class="rdo-dim rdo-purge-status"></span></div>'
      + '<div class="rdo-linkrow">'
      + '<input class="rdo-input rdo-alt-target" placeholder="userId o username">'
      + '<input class="rdo-input rdo-alt-note" placeholder="nota (opcional)">'
      + '<button class="rdo-btn rdo-link-alt">Conectar Alt</button>'
      + '</div></section>'
      /* v1.7: pivoteo de alias (Maigret local) */
      + '<section class="rdo-sec">'
      + '<h3><span class="rdo-klabel">Pivotear alias (local)</span></h3>'
      + '<div class="rdo-linkrow">'
      + '<input class="rdo-input rdo-pivot-term" placeholder="alias, userId, snowflake o texto de nota">'
      + '<button class="rdo-btn rdo-pivot-run" title="Busca en el grafo de alts, notas, vinculos Discord, tracking/watchlist y usernames historicos">Pivotear</button>'
      + '</div>'
      + '<div class="rdo-pivot-out">' + pivotHtml(state.pivot) + '</div>'
      + '</section>';
  }

  function secHistorial(d, webOn) {
    const GRID = RDO.HISTORY_GRID;
    const totalPages = Math.max(1, Math.ceil(d.history.entries.length / GRID));
    if (state.page >= totalPages) state.page = 0;
    const slice = d.history.entries.slice(state.page * GRID, state.page * GRID + GRID);
    const cells = slice.map(e =>
      '<div class="rdo-cell" title="' + esc((e.name || 'Oculto') + ' · placeId ' + e.placeId) + '">'
      + (e.icon
          ? '<img src="' + esc(e.icon) + '" alt="">'
          : '<div class="rdo-cell-noimg">?</div>')
      + '<div class="rdo-cell-name' + (e.name ? '' : ' rdo-hidden') + '">' + esc(e.name || 'Oculto') + '</div>'
      + '<div class="rdo-cell-meta">' + e.count + ' vistas · ' + relTime(e.last) + '</div>'
      + '<div class="rdo-cell-src">' + esc(e.sources[0] || 'Caché 45d') + '</div>'
      + '</div>'
    ).join('');
    /* v1.4: resumen EN LOTE del historial 45d (agregado por rust-core) */
    const sum = d.history.summary;
    const sumLine = (sum && sum.unique != null)
      ? '<div class="rdo-dim rdo-sumline">unicos: ' + sum.unique
        + ' · avistamientos: ' + sum.sightings
        + (sum.top ? ' · top: ' + esc(sum.top.name) + ' (' + sum.top.count + ')' : '')
        + '</div>'
      : '';
    let h = '<section class="rdo-sec">'
      + '<h3><span class="rdo-klabel">Historial 45d (' + d.history.total + ')</span>'
      + (totalPages > 1
          ? '<span class="rdo-pager">'
            + '<button class="rdo-btn rdo-prev"' + (state.page === 0 ? ' disabled' : '') + '>&lt;</button>'
            + (state.page + 1) + '/' + totalPages
            + '<button class="rdo-btn rdo-next"' + (state.page >= totalPages - 1 ? ' disabled' : '') + '>&gt;</button>'
            + '</span>'
          : '')
      + '</h3>'
      + sumLine
      + (cells ? '<div class="rdo-grid">' + cells + '</div>'
               : '<div class="rdo-dim">Sin avistamientos todavia. Vigilando presencia...</div>')
      + '</section>';
    /* v1.6: linea de tiempo SOLO en modo web */
    if (webOn) {
      const tr = d.track || { tracked: false };
      h += '<section class="rdo-sec rdo-webonly">'
        + '<h3><span class="rdo-klabel">Linea de tiempo (tracking + autosave en disco)</span></h3>'
        + (tr.tracked
            ? '<div class="rdo-enc">TRACKING ACTIVO desde ' + esc(relTime(tr.since))
              + ' · cada cambio (join/leave/juego/badge) se guarda en IndexedDB, solo deltas, poda 45 dias</div>'
            : '<div class="rdo-enc">Sin tracking: la extension no esta recopilando esta cuenta.</div>')
        + '<div class="rdo-btnrow">'
        + '<button class="rdo-btn rdo-accent rdo-track">' + (tr.tracked ? 'Dejar de trackear' : 'Trackear usuario') + '</button>'
        + '<button class="rdo-btn rdo-tl-build">Reconstruir linea (badges)</button>'
        + '<button class="rdo-btn rdo-tl-load">Ver eventos guardados</button>'
        + '</div>'
        + '<div class="rdo-tl-list">' + timelineHtml(state.timeline) + '</div>'
        + '</section>';
    }
    return h;
  }

  function secDiscord() {
    /* v1.5: tarjeta Discord (OSINT) — subvistas Perfil/Servidores/
       Conexiones/Reseñas + config del conector. El contenido de la
       subvista lo pinta restoreDisc()/renderDiscView() tras montar. */
    return '<section class="rdo-sec rdo-sec-disc">'
      + '<h3><span class="rdo-klabel">Discord (OSINT)</span></h3>'
      + '<div class="rdo-linkrow">'
      + '<input class="rdo-input rdo-disc-id" placeholder="Discord ID (snowflake)" inputmode="numeric">'
      + '<button class="rdo-btn rdo-disc-search" title="Consulta la fuente configurada; la fecha de creacion se calcula en local desde el ID">Buscar</button>'
      + '<button class="rdo-btn rdo-disc-review" title="v1.16: SOLO REVISAR — revisa el ID completo (creacion exacta al milisegundo, fuente, vinculos existentes, notas) SIN guardar ni vincular nada al dossier">Solo revisar</button>'
      + '<button class="rdo-btn rdo-disc-decode" title="Decodifica el ID: fecha exacta de creacion al milisegundo + worker/proceso/incremento. Calculo local, cero consultas">Decodificar</button>'
      + '<button class="rdo-btn rdo-disc-sandbox" title="v1.16: METODO SANDBOX — abre una card con baseplate 4x4 negra donde conectas los conectores visualmente (clic celda + clic celda = conector guardado)">Sandbox</button>'
      + '<button class="rdo-btn rdo-disc-link" title="Guarda el vinculo en chrome.storage.local; sale en el dossier">Vincular</button>'
      + '<button class="rdo-btn rdo-disc-unlink" title="Quita el vinculo de este perfil">Quitar</button>'
      + '</div>'
      + '<div class="rdo-disc-status rdo-dim"></div>'
      + '<div class="rdo-disc-review-out"></div>'
      + '<div class="rdo-disc-decode-out"></div>'
      + '<div class="rdo-dtabs">'
      + '<button class="rdo-dtab" data-tab="perfil">Perfil</button>'
      + '<button class="rdo-dtab" data-tab="servidores">Servidores</button>'
      + '<button class="rdo-dtab" data-tab="conexiones">Conexiones</button>'
      + '<button class="rdo-dtab" data-tab="resenas">Rese\u00f1as</button>'
      + '</div>'
      + '<div class="rdo-dview"></div>'
      + '<details class="rdo-dcfg">'
      + '<summary>Config del conector (perfil y resenas)</summary>'
      + '<label class="rdo-cfg-check"><input type="checkbox" class="rdo-cfg-pub"> usar fuente publica por defecto (japi.rest, OPT-IN: activa consultas a ese tercero)</label>'
      + '<input class="rdo-input rdo-cfg-user" placeholder="Endpoint de perfil con {id} (ej. https://japi.rest/discord/v1/user/{id})">'
      + '<textarea class="rdo-note rdo-cfg-ta rdo-cfg-user-h" rows="2" placeholder="Cabeceras del perfil, una por linea: Nombre: valor"></textarea>'
      + '<input class="rdo-input rdo-cfg-reviews" placeholder="Endpoint de resenas con {id} (opcional)">'
      + '<textarea class="rdo-note rdo-cfg-ta rdo-cfg-reviews-h" rows="2" placeholder="Cabeceras de resenas, una por linea: Nombre: valor"></textarea>'
      + '<div class="rdo-btnrow"><button class="rdo-btn rdo-cfg-save">Guardar config</button></div>'
      + '<div class="rdo-dim rdo-cfg-hint">Sin self-bots ni tokens de usuario de Discord: solo endpoints publicos o conectores propios. La config vive en chrome.storage.local y se envia SOLO a tu endpoint.</div>'
      + '</details>'
      + '</section>';
  }

  function secGrupos(d) {
    /* v1.8: los grupos muestran su ICONO (thumbnails.roblox.com/v1/groups/
       icons, por lotes desde el engine). Sin icono publico se pinta la
       inicial del nombre. Nombre enlazado a la pagina del grupo.
       v1.13: el RANGO NUMERICO se pinta siempre y con chip destacado cuando
       >= 200 (255 = OWNER): afiliacion real de administracion/propiedad. */
    const grps = d.groups.all.map(g => {
      const ini = String(g.name || '?').trim().charAt(0).toUpperCase();
      const isOwner = g.rank === 255;
      const isHigh = g.rank != null && g.rank >= RDO.HIGH_RANK_MIN && !isOwner;
      const rankChip = (isOwner
        ? '<span class="rdo-badge">RANGO 255 · OWNER</span>'
        : (isHigh
          ? '<span class="rdo-badge">RANGO ' + esc(String(g.rank)) + ' · ADMIN</span>'
          : ''))
        + (g.locked ? '<span class="rdo-chip">BLOQUEADO</span>' : '');
      const rankTxt = g.rank != null && !isOwner && !isHigh ? ' · rango ' + esc(String(g.rank)) : '';
      return '<div class="rdo-grp' + (g.flagged || rankChip ? ' rdo-flagged' : '') + '">'
        + (g.iconUrl
            ? '<img class="rdo-gicon" src="' + esc(g.iconUrl) + '" alt="" loading="lazy">'
            : '<div class="rdo-gicon rdo-gicon-noimg">' + esc(ini) + '</div>')
        + '<div class="rdo-grp-main">'
        + '<a class="rdo-grp-name" href="https://www.roblox.com/groups/' + esc(String(g.id))
        + '" target="_blank" rel="noopener noreferrer">' + esc(g.name) + '</a> '
        + (g.flagged ? '<span class="rdo-badge">MARCADO</span>' : '')
        + rankChip
        + '<span class="rdo-dim rdo-grp-meta">#' + esc(String(g.id))
        + (g.memberCount != null ? ' · ' + esc(String(g.memberCount)) + ' miembros' : '')
        + (g.role ? ' · rol ' + esc(g.role) : '')
        + rankTxt
        + (g.ownerId ? ' · owner ' + esc(String(g.ownerId)) : '')
        + (g.flagged ? ' · ' + esc(g.flagSource || 'local') : '') + '</span>'
        /* v1.15: intel de grupo BAJO DEMANDA (renames + juegos publicos):
           no consulta nada al abrir la ficha, solo al pulsar el boton. */
        + (g.id != null ? ' <button class="rdo-btn rdo-gintel-btn" data-gid="' + esc(String(g.id))
          + '" title="v1.15: renames del grupo (rebranding) + juegos publicos asociados con favoritos">intel</button>' : '')
        + '</div>'
        + (g.id != null ? '<div class="rdo-gintel-out" data-gout="' + esc(String(g.id)) + '"></div>' : '')
        + '</div>';
    }).join('');
    const detalle = (d.groups.flaggedDetail || []).length
      ? '<div class="rdo-dim">Marcados: ' + esc(d.groups.flaggedDetail.join(', ')) + '</div>'
      : '';
    /* v1.14: resumen de afiliacion real arriba de la lista + grupo PRINCIPAL */
    const primary = d.groups.primary;
    const primaryLine = primary
      ? '<div class="rdo-enc">Grupo principal: <b>' + esc(primary.name || ('#' + primary.groupId))
        + '</b>' + (primary.rank != null ? ' <span class="rdo-dim">(rango ' + esc(String(primary.rank))
          + (primary.role ? ' · ' + esc(primary.role) : '') + ')</span>' : '')
        + ' <span class="rdo-dim">· marcado por el propio objetivo</span></div>'
      : '';
    const highSummary = (d.groups.highRoles || []).length
      ? '<div class="rdo-enc">Afiliacion real (rango &gt;= ' + esc(String(RDO.HIGH_RANK_MIN))
        + '): <b>' + esc(String(d.groups.highRoleCount)) + '</b> · '
        + esc(d.groups.highRoles.map(g =>
            g.name + ' (' + g.rank
            + (g.rolesAbove != null ? ', a ' + g.rolesAbove + ' rol/es del owner' : '')
            + ')').join('; '))
        + '</div>'
      : '';
    const lockedSummary = d.groups.lockedCount
      ? '<div class="rdo-enc">Grupos bloqueados/cerrados: <b>' + esc(String(d.groups.lockedCount))
        + '</b> <span class="rdo-dim">(membresia oculta en la vista normal de la comunidad)</span></div>'
      : '';
    return '<section class="rdo-sec">'
      + '<h3><span class="rdo-klabel">Grupos (' + d.groups.all.length + ')</span>'
      + (d.groups.flaggedCount ? '<span class="rdo-badge">' + d.groups.flaggedCount + ' MARCADOS</span>' : '')
      + (d.groups.highRoleCount ? '<span class="rdo-badge">' + d.groups.highRoleCount + ' ALTO RANGO</span>' : '')
      + '</h3>'
      /* v1.16: el orden ya no es el arbitrario de la API */
      + '<div class="rdo-dim rdo-dsrc">orden: marcados → owner/admin (rango alto) → tamano de la comunidad → A-Z</div>'
      + primaryLine
      + highSummary
      + lockedSummary
      + (grps || '<div class="rdo-dim">Sin grupos publicos.</div>')
      + detalle
      + '</section>';
  }

  function secRed(d) {
    const enc = d.encounters.map(x =>
      '<div class="rdo-enc"><b>' + esc(x.name) + '</b> en ' + x.placeId
      + ' · ' + relTime(x.ts) + ' · x' + (x.count || 1) + '</div>'
    ).join('');
    return '<section class="rdo-sec">'
      + '<h3><span class="rdo-klabel">Encuentros</span>'
      + '<button class="rdo-btn rdo-scan" title="Escanear servidores del ultimo juego visto">escanear</button></h3>'
      + (enc || '<div class="rdo-dim">Sin coincidencias de servidor registradas.</div>')
      + '</section>'
      + '<section class="rdo-sec">'
      + '<h3><span class="rdo-klabel">Red social</span>'
      + '<button class="rdo-btn rdo-full-toggle" title="v1.12 edicion testers: ON = lista publica completa en pantalla y exportaciones (sin friccion). OFF = modo estricto v1.11: solo cruce con expediente; revelar exige justificacion + consentimiento + auditoria y jamas se exporta.">modo completo: ' + (d.cfg && d.cfg.fullSocial ? 'ON' : 'OFF') + '</button>'
      + '<button class="rdo-btn rdo-graph-run" data-fmt="json" title="Grafo de relaciones (idea BloxFinder): amigos + cadena de alts como JSON de nodos/aristas para Obsidian o cualquier herramienta de grafos">grafo .json</button>'
      + '<button class="rdo-btn rdo-graph-run" data-fmt="md" title="Grafo de relaciones como Markdown con [[wikilinks]]: abrelo en Obsidian y activa la vista de grafo">grafo .md</button>'
      + '</h3>'
      /* v1.10: counts PUBLICOS (friends/count, followers/count,
         followings/count: salen aunque la lista de amigos sea privada). */
      + (d.social && (d.social.friends != null || d.social.followers != null || d.social.followings != null)
          ? '<div class="rdo-enc">Amigos: <b>' + esc(String(d.social.friends == null ? '?' : d.social.friends))
            + '</b> · Seguidores: <b>' + esc(String(d.social.followers == null ? '?' : d.social.followers))
            + '</b> · Seguidos: <b>' + esc(String(d.social.followings == null ? '?' : d.social.followings)) + '</b></div>'
          : '<div class="rdo-dim">Counts sociales no disponibles.</div>')
      /* v1.15: enlaces sociales PUBLICOS del propio objetivo (componente
         SocialLinks de profile-platform, mismo POST que About): materia
         prima del pivoteo tipo Maigret. Solo https, solo lo publicado. */
      + ((d.account && d.account.socialLinks && d.account.socialLinks.length)
          ? '<div class="rdo-enc">Enlaces sociales (publicos): '
            + d.account.socialLinks
              .filter(sl => /^https:/i.test(sl.url || ''))
              .map(sl => '<a class="rdo-grp-name" href="' + esc(sl.url)
                + '" target="_blank" rel="noopener noreferrer">' + esc(sl.type || 'enlace') + '</a>')
              .join(' · ')
            + '</div>'
          : '')
      /* v1.11/1.12: amigos. MODO COMPLETO (edicion testers, cfg.fullSocial):
         lista publica entera en pantalla (cap FRIENDS_PANEL_CAP) y en el
         grafo/dossier, sin friccion. MODO ESTRICTO (v1.11): solo cruce con
         el expediente + flujo de revelacion excepcional con auditoria. */
      + (d.friends && d.friends.count != null
          ? ((d.friends.fullMode && d.friends.full)
              ? '<div class="rdo-enc">Lista completa (MODO COMPLETO): <b>'
                + esc(String(d.friends.full.total)) + '</b> amigos publicos'
                + ' <span class="rdo-dim">(vision en la ZONA DE AMIGOS de abajo'
                + ' · en el grafo/dossier: todos)</span></div>'
              : '')
            /* v1.16: zona de amigos filtrable (render por tandas) en lugar
               del blob de nombres: ver amigos sin salir del panel. */
            + friendsZoneHtml(d)
            + '<div class="rdo-enc">Cruce con tu expediente: <b>' + esc(String(d.friends.knownCount))
            + '</b> de ' + esc(String(d.friends.count)) + ' amigos'
            + (d.friends.hiddenCount > 0
              ? ' <span class="rdo-dim">· ' + esc(String(d.friends.hiddenCount))
                + ' sin rol en tu expediente</span>' : '')
            + '</div>'
            + ((d.friends.crossed || []).length
              ? d.friends.crossed.slice(0, 12).map(f =>
                  '<div class="rdo-pivot-item"><span class="rdo-chip">'
                  + esc((f.roles || []).map(r => KNOWN_ROLES[r] || r).join(' + ')) + '</span>'
                  + '<b>' + esc(f.name) + '</b> <span class="rdo-dim">#' + esc(String(f.id)) + '</span></div>'
                ).join('')
              : '<div class="rdo-dim">Ningun amigo cruza con tu expediente todavia.</div>')
          : '<div class="rdo-dim">Lista de amigos privada (el count publico sigue disponible arriba).</div>')
      + (d.friends && d.friends.fullMode
          ? '<div class="rdo-dim">MODO COMPLETO activo (edicion testers): la lista publica sale arriba y en las exportaciones sin friccion. Si los testers piden privacidad, pica "modo completo: OFF" y vuelve el flujo estricto v1.11 (justificacion + consentimiento + auditoria, sin exportacion).</div>'
          : '')
      /* v1.11: flujo de REVELACION excepcional — SOLO en modo estricto
         (con modo completo la lista ya sale arriba sin friccion). */
      + (d.friends && d.friends.fullMode
          ? ''
          : '<div class="rdo-fr-box">'
      + '<div class="rdo-dim">La extension no muestra ni exporta la lista completa por defecto: protege a los amigos del objetivo (personas inocentes, posibles victimas del mismo agresor). Revelarla es un acto de investigacion limitado y auditable.</div>'
      + (state.fr.revealed
          ? (state.fr.revealed.private
              ? '<div class="rdo-enc">Revelado ' + esc(state.fr.revealedAt || '') + ': <span class="rdo-dim">la lista de amigos de este objetivo es PRIVADA (403): no hay datos que revelar.</span></div>'
              : '<div class="rdo-enc"><b>Revelado ' + esc(state.fr.revealedAt || '')
            + ' (solo pantalla, NO exportable):</b> '
            + esc(state.fr.revealed.list.slice(0, 30).map(f => f.name + ' #' + f.id).join(', '))
            + (state.fr.revealed.list.length > 30
              ? ' … +' + esc(String(state.fr.revealed.list.length - 30)) + ' mas' : '')
            + (state.fr.revealed.total != null && state.fr.revealed.total > state.fr.revealed.cap
              ? ' <span class="rdo-dim">(tope ' + esc(String(state.fr.revealed.cap)) + ')</span>' : '')
            + '</div>')
            + '<div class="rdo-dim rdo-dsrc">' + esc(state.fr.revealed.note) + '</div>'
            + '<div class="rdo-dim rdo-dsrc">Justificacion registrada: ' + esc(state.fr.revealed.reason) + '</div>'
          : '')
      + (state.fr.armed
          ? '<textarea class="rdo-fr-reason" rows="2" placeholder="Justificacion obligatoria (min 10 caracteres): caso abierto, objetivo y por que la lista es necesaria...">' + esc(state.fr.reason || '') + '</textarea>'
            + '<div class="rdo-btnrow"><button class="rdo-btn rdo-accent rdo-fr-confirm">Confirmar revelacion (auditable)</button>'
            + '<button class="rdo-btn rdo-fr-cancel">Cancelar</button></div>'
          : '<div class="rdo-btnrow"><button class="rdo-btn rdo-fr-reveal" title="Consentimiento con caducidad + justificacion escrita + registro de auditoria local. La lista nunca se exporta a archivos.">Revelar lista completa (excepcional)</button></div>')
      + '<div class="rdo-dim rdo-fr-status">'
      + (state.fr.revealed ? 'Ultima revelacion registrada en la auditoria local. El consentimiento expira a los 15 min.' : '')
      + '</div>'
      + '</div>')
      /* v1.13: medallas con ESTADO. "0 medallas" solo significa cero real;
         un 403 muestra PRIVADO y un timeout de 3 s muestra SIN RESPUESTA
         (no implica cero ni privado). */
      + (d.badges.private === true
          ? '<div class="rdo-enc">Medallas: <b>PRIVADAS</b> <span class="rdo-dim">(403: el objetivo oculta sus badges/inventario; el cruce de medallas queda sin dato)</span></div>'
          : (d.badges.slow === true && !d.badges.count
            ? '<div class="rdo-enc">Medallas: <b>sin respuesta</b> <span class="rdo-dim">(abortado a los ' + esc(String(RDO.FETCH_TIMEOUT_MS / 1000)) + 's; reabre el panel para reintentar)</span></div>'
            : '<div class="rdo-enc">Medallas publicas: ' + d.badges.count
              + (d.badges.top && d.badges.top.length ? ' · ' + esc(d.badges.top.slice(0, 4).join(', ')) : '') + '</div>'))
      + '<div class="rdo-dim rdo-graph-status"></div>'
      + '</section>'
      /* v1.10: juegos creados (games/v2 publico): huella de desarrollador.
         Un juego con visitas dice DONDE estuvo activo incluso si la
         presencia esta oculta por privacidad. */
      + '<section class="rdo-sec">'
      + '<h3><span class="rdo-klabel">Juegos creados (' + (d.createdGames || []).length + ')</span></h3>'
      + ((d.createdGames || []).length
          ? d.createdGames.slice(0, 12).map(g =>
              '<div class="rdo-enc">'
              + (g.icon ? '<img class="rdo-gicon" src="' + esc(g.icon) + '" alt="" loading="lazy">' : '')
              + '<b>' + esc(g.name || ('universe ' + (g.id != null ? g.id : '?'))) + '</b>'
              + '<span class="rdo-dim"> · ' + esc(String(g.placeVisits || 0)) + ' visitas'
              + (g.updated ? ' · actualizado ' + esc(String(g.updated).slice(0, 10)) : '')
              + (g.rootPlaceId ? ' · place ' + esc(String(g.rootPlaceId)) : '') + '</span>'
              /* v1.15: favoritesCount del universo + media (games/v1), bajo demanda */
              + (g.id != null ? ' <button class="rdo-btn rdo-gfav-btn" data-uid="' + esc(String(g.id))
                + '" title="v1.15: favoritos del universo (games/v1 favorites/count) + media">favoritos</button>' : '')
              + '</div>'
              + (g.id != null ? '<div class="rdo-gfav-out" data-uout="' + esc(String(g.id)) + '"></div>' : '')
            ).join('')
          : '<div class="rdo-dim">Sin juegos publicos creados.</div>')
      + '</section>'
      + '<section class="rdo-sec">'
      + '<h3><span class="rdo-klabel">Amigos y medallas</span></h3>'
      + '<div class="rdo-dim">'
      + ((d.cfg && d.cfg.fullSocial)
        ? 'MODO COMPLETO activo: el grafo y el dossier exportables incluyen la lista publica completa de amigos (marcada como tal en el archivo). Pica "modo completo: OFF" para volver al modo estricto (cruce + revelacion auditable, sin exportacion).'
        : 'Modo estricto: el grafo y el dossier SOLO llevan amigos del expediente + cadena de alts; la lista completa jamas sale en archivos (minimizacion de terceros).')
      + '</div>'
      + '</section>';
  }

  /* v1.10: resumen del inventario bajo demanda. private:true = el objetivo
     tiene privacidad activa (403 confirmado); private:null = fallo distinto
     (sin dato); count:number = inventario publico con muestra de nombres
     reales que devuelve la propia API. */
  function inventoryHtml(inv) {
    if (!inv || !Array.isArray(inv.types)) return '<div class="rdo-dim">Sin escanear todavia.</div>';
    const rows = inv.types.map(t => {
      const label = 'tipo ' + t.type;
      if (t.private === true) return '<div class="rdo-enc">' + esc(label) + ' · <span class="rdo-dim">privado (403)</span></div>';
      if (t.private === false && t.count != null) {
        const names = (t.sample || []).map(x => x.name).filter(Boolean).slice(0, 5).join(', ');
        return '<div class="rdo-enc">' + esc(label) + ' · <b>' + esc(String(t.count)) + '</b> items'
          + (names ? ' · ' + esc(names) : '') + '</div>';
      }
      return '<div class="rdo-enc">' + esc(label) + ' · <span class="rdo-dim">sin dato</span></div>';
    }).join('');
    const anyPublic = inv.types.some(t => t.private === false && t.count != null);
    const verdict = anyPublic
      ? ''
      : (inv.types.some(t => t.private === true)
          ? '<div class="rdo-dim">Inventario privado: sin datos publicos.</div>'
          : '<div class="rdo-dim">No se pudo leer el inventario (sin datos publicos).</div>');
    return rows + verdict;
  }

  /* ===== v1.15: renders de las consultas BAJO DEMANDA (intel de grupo,
     favoritos/media de universo y bundles de asset). Todo publico, sin
     datos de terceros; los estados no disponibles se reportan sin fingir
     ceros (mismo contrato que badges/inventario). */
  function groupIntelHtml(r) {
    if (!r) return '<div class="rdo-dim">Sin respuesta.</div>';
    const ren = (r.renames && r.renames.length)
      ? r.renames.map(x => '<div class="rdo-enc">Renombrado: <b>' + esc(x.name) + '</b>'
          + (x.ts ? ' <span class="rdo-dim">· ' + esc(new Date(x.ts).toISOString().slice(0, 10)) + '</span>' : '') + '</div>').join('')
      : '<div class="rdo-dim">Sin renames registrados (o historial no disponible).</div>';
    const games = (r.games && r.games.length)
      ? r.games.slice(0, 12).map(g =>
          '<div class="rdo-enc">'
          + '<b>' + esc(g.name || ('universe ' + (g.id != null ? g.id : '?'))) + '</b>'
          + '<span class="rdo-dim"> · ' + esc(String(g.placeVisits || 0)) + ' visitas'
          + (g.favorites != null ? ' · ' + esc(String(g.favorites)) + ' favoritos' : ' · favoritos ?')
          + (g.updated ? ' · actualizado ' + esc(String(g.updated).slice(0, 10)) : '')
          + '</span></div>').join('')
      : '<div class="rdo-dim">Sin juegos publicos asociados al grupo.</div>';
    return '<div class="rdo-dim">Renames del grupo (groups/v1 name-history):</div>' + ren
      + '<div class="rdo-dim">Juegos publicos del grupo (games/v2):</div>' + games;
  }

  function gameIntelHtml(r) {
    if (!r) return '<div class="rdo-dim">Sin respuesta.</div>';
    const fav = r.favorites != null
      ? '<div class="rdo-enc">Favoritos del universo: <b>' + esc(String(r.favorites)) + '</b>'
        + (r.favorites === 0 ? ' <span class="rdo-dim">· cero favoritos: juego decorativo o granja</span>' : '') + '</div>'
      : '<div class="rdo-dim">favoritesCount no disponible (403/timeout).</div>';
    const med = r.media
      ? '<div class="rdo-enc">Media del universo: <b>' + esc(String(r.media.count)) + '</b>'
        + (r.media.sample && r.media.sample.length
          ? ' <span class="rdo-dim">· ' + esc(r.media.sample.map(m => (m.type || 'media') + (m.target != null ? ' #' + m.target : '')).join(', ')) + '</span>' : '')
        + '</div>'
      : '<div class="rdo-dim">media no disponible (403/timeout).</div>';
    return fav + med;
  }

  function bundlesHtml(r) {
    if (!r) return '<div class="rdo-dim">Sin respuesta.</div>';
    if (!r.count) return '<div class="rdo-dim">No pertenece a ningun bundle.</div>';
    return '<div class="rdo-enc">Pertenece a <b>' + esc(String(r.count)) + '</b> bundle(s): '
      + esc((r.sample || []).map(b => b.name || ('#' + b.id)).join(', ')) + '</div>'
      + '<div class="rdo-dim">Los bundles de evento indican cuando se obtuvo el item (huella temporal para cruzar alts).</div>';
  }

  function secExtras(d, webOn) {
    /* Bloxlink */
    const blx = d.bloxlink.map(b => {
      const users = (b.discordUsers || []).map(x =>
        '<span class="rdo-dim">snowflake ' + esc(x.id) + (x.creado ? ' (' + x.creado + ')' : '') + '</span>'
      ).join(' ');
      return '<div class="rdo-blx"><span class="rdo-chip">guild ' + esc(b.guildId) + '</span> '
        + (b.ok ? (b.linked ? 'vinculado ' + users : 'sin registro') : 'error ' + esc(String(b.status))) + '</div>';
    }).join('');
    let h = '<section class="rdo-sec">'
      + '<h3><span class="rdo-klabel">Bloxlink</span></h3>'
      + (blx || '<div class="rdo-dim">Sin guilds configurados (popup &gt; Bloxlink).</div>')
      + '</section>';
    /* Linea base */
    const bl = d.baseline || { pinned: false, alerts: [] };
    if (bl.pinned) {
      const alerts = (bl.alerts || []).map(a =>
        '<div class="rdo-alert">' + esc(a.msg) + '</div>'
      ).join('') || '<div class="rdo-dim">Sin cambios desde la linea base (' + relTime(bl.ts) + ').</div>';
      h += '<section class="rdo-sec">'
        + '<h3><span class="rdo-klabel">Linea base (' + relTime(bl.ts) + ')</span>'
        + '<button class="rdo-btn rdo-base-pin" title="Re-fijar con el estado actual">re-fijar</button>'
        + '<button class="rdo-btn rdo-base-unpin" title="Quitar linea base">quitar</button></h3>'
        + alerts + '</section>';
    } else {
      h += '<section class="rdo-sec">'
        + '<h3><span class="rdo-klabel">Linea base</span></h3>'
        + '<button class="rdo-btn rdo-base-pin">Fijar linea base</button>'
        + '<div class="rdo-dim">Guarda el estado actual y avisa cuando cambie algo del objetivo.</div>'
        + '</section>';
    }
    /* v1.6: DeepScan SOLO en modo web */
    if (webOn) {
      h += '<section class="rdo-sec rdo-webonly">'
        + '<h3><span class="rdo-klabel">Alts profundos (DeepScan, funciona offline)</span></h3>'
        + '<div class="rdo-dim">Cruza huellas estaticas publicas: amigos mutuos, grupos &lt;50 miembros, badges con fecha proxima (&lt;7 dias), favoritos y usernames historicos. No depende de que la cuenta este conectada.</div>'
        + '<div class="rdo-btnrow"><button class="rdo-btn rdo-accent rdo-deep-scan">Escanear alts profundos</button></div>'
        + '<div class="rdo-deep-list">' + deepHtml(state.deep) + '</div>'
        + '</section>';
    }
    /* Nota del moderador */
    h += '<section class="rdo-sec">'
      + '<h3><span class="rdo-klabel">Nota del moderador</span></h3>'
      + '<textarea class="rdo-note" rows="2" placeholder="Contexto, sospechas, evidencia...">' + esc(d.notes) + '</textarea>'
      + '<button class="rdo-btn rdo-save-note">Guardar nota</button>'
      + '</section>';
    /* v1.10: inventario BAJO DEMANDA (inventory/v2). No consulta nada al
       abrir: solo al pulsar el boton. Si el objetivo tiene el inventario
       privado (403) se reporta como tal y no se reintenta.
       v1.14: can-view-inventory decide primero — con privacidad confirmada
       no se dispara el escaneo de 5 tipos (cortocircuito en el engine). */
    h += '<section class="rdo-sec">'
      + '<h3><span class="rdo-klabel">Inventario (bajo demanda)</span>'
      + '<button class="rdo-btn rdo-inv-scan">escanear inventario</button></h3>'
      + '<div class="rdo-dim">Solo sale si el objetivo tiene el inventario publico. Ante privacidad se reporta "privado" sin reintentar.</div>'
      + '<div class="rdo-inv-out">' + inventoryHtml(state.inventory) + '</div>'
      + '</section>';
    /* v1.16: CARD DE MEDALLAS COMPLETA (pedido del usuario: "una pequena
       card donde se carguen todos los emblemas ordenaditos sin lag ni
       freeze ni perdida de RAM"). Paginacion por cursor (tandas de
       BADGES_CARD_PAGE), render por tandas de 30 filas, filtro local y
       tope duro de filas en el DOM: nunca se pinta la lista entera. */
    h += '<section class="rdo-sec">'
      + '<h3><span class="rdo-klabel">Medallas (card completa)</span>'
      + '<button class="rdo-btn rdo-bdg-load" title="v1.16: carga todas las medallas publicas ordenadas (mas nuevas primero), por tandas: sin lag ni freeze">cargar medallas</button></h3>'
      + '<div class="rdo-dim">Todas las medallas publicas ordenadas (nuevas primero), paginadas por tandas de ' + esc(String(RDO.BADGES_CARD_PAGE))
      + ' y renderizadas por tandas de 30: cero freeze, RAM plana. Filtro por nombre/id incluido. Si el objetivo las tiene privadas (403) se reporta sin fingir ceros.</div>'
      + '<div class="rdo-bdg-card"' + (state.bdg.opened ? '' : ' hidden') + '>'
      + '<div class="rdo-bdg-head">'
      + '<input class="rdo-input rdo-bdg-filter" placeholder="filtrar por nombre o #id" value="' + esc(state.bdg.filter) + '">'
      + '<span class="rdo-dim rdo-bdg-count"></span>'
      + '</div>'
      + '<div class="rdo-bdg-list"></div>'
      + '<div class="rdo-dim rdo-bdg-status">'
      + (state.bdg.opened
          ? (state.bdg.done ? state.bdg.items.length + ' medallas cargadas (fin de lista).' : state.bdg.items.length + ' medallas cargadas · scroll al final para mas.')
          : 'Pica "cargar medallas" para traer la primera tanda.')
      + '</div>'
      + '</div>'
      + '</section>';
    /* v1.14: gamepasses VISIBLES (apis game-passes) — huella de inversion:
       pases comprados delatan juegos donde jugo o gasto Robux. */
    const gp = d.gamePasses || { count: null, private: null, sample: [] };
    h += '<section class="rdo-sec">'
      + '<h3><span class="rdo-klabel">Gamepasses visibles</span></h3>'
      + (gp.private === true
        ? '<div class="rdo-dim">Privados (401/403): el objetivo oculta sus pases.</div>'
        : (gp.count
          ? gp.sample.map(p => '<div class="rdo-enc">'
              + (p.icon ? '<img class="rdo-gicon" src="' + esc(p.icon) + '" alt="" loading="lazy">' : '')
              + '<b>' + esc(p.name || ('pass #' + p.id)) + '</b>'
              + (p.price != null ? ' <span class="rdo-dim">· ' + esc(String(p.price)) + ' R$</span>' : '')
              + '</div>').join('')
              + (gp.count > gp.sample.length ? '<div class="rdo-dim">… +' + esc(String(gp.count - gp.sample.length)) + ' mas</div>' : '')
          : '<div class="rdo-dim">Sin gamepasses visibles.</div>'))
      + '</section>';
    /* v1.14: coleccionables/LIMITADOS visibles (inventory/v1) — huella
       economica con serial numbers: el mismo limitado raro en dos cuentas
       es de las senales mas fuertes de mismo dueno. */
    const col = d.collectibles || { count: null, private: null, sample: [] };
    h += '<section class="rdo-sec">'
      + '<h3><span class="rdo-klabel">Coleccionables (limitados)</span></h3>'
      + (col.private === true
        ? '<div class="rdo-dim">Privados (403): el objetivo oculta sus coleccionables.</div>'
        : (col.count
          ? col.sample.map(c => '<div class="rdo-enc"><b>' + esc(c.name || ('asset ' + (c.assetId != null ? c.assetId : '?')))
              + '</b>' + (c.serialNumber != null ? ' <span class="rdo-dim">· serial ' + esc(String(c.serialNumber)) + '</span>' : '')
              /* v1.15: bundles que contienen el asset (catalog/v1), bajo demanda */
              + (c.assetId != null ? ' <button class="rdo-btn rdo-bundles-btn" data-aid="' + esc(String(c.assetId))
                + '" title="v1.15: bundles que contienen este asset (items de evento = huella temporal)">bundles</button>' : '')
              + '</div>'
              + (c.assetId != null ? '<div class="rdo-bundles-out" data-aout="' + esc(String(c.assetId)) + '"></div>' : '')
            ).join('')
              + (col.count > col.sample.length ? '<div class="rdo-dim">… +' + esc(String(col.count - col.sample.length)) + ' mas (primera pagina de 50)</div>' : '')
          : '<div class="rdo-dim">Sin coleccionables visibles (o inventario privado).</div>'))
      + '</section>';
    /* v1.14: chequeo MANUAL de posesion de un item concreto (inventory/v1
       items/{type}/{id}): dos cuentas que comparten un item identificador
       raro = mismo dueno. Herramienta de verificacion puntual. */
    h += '<section class="rdo-sec">'
      + '<h3><span class="rdo-klabel">¿Posee este item?</span></h3>'
      + '<div class="rdo-linkrow">'
      + '<select class="rdo-input rdo-item-type">'
      + RDO.INVENTORY_ITEM_TYPES.map(t => '<option' + (t === 'Asset' ? ' selected' : '') + '>' + t + '</option>').join('')
      + '</select>'
      + '<input class="rdo-input rdo-item-id" placeholder="itemId (ej. 1029099)">'
      + '<button class="rdo-btn rdo-item-check">Comprobar</button>'
      + '</div>'
      + '<div class="rdo-dim rdo-item-out">Comprueba si el objetivo posee un item concreto (Asset/GamePass/Badge): util para cruzar items identificadores entre cuentas de una cadena de alts.</div>'
      + '</section>';
    /* v1.14: diagnostico de sesion del investigador (users/authenticated):
       explica por que presence/CSRF funciona o no. Solo lee TU cuenta. */
    h += '<section class="rdo-sec">'
      + '<h3><span class="rdo-klabel">Diagnostico de sesion</span>'
      + '<button class="rdo-btn rdo-session-check">comprobar</button></h3>'
      + '<div class="rdo-dim rdo-session-out">Comprueba si TU navegador tiene sesion de Roblox activa (users/authenticated): sin ella, presence/CSRF y las llamadas con cookie devuelven 401.</div>'
      + '</section>';
    /* Dossier */
    h += '<section class="rdo-sec">'
      + '<h3><span class="rdo-klabel">Dossier</span></h3>'
      + '<div class="rdo-btnrow">'
      + '<button class="rdo-btn rdo-dossier-md">MD (Discord)</button>'
      + '<button class="rdo-btn rdo-dossier-txt">TXT</button>'
      + '<button class="rdo-btn rdo-dossier-json">JSON</button>'
      + '</div></section>';
    return h;
  }

  function render() {
    if (state.loading) return;
    const d = state.data;
    if (!d) {
      body.innerHTML = '<div class="rdo-empty">No se pudo cargar. Pulsa R o revisa el popup.</div>';
      return;
    }
    const u = d.user;
    sub.textContent = u
      ? u.displayName + ' (@' + u.name + ') · id ' + userId
      : 'id ' + userId;

    /* v1.4: variable CSS de intensidad del riesgo, calculada por la curva
       de cpp-math (Bridge.intensity en el engine). La consume el tema
       monocromo para el glow de la placa de riesgo. */
    const glow = d.ui && d.ui.riskGlow != null ? Number(d.ui.riskGlow) : 0;
    panel.style.setProperty('--rdo-glow', String(glow));

    /* v1.6: clase de interfaz extendida en el panel (la del modal la pone
       ui.js con el mismo cfg) */
    const webOn = !!(d.cfg && d.cfg.webMode);
    panel.classList.toggle('rdo-web', webOn);

    /* v1.4: barra de acciones del Grid 4x4 + insignia del motor nativo
       (siempre visible, sobre el layout de pestañas) */
    const ws = d.wasm || { status: { rust: 'js', cpp: 'js' } };
    const wasmOn = ws.status.rust === 'wasm' || ws.status.cpp === 'wasm';
    const actionbar = '<div class="rdo-actionbar">'
      + '<button class="rdo-btn rdo-accent rdo-connect-alt" title="Crea un vinculo bidireccional persistente con nota">Conectar Alt</button>'
      + '<button class="rdo-btn rdo-accent rdo-copy-dossier" title="Copia el dossier estructurado para pegar en reportes/Discord">Copiar Dossier</button>'
      + '<span class="rdo-wasm-badge' + (wasmOn ? ' rdo-wasm-on' : '')
      + '" title="Motor nativo: rust-core (cruce de IDs, BFS de alts, historial 45d) y cpp-math (riesgo en lote, curvas, anomalias)">'
      + 'rust:' + esc(ws.status.rust === 'wasm' ? 'WASM' : 'JS') + ' cpp:' + esc(ws.status.cpp === 'wasm' ? 'WASM' : 'JS')
      + '</span>'
      + '</div>';

    const SECTIONS = {
      resumen: () => secResumen(d),
      alts: () => secAlts(d),
      historial: () => secHistorial(d, webOn),
      discord: () => secDiscord(),
      grupos: () => secGrupos(d),
      red: () => secRed(d),
      extras: () => secExtras(d, webOn)
    };
    if (!SECTIONS[state.tab]) state.tab = 'resumen';

    /* v1.8: layout BetterBlox — nav lateral (compacto: tira horizontal) +
       contenido de la pestaña activa. Solo se monta el DOM de una pestaña. */
    body.innerHTML = actionbar
      + '<div class="rdo-layout">'
      + '<nav class="rdo-nav">' + navHtml() + '</nav>'
      + '<div class="rdo-content">' + SECTIONS[state.tab]() + '</div>'
      + '</div>';

    /* v1.5: restaurar la tarjeta Discord (input, tabs, config y subvista) */
    restoreDisc();
    /* v1.16: restaurar la ultima revision solo-lectura de Discord */
    const rout = panel.querySelector('.rdo-disc-review-out');
    if (rout && state.discReview) rout.innerHTML = discReviewHtml(state.discReview);
    /* v1.16: montar las zonas por tandas de la pestaña activa */
    if (state.tab === 'red') mountFriendsZone();
    if (state.tab === 'extras' && state.bdg.opened) {
      const listEl = panel.querySelector('.rdo-bdg-list');
      if (listEl && state.bdg.items.length) badgesRenderList();
    }
    /* v1.7: restaurar el termino del pivote tras el re-render */
    const pin = panel.querySelector('.rdo-pivot-term');
    if (pin && state.pivotTerm) pin.value = state.pivotTerm;
  }

  /* ================= v1.5: tarjeta Discord (OSINT) =================
     Subvistas tipo visor OSINT. Los datos se piden al engine por accion
     (discordLookup/discordInvites/discordConnections/discordReviews) y se
     guardan en state.disc.data para sobrevivir a re-renders del panel. */

  function discStoredId() {
    const d = state.data;
    return (d && d.discord && d.discord.link && d.discord.link.discordId) || null;
  }
  function discEffectiveId() {
    return String(state.disc.input || '').trim() || discStoredId() || '';
  }
  function discIdInput() {
    const n = panel.querySelector('.rdo-disc-id');
    return n ? String(n.value || '').trim() : '';
  }
  function setDiscStatus(txt) {
    const st = panel.querySelector('.rdo-disc-status');
    if (st) st.textContent = txt;
  }
  function discStatusText() {
    const d = state.data;
    const link = d && d.discord && d.discord.link;
    const rev = (d && d.discord && d.discord.reverse) || [];
    if (link) {
      const fecha = snowflakeDate(link.discordId);
      return 'Vinculado a ' + link.discordId + (fecha ? ' · creado ' + fecha : '')
        + (rev.length ? ' · compartido con ' + rev.length + ' cuenta(s) mas' : '');
    }
    return 'Sin vinculo Discord para este perfil.';
  }
  function discNotice(txt, cls) {
    return '<div class="rdo-dnotice' + (cls ? ' ' + cls : '') + '">' + esc(txt) + '</div>';
  }

  function restoreDisc() {
    const inp = panel.querySelector('.rdo-disc-id');
    if (inp && state.disc.input) inp.value = state.disc.input;
    setDiscStatus(discStatusText());
    /* v1.7: restaurar la salida del decodificador de snowflakes */
    renderDiscDecode();
    panel.querySelectorAll('.rdo-dtab').forEach(b =>
      b.classList.toggle('active', b.dataset.tab === state.disc.tab));
    fillDiscCfg();
    renderDiscView();
    /* Autocarga SOLO si la pestaña Discord esta abierta (v1.8): si hay
       vinculo guardado, carga su perfil una vez por sesion del panel */
    if (!state.disc.loaded && discStoredId() && state.tab === 'discord') {
      loadDiscTabData();
    }
  }

  /* v1.8: carga los datos de la subvista Discord activa (perfil con
     autocarga del vinculo guardado + datos de la subvista actual) */
  function loadDiscTabData() {
    if (!state.disc.loaded && discStoredId()) {
      state.disc.loaded = true;
      state.disc.input = state.disc.input || discStoredId();
      const inp = panel.querySelector('.rdo-disc-id');
      if (inp) inp.value = state.disc.input;
    }
    if (state.disc.tab === 'perfil') loadDiscPerfil();
    else if (state.disc.tab === 'servidores') loadDiscServidores();
    else if (state.disc.tab === 'conexiones') loadDiscConexiones();
    else loadDiscResenas();
  }

  function fillDiscCfg() {
    if (!state.disc.cfg) return;
    const set = (sel, val) => {
      const n = panel.querySelector(sel);
      if (n && document.activeElement !== n) n.value = val || '';
    };
    const hdrToStr = h => Object.entries(h || {}).map(([k, v]) => k + ': ' + v).join('\n');
    set('.rdo-cfg-user', state.disc.cfg.userEndpoint);
    set('.rdo-cfg-user-h', hdrToStr(state.disc.cfg.userHeaders));
    set('.rdo-cfg-reviews', state.disc.cfg.reviewsEndpoint);
    set('.rdo-cfg-reviews-h', hdrToStr(state.disc.cfg.reviewsHeaders));
    /* v1.16: opt-in de la fuente publica (checkbox, no se toca si el
       usuario esta interactuando con ella) */
    const pub = panel.querySelector('.rdo-cfg-pub');
    if (pub && document.activeElement !== pub) pub.checked = !!state.disc.cfg.usePublicConnector;
  }

  function renderDiscView() {
    const view = panel.querySelector('.rdo-dview');
    if (!view) return;
    const tab = state.disc.tab;
    const d = state.disc.data[tab];
    view.innerHTML = tab === 'perfil' ? discPerfilHTML(d)
      : tab === 'servidores' ? discServidoresHTML(d)
      : tab === 'conexiones' ? discConexionesHTML(d)
      : discResenasHTML(d);
  }

  /* --- Subvista PERFIL: datos basicos disponibles + vinculo al UserID --- */
  function discPerfilHTML(d) {
    if (!d) {
      return '<div class="rdo-dim">Escribe un Discord ID (snowflake) y pulsa Buscar. La fecha de '
        + 'creacion se calcula en local desde el ID (sin consultas).'
        + (discStoredId() ? ' Vinculo guardado: ' + esc(discStoredId()) + '.' : '')
        + '</div>';
    }
    if (!d.valid) {
      return discNotice('Discord ID invalido: se esperan 16-21 digitos (snowflake).');
    }
    let html = '<div class="rdo-dprofile"'
      + (d.found && d.avatarUrl ? ' data-has-avatar="1"' : '') + '>';
    if (d.found && d.avatarUrl) {
      html += '<img class="rdo-davatar" src="' + esc(d.avatarUrl) + '" alt="">';
    }
    html += '<div class="rdo-dprof-main">'
      + '<div class="rdo-dkv"><span>ID</span><b>' + esc(d.id) + '</b></div>';
    if (d.found) {
      html += '<div class="rdo-dkv"><span>Usuario</span><b>' + esc(d.username || '?') + '</b></div>';
      if (d.globalName) html += '<div class="rdo-dkv"><span>@Global</span><b>' + esc(d.globalName) + '</b></div>';
      if (d.discriminator) html += '<div class="rdo-dkv"><span>Discrim</span><b>#' + esc(d.discriminator) + '</b></div>';
      if (d.bio) html += '<div class="rdo-dkv"><span>Bio</span><b>' + esc(String(d.bio).slice(0, 120)) + '</b></div>';
      if (d.bot) html += '<div class="rdo-dchip">BOT</div>';
    }
    const fecha = d.createdAt || d.createdAtLocal;
    const fuente = d.createdAtSource === 'fuente' ? 'fuente' : 'snowflake (local)';
    /* v1.7: hora EXACTA de creacion decodificada del snowflake (local) */
    const dec = d.id ? snowflakeDecode(d.id) : null;
    html += '<div class="rdo-dkv"><span>Creado</span><b>' + esc(fecha || '?') + '</b>'
      + '<span class="rdo-dim"> (' + fuente
      + (dec && dec.valid ? ' · ' + esc(dec.datetime) : '') + ')</span></div>'
      + '</div></div>';
    if (!d.found) {
      const razones = {
        sin_fuente: 'Sin conector configurado: solo datos locales del ID. Añade una fuente en Config (ej. japi.rest).',
        no_publico: 'La fuente no expone datos publicos para este ID (404).',
        endpoint_invalido: 'El endpoint configurado no es una URL valida.',
        formato: 'La fuente respondio un formato no reconocido.',
        error: 'La fuente fallo' + (d.status ? ' (' + esc(String(d.status)) + ')' : '') + '. Revisa Config.'
      };
      html += discNotice(razones[d.reason] || 'Sin datos publicos disponibles.');
    } else {
      html += '<div class="rdo-dim rdo-dsrc">fuente: ' + esc(d.source) + ' · cache 30 min</div>';
    }
    const link = (state.data && state.data.discord && state.data.discord.link) || null;
    html += link
      ? '<div class="rdo-dkv"><span>Vinculo</span><b>Roblox ' + esc(String(userId))
        + ' \u2194 Discord ' + esc(link.discordId) + '</b></div>'
      : '<div class="rdo-dim">Pulsa Vincular para guardar este ID en el perfil (aparece en el dossier).</div>';
    return html;
  }

  /* --- Subvista SERVIDORES: API publica de invitaciones (con avisos) --- */
  function discServidoresHTML(d) {
    const id = discEffectiveId();
    let html = '<div class="rdo-linkrow">'
      + '<input class="rdo-input rdo-inv-code" placeholder="codigo, vanity o URL de invitacion">'
      + '<button class="rdo-btn rdo-inv-add">A\u00f1adir</button>'
      + '</div>'
      + '<div class="rdo-dim">Solo datos publicos de la API de invitaciones de Discord. Un servidor privado o '
      + 'con datos ocultos muestra su aviso: no se extrae nada que no este expuesto.</div>';
    if (!d) {
      return html + '<div class="rdo-dim">'
        + (id ? 'Cargando invitaciones de ' + esc(id) + '...'
              : 'Vincula un Discord ID (o escribe uno arriba) para gestionar sus invitaciones.')
        + '</div>';
    }
    if (d.error) return html + discNotice('Error: ' + d.error);
    if (!d.cards || !d.cards.length) {
      return html + '<div class="rdo-dim">No hay invitaciones guardadas para este Discord ID.</div>';
    }
    for (const c of d.cards) {
      if (!c.ok) {
        const razones = {
          invalida: 'invitacion invalida o expirada',
          grupo_privado: 'DM grupal: no es un servidor publico',
          sin_guild_publica: 'servidor no expuesto publicamente',
          formato: 'respuesta no reconocida',
          error: 'error de red (HTTP ' + esc(String(c.status || '')) + ')'
        };
        html += '<div class="rdo-dcard"><div class="rdo-dcard-main"><b>' + esc(c.code) + '</b> '
          + '<span class="rdo-dnotice inline">' + (razones[c.reason] || 'no disponible publicamente') + '</span>'
          + '</div><button class="rdo-btn rdo-inv-del" data-code="' + esc(c.code) + '" title="Quitar de la lista">x</button></div>';
        continue;
      }
      html += '<div class="rdo-dcard">'
        + (c.iconUrl
            ? '<img class="rdo-dicon" src="' + esc(c.iconUrl) + '" alt="">'
            : '<div class="rdo-dicon rdo-dicon-noimg">?</div>')
        + '<div class="rdo-dcard-main">'
        + '<b>' + esc(c.name || 'Servidor') + '</b>'
        + (c.vanity && c.vanity !== c.code ? ' <span class="rdo-dim">vanity ' + esc(c.vanity) + '</span>' : '')
        + '<div class="rdo-dim">inv: ' + esc(c.invite)
        + (c.channel ? ' · #' + esc(c.channel) : '') + '</div>'
        + (c.description ? '<div class="rdo-dim">' + esc(String(c.description).slice(0, 110)) + '</div>' : '')
        + (c.memberCount != null
            ? '<div class="rdo-dcounts">miembros: ' + c.memberCount
              + (c.onlineCount != null ? ' · online: ' + c.onlineCount : '') + '</div>'
            : '<div class="rdo-dnotice inline">conteos no expuestos publicamente</div>')
        + (c.expiresAt ? '<div class="rdo-dim">expira: ' + esc(c.expiresAt) + '</div>' : '')
        + '</div>'
        + '<button class="rdo-btn rdo-inv-del" data-code="' + esc(c.code) + '" title="Quitar de la lista">x</button>'
        + '</div>';
    }
    return html;
  }

  /* --- Subvista CONEXIONES: vinculo manual + mismo Discord en otras + Bloxlink --- */
  function discConexionesHTML(d) {
    if (!d) return '<div class="rdo-dim">Cargando vinculos visibles...</div>';
    if (d.error) return discNotice('Error: ' + d.error);
    if (!d.hasDiscord) {
      return '<div class="rdo-dim">Sin Discord ID: vincula uno arriba (boton Vincular) o escribe un ID y pulsa Buscar.</div>';
    }
    let html = '<div class="rdo-dkv"><span>Discord</span><b>' + esc(d.discordId) + '</b>'
      + '<span class="rdo-dim">' + (d.createdAt ? 'creado ' + esc(d.createdAt) : '') + '</span></div>';
    if (d.manual) {
      html += '<div class="rdo-dkv"><span>Vinculo manual</span><b>Roblox ' + esc(String(userId))
        + ' \u2194 Discord</b><span class="rdo-dim"> desde ' + relTime(d.manual.linkedAt) + '</span></div>';
    } else {
      html += '<div class="rdo-dim">Sin vinculo manual guardado para este perfil.</div>';
    }
    if (d.reverse && d.reverse.length) {
      html += '<div class="rdo-alert">El mismo Discord esta vinculado a '
        + d.reverse.length + ' cuenta(s) Roblox mas: senal de alt (arista DISCORD en el grafo).</div>';
      for (const r of d.reverse) {
        html += '<div class="rdo-enc"><span class="rdo-chip">mismo discord</span><b>'
          + esc(r.username || String(r.userId)) + '</b> <span class="rdo-dim">id ' + esc(String(r.userId)) + '</span></div>';
      }
    } else {
      html += '<div class="rdo-dim">Ninguna otra cuenta Roblox comparte este Discord ID (en tus registros).</div>';
    }
    if (d.bloxlink && d.bloxlink.length) {
      html += '<div class="rdo-dsub">Bloxlink (discord-to-roblox)</div>';
      for (const b of d.bloxlink) {
        html += '<div class="rdo-blx"><span class="rdo-chip">guild ' + esc(b.guildId) + '</span> '
          + (b.ok ? (b.robloxId ? 'roblox ' + esc(b.robloxId) : 'sin registro') : 'error') + '</div>';
      }
    } else {
      html += '<div class="rdo-dim">Sin guilds Bloxlink configurados (popup).</div>';
    }
    html += '<div class="rdo-dim rdo-dsrc">Solo vinculos visibles: manuales, Bloxlink y tus registros. Datos privados no aparecen.</div>';
    return html;
  }

  /* --- Subvista RESEÑAS: fuente externa (si hay API) + notas locales --- */
  function discResenasHTML(d) {
    if (!d) return '<div class="rdo-dim">Cargando resenas...</div>';
    if (d.error) return discNotice('Error: ' + d.error);
    let html = '';
    const ext = d.external || { available: false, reason: 'sin_fuente' };
    if (!ext.available) {
      if (ext.reason === 'sin_id') html += discNotice('Escribe o vincula un Discord ID primero.');
      else html += '<div class="rdo-dim">Sin fuente de resenas configurada (Config, abajo). Se admiten endpoints propios con {id}.</div>';
    } else if (ext.reason === 'ok' && Array.isArray(ext.reviews)) {
      html += '<div class="rdo-dsub">Resenas externas (' + esc(ext.source || '') + ')</div>';
      if (!ext.reviews.length) html += '<div class="rdo-dim">La fuente no tiene resenas para este ID.</div>';
      for (const r of ext.reviews) {
        html += '<div class="rdo-dreview"><b>' + esc(r.author || 'anonimo') + '</b>'
          + (r.rating != null ? ' <span class="rdo-dchip">' + esc(String(r.rating)) + '</span>' : '')
          + (r.comment ? '<div class="rdo-dim">' + esc(String(r.comment).slice(0, 160)) + '</div>' : '')
          + (r.ts ? '<div class="rdo-dim">' + relTime(r.ts) + '</div>' : '')
          + '</div>';
      }
    } else {
      const razones = {
        sin_datos: 'La fuente no tiene resenas para este ID.',
        formato: 'La fuente respondio un formato no reconocido (se espera una lista o {reviews: [...]}).',
        endpoint_invalido: 'El endpoint de resenas no es una URL valida.',
        error: 'La fuente fallo' + (ext.status ? ' (HTTP ' + esc(String(ext.status)) + ')' : '') + '.'
      };
      html += discNotice(razones[ext.reason] || 'Resenas no disponibles.');
    }
    html += '<div class="rdo-dsub">Notas locales del moderador</div>';
    if (d.local && d.local.length) {
      for (const n of d.local) {
        html += '<div class="rdo-dreview"><b>' + relTime(n.ts) + '</b><div>' + esc(n.text) + '</div></div>';
      }
    } else {
      html += '<div class="rdo-dim">Sin notas locales para este Discord ID.</div>';
    }
    html += '<textarea class="rdo-note rdo-rev-note" rows="2" placeholder="Nota sobre este Discord ID (se guarda en local)"></textarea>'
      + '<button class="rdo-btn rdo-rev-save">Guardar nota</button>';
    return html;
  }

  /* --- Cargadores por subvista (el engine aplica cache y rate limit) --- */
  async function loadDiscPerfil() {
    const id = discEffectiveId();
    if (!DISC_ID_RE.test(id)) { renderDiscView(); return; }
    setDiscStatus('Buscando ' + id + '...');
    try {
      state.disc.data.perfil = await window.RDOSend('discordLookup', { discordId: id });
      setDiscStatus('Perfil ' + id + ' cargado.');
    } catch (e) {
      setDiscStatus('Error: ' + e.message);
    }
    renderDiscView();
  }
  async function loadDiscServidores() {
    const id = discEffectiveId();
    if (!DISC_ID_RE.test(id)) { renderDiscView(); return; }
    try {
      state.disc.data.servidores = await window.RDOSend('discordInvites', { discordId: id });
    } catch (e) {
      state.disc.data.servidores = { error: e.message, codes: [], cards: [] };
    }
    renderDiscView();
  }
  async function loadDiscConexiones() {
    try {
      state.disc.data.conexiones = await window.RDOSend('discordConnections', {
        userId, discordId: discEffectiveId() || null
      });
    } catch (e) {
      state.disc.data.conexiones = { error: e.message, hasDiscord: false };
    }
    renderDiscView();
  }
  async function loadDiscResenas() {
    const id = discEffectiveId();
    if (!DISC_ID_RE.test(id)) { renderDiscView(); return; }
    try {
      state.disc.data.resenas = await window.RDOSend('discordReviews', { discordId: id });
    } catch (e) {
      state.disc.data.resenas = { error: e.message, external: { available: false }, local: [] };
    }
    renderDiscView();
  }

  /* ===== v1.16: SOLO REVISAR (lectura pura) ===== */
  function discReviewHtml(r) {
    if (!r) return '';
    if (!r.valid) return discNotice('ID invalido: ' + esc(r.hint || 'se esperan 16-21 digitos.'));
    let h = '<div class="rdo-review-card">';
    h += '<div class="rdo-review-head"><span class="rdo-badge">SOLO REVISION</span>'
      + '<span class="rdo-dim">lectura pura: nada se guardo ni se vinculo</span></div>';
    const dec = r.decode || {};
    h += '<div class="rdo-dkv"><span>ID</span><b>' + esc(r.id) + '</b></div>';
    if (dec.valid) {
      h += '<div class="rdo-dkv"><span>Creado (exacto)</span><b>' + esc(dec.datetime) + '</b>'
        + '<span class="rdo-dim"> (' + relTime(dec.timestampMs) + ' · ' + esc(dec.date) + ')</span></div>';
    }
    const u = r.user || {};
    if (u.found) {
      if (u.avatarUrl) h += '<img class="rdo-davatar" src="' + esc(u.avatarUrl) + '" alt="">';
      h += '<div class="rdo-dkv"><span>Usuario</span><b>' + esc(u.username || '?') + '</b>'
        + (u.globalName ? ' <span class="rdo-dim">(@' + esc(u.globalName) + ')</span>' : '')
        + (u.discriminator ? ' <span class="rdo-dim">#' + esc(u.discriminator) + '</span>' : '') + '</div>';
      if (u.bio) h += '<div class="rdo-dkv"><span>Bio</span><b>' + esc(String(u.bio).slice(0, 140)) + '</b></div>';
      if (u.bot) h += '<span class="rdo-dchip">BOT</span>';
      h += '<div class="rdo-dim rdo-dsrc">fuente: ' + esc(u.source)
        + (u.sourceKind ? ' · ' + esc(u.sourceKind) : '') + '</div>';
    } else {
      const razones = {
        sin_fuente: 'sin fuente configurada: activa la fuente publica en Config (opt-in) o pon tu conector.',
        no_publico: 'la fuente no expone datos publicos de este ID.',
        endpoint_invalido: 'el endpoint configurado no es valido.',
        formato: 'formato de respuesta no reconocido.',
        error: 'la fuente fallo' + (u.status ? ' (' + esc(String(u.status)) + ')' : '') + '.'
      };
      h += '<div class="rdo-dim">' + esc(razones[u.reason] || 'sin datos de la fuente.') + '</div>';
    }
    if (r.linkedRoblox && r.linkedRoblox.length) {
      h += '<div class="rdo-alert">Este Discord YA esta vinculado a ' + r.linkedRoblox.length
        + ' cuenta(s) Roblox (lectura, senal de alt si son varias):</div>';
      for (const l of r.linkedRoblox) {
        h += '<div class="rdo-enc"><b>' + esc(l.username || String(l.userId)) + '</b>'
          + ' <span class="rdo-dim">#' + esc(String(l.userId)) + '</span></div>';
      }
    } else {
      h += '<div class="rdo-dim">Sin vinculos existentes de este Discord con cuentas Roblox (en tus registros).</div>';
    }
    h += '<div class="rdo-dkv"><span>Invitaciones guardadas</span><b>' + esc(String((r.invites || []).length)) + '</b></div>';
    h += '<div class="rdo-dkv"><span>Notas locales</span><b>' + esc(String((r.notes || []).length)) + '</b></div>';
    h += '<div class="rdo-dim rdo-dsrc">' + esc(r.note || '') + '</div>';
    h += '</div>';
    return h;
  }

  async function loadDiscReview() {
    const id = discEffectiveId();
    if (!DISC_ID_RE.test(id)) {
      setDiscStatus('Escribe un Discord ID valido (16-21 digitos) para revisarlo.');
      return;
    }
    state.disc.input = id;
    const out = panel.querySelector('.rdo-disc-review-out');
    if (out) out.innerHTML = '<div class="rdo-dim">Revisando ' + esc(id) + ' (solo lectura)...</div>';
    try {
      const r = await window.RDOSend('discordReview', { discordId: id });
      state.discReview = r;
      if (out) out.innerHTML = discReviewHtml(r);
      setDiscStatus('Revision de ' + id + ' completa — cero escrituras.');
    } catch (e) {
      if (out) out.textContent = 'Error: ' + e.message;
    }
  }

  /* ===== v1.16: CARD DE MEDALLAS (paginada por cursor + tandas DOM) ===== */
  function badgeRowFn(listEl, countEl) {
    return b => {
      const row = el('div', 'rdo-bdg-row');
      const when = b.awardedAt ? String(b.awardedAt).slice(0, 10) : '?';
      row.innerHTML = '<span class="rdo-bdg-name">' + esc(b.name || '(sin nombre)') + '</span>'
        + '<span class="rdo-dim">#' + esc(String(b.id)) + ' · ' + esc(when)
        + (b.universeId ? ' · universo ' + esc(String(b.universeId)) : '') + '</span>';
      return row;
    };
  }

  function badgesRenderList() {
    const listEl = panel.querySelector('.rdo-bdg-list');
    if (!listEl) return;
    const countEl = panel.querySelector('.rdo-bdg-count');
    listEl.innerHTML = '';
    const q = state.bdg.filter.trim().toLowerCase();
    const filtered = state.bdg.items.filter(b =>
      !q || String(b.name || '').toLowerCase().includes(q) || String(b.id).includes(q));
    if (countEl) countEl.textContent = 'visibles: ' + filtered.length + '/' + state.bdg.items.length;
    if (!filtered.length) {
      listEl.innerHTML = '<div class="rdo-dim">'
        + (state.bdg.items.length ? 'Ninguna medalla coincide con el filtro.' : 'Sin medallas todavia.')
        + '</div>';
      return;
    }
    chunkedList(listEl, filtered.slice(0, RDO.BADGES_DOM_CAP), badgeRowFn(), {
      batch: 30, root: listEl,
      onDone: () => {
        /* Al terminar de pintar, si queda cursor y el scroll esta al final,
           la siguiente tanda se trae sola. */
        const b = state.bdg;
        if (!b.done && !b.loading && b.nextCursor) {
          const box = panel.querySelector('.rdo-bdg-list');
          if (box && box.scrollHeight <= box.clientHeight + 80) badgesLoadPage(false);
        }
      }
    });
  }

  async function badgesLoadPage(first) {
    const b = state.bdg;
    if (b.loading) return;
    b.loading = true;
    b.opened = true;
    const card = panel.querySelector('.rdo-bdg-card');
    if (card) card.hidden = false;
    const st = panel.querySelector('.rdo-bdg-status');
    if (st) st.textContent = first ? 'Cargando medallas (tanda 1)...' : 'Cargando siguiente tanda...';
    try {
      const r = await window.RDOSend('badgesLoad', { userId, cursor: b.nextCursor || null });
      if (r && r.private === true) {
        b.done = true;
        b.nextCursor = null;
        if (st) st.textContent = 'Medallas PRIVADAS (403): el objetivo oculta sus badges. Sin datos que inventar.';
      } else if (r && r.slow) {
        if (st) st.textContent = 'Sin respuesta a los ' + esc(String(RDO.FETCH_TIMEOUT_MS / 1000)) + ' s. Reintenta con "cargar medallas".';
      } else if (r && r.error) {
        if (st) st.textContent = 'Error: ' + esc(String(r.error));
      } else {
        b.items = b.items.concat((r && r.items) || []);
        b.nextCursor = (r && r.nextCursor) || null;
        b.done = !b.nextCursor;
        badgesRenderList();
        if (st) st.textContent = b.done
          ? b.items.length + ' medallas (orden: mas nuevas primero).'
          : b.items.length + ' medallas cargadas · scroll al final para mas.';
      }
    } catch (e) {
      if (st) st.textContent = 'Error: ' + e.message;
    }
    b.loading = false;
  }

  /* ===== v1.16: SANDBOX de conectores (baseplate 4x4) =====
     Card flotante con una rejilla negra 4x4 estilo baseplate de Roblox.
     Cada celda sostiene un nodo (Roblox o Discord). Clic celda A + clic
     celda B = conector: Roblox<->Discord se GUARDA via discordLink (con
     sus colisiones y aristas DISCORD), Roblox<->Roblox crea el vinculo
     manual (addAltEdge). Los conectores existentes se pueden quitar desde
     aqui. Sin la card abierta, no se toca nada. */
  function sbxRoot() {
    let n = document.getElementById('rdo-sbx');
    if (!n) {
      n = el('div', '');
      n.id = 'rdo-sbx';
      /* v1.16: el listener de la baseplate vive en la card (que vive fuera
         del panel): sin este bind los clics en celdas no hacian NADA. */
      n.addEventListener('click', sbxOnRootClick);
      document.body.appendChild(n);
    }
    return n;
  }

  function sbxSeed() {
    const s = state.sbx;
    s.cells = Array(16).fill(null);
    s.edges = [];
    s.sel = null;
    s.pendingRemove = null;
    const me = state.data && state.data.user;
    s.cells[5] = { kind: 'roblox', id: userId, label: (me && (me.name || me.displayName)) || String(userId) };
    const linked = discStoredId();
    if (linked) {
      /* Nodo Discord ya vinculado + su conector existente */
      for (let i = 0; i < 16; i++) {
        if (!s.cells[i]) { s.cells[i] = { kind: 'discord', id: linked, label: 'discord ' + linked.slice(-4) }; break; }
      }
      s.edges.push({ a: 5, b: s.cells.findIndex(c => c && c.kind === 'discord' && c.id === linked), kind: 'r-d', id: linked, existing: true });
    }
    /* Cuentas Roblox de la cadena (hasta llenar las celdas libres) */
    const chain = (state.data && state.data.chain && state.data.chain.members) || [];
    for (const m of chain) {
      if (Number(m.userId) === Number(userId)) continue;
      const free = s.cells.findIndex(c => !c);
      if (free < 0) break;
      s.cells[free] = { kind: 'roblox', id: Number(m.userId), label: m.username || String(m.userId) };
    }
  }

  function sbxOpen() {
    const s = state.sbx;
    s.open = true;
    sbxSeed();
    sbxRender();
    /* v1.16: la card es fixed: al redimensionar la ventana las lineas
       deben recalcularse */
    window.addEventListener('resize', sbxDrawEdges);
  }

  function sbxClose() {
    state.sbx.open = false;
    window.removeEventListener('resize', sbxDrawEdges);
    const n = document.getElementById('rdo-sbx');
    if (n) n.remove();
  }

  function sbxCellHtml(i) {
    const s = state.sbx;
    const c = s.cells[i];
    const sel = s.sel === i ? ' sel' : '';
    if (!c) {
      return '<div class="rdo-sbx-cell' + sel + '" data-idx="' + i + '" title="celda vacia: clic para elegir, clic en otra para conectar"></div>';
    }
    const tag = c.kind === 'roblox' ? 'R' : 'D';
    return '<div class="rdo-sbx-cell' + sel + '" data-idx="' + i + '" title="'
      + esc(c.kind + ' ' + c.id) + '">'
      + '<span class="rdo-sbx-node' + (c.kind === 'roblox' ? ' rdo-sbx-node-r' : ' rdo-sbx-node-d') + '">' + tag + '</span>'
      + '<span class="rdo-sbx-label">' + esc(c.label || String(c.id)) + '</span>'
      + '</div>';
  }

  function sbxRender() {
    const s = state.sbx;
    if (!s.open) return;
    const root = sbxRoot();
    const selTxt = s.sel != null
      ? 'celda ' + s.sel + ' seleccionada (' + (s.cells[s.sel] ? s.cells[s.sel].kind + ' ' + s.cells[s.sel].id : 'vacia') + ') — pica otra para conectar'
      : 'clic en una celda para elegir el primer extremo del conector';
    root.innerHTML = '<div class="rdo-sbx-card">'
      + '<div class="rdo-sbx-head">'
      + '<span class="rdo-klabel">SANDBOX · CONECTORES (baseplate 4x4)</span>'
      + '<button class="rdo-btn rdo-sbx-close">cerrar</button>'
      + '</div>'
      + '<div class="rdo-sbx-hint">Clic en una celda y clic en otra para crear el conector: <b>R-D</b> guarda el vinculo Roblox↔Discord (con aristas si el mismo Discord ya esta en otras cuentas), <b>R-R</b> crea el vinculo manual del grafo. Para quitar un conector, usa la lista de abajo (doble confirmacion).</div>'
      + '<div class="rdo-sbx-wrap">'
      + '<svg class="rdo-sbx-svg" aria-hidden="true"></svg>'
      + '<div class="rdo-sbx-grid">' + s.cells.map((c, i) => sbxCellHtml(i)).join('') + '</div>'
      + '</div>'
      + '<div class="rdo-sbx-edges">'
      + s.edges.map((e, ei) => {
          const ca = s.cells[e.a] || {}, cb = s.cells[e.b] || {};
          const lab = (ca.kind === 'roblox' ? 'R ' + (ca.id || '?') : 'D ' + (ca.id || '?'))
            + ' \u2194 ' + (cb.kind === 'roblox' ? 'R ' + (cb.id || '?') : 'D ' + (cb.id || '?'));
          return '<div class="rdo-sbx-edge-row' + (s.pendingRemove === ei ? ' rdo-pending' : '') + '">'
            + '<span>' + esc(lab) + (e.existing ? ' <span class="rdo-dim">(existente)</span>' : '') + '</span>'
            + '<button class="rdo-btn rdo-sbx-edge-del" data-ei="' + ei + '">'
            + (s.pendingRemove === ei ? 'confirmar quitar' : 'quitar') + '</button>'
            + '</div>';
        }).join('')
      + '</div>'
      + '<div class="rdo-linkrow">'
      + '<input class="rdo-input rdo-sbx-add" placeholder="Discord ID (snowflake) para añadir a la baseplate">'
      + '<button class="rdo-btn rdo-sbx-addbtn" title="Coloca el Discord ID en la primera celda libre">Añadir Discord</button>'
      + '<button class="rdo-btn rdo-sbx-reset" title="Vuelve a sembrar el sandbox (no borra vinculos guardados)">Reiniciar</button>'
      + '</div>'
      + '<div class="rdo-dim rdo-sbx-status">' + esc(selTxt) + '</div>'
      + '</div>';
    sbxDrawEdges();
  }

  function sbxDrawEdges() {
    const s = state.sbx;
    const wrap = document.querySelector('#rdo-sbx .rdo-sbx-wrap');
    const svg = document.querySelector('#rdo-sbx .rdo-sbx-svg');
    if (!wrap || !svg) return;
    const wrect = wrap.getBoundingClientRect();
    svg.setAttribute('viewBox', '0 0 ' + Math.round(wrect.width) + ' ' + Math.round(wrect.height));
    let h = '';
    for (let ei = 0; ei < s.edges.length; ei++) {
      const e = s.edges[ei];
      const a = document.querySelector('#rdo-sbx .rdo-sbx-cell[data-idx="' + e.a + '"]');
      const b = document.querySelector('#rdo-sbx .rdo-sbx-cell[data-idx="' + e.b + '"]');
      if (!a || !b) continue;
      const ra = a.getBoundingClientRect();
      const rb = b.getBoundingClientRect();
      const x1 = ra.left - wrect.left + ra.width / 2, y1 = ra.top - wrect.top + ra.height / 2;
      const x2 = rb.left - wrect.left + rb.width / 2, y2 = rb.top - wrect.top + rb.height / 2;
      h += '<line class="rdo-sbx-edge' + (e.existing ? ' rdo-sbx-edge-ex' : '')
        + '" data-ei="' + ei + '" x1="' + x1 + '" y1="' + y1 + '" x2="' + x2 + '" y2="' + y2 + '"'
        + (s.pendingRemove === ei ? ' data-pending="1"' : '') + '/>';
    }
    svg.innerHTML = h;
  }

  async function sbxConnect(ia, ib) {
    const s = state.sbx;
    const na = s.cells[ia], nb = s.cells[ib];
    if (!na || !nb) return;
    /* v1.16: say re-consulta el nodo: sbxRender repinta la card y el
       elemento capturado quedaria desmontado (mensaje perdido). */
    const say = t => {
      const st = document.querySelector('#rdo-sbx .rdo-sbx-status');
      if (st) st.textContent = t;
    };
    if (na.kind === 'discord' && nb.kind === 'discord') {
      say('Los conectores de Discord solo se unen a cuentas Roblox: no hay vinculo Discord-Discord.');
      return;
    }
    try {
      let msg;
      if (na.kind === 'roblox' && nb.kind === 'discord') {
        const r = await window.RDOSend('discordLink', { userId: na.id, discordId: nb.id, note: 'sandbox' });
        /* v1.16: dedupe: si ese par ya tenia conector en la baseplate se
           marca como existente en vez de duplicar la fila */
        const dup = s.edges.findIndex(e2 => e2.kind === 'r-d' && e2.id === nb.id
          && ((s.cells[e2.a] || {}).id === na.id || (s.cells[e2.b] || {}).id === na.id));
        if (dup >= 0) s.edges[dup].existing = true;
        else s.edges.push({ a: ia, b: ib, kind: 'r-d', id: nb.id });
        msg = 'Conector guardado: Roblox ' + na.id + ' ↔ Discord ' + nb.id
          + (r && r.collisions && r.collisions.length
            ? ' · MISMO Discord en ' + r.collisions.length + ' cuenta(s) mas (aristas DISCORD creadas)' : '');
      } else if (na.kind === 'discord' && nb.kind === 'roblox') {
        const r = await window.RDOSend('discordLink', { userId: nb.id, discordId: na.id, note: 'sandbox' });
        const dup = s.edges.findIndex(e2 => e2.kind === 'r-d' && e2.id === na.id
          && ((s.cells[e2.a] || {}).id === nb.id || (s.cells[e2.b] || {}).id === nb.id));
        if (dup >= 0) s.edges[dup].existing = true;
        else s.edges.push({ a: ia, b: ib, kind: 'r-d', id: na.id });
        msg = 'Conector guardado: Roblox ' + nb.id + ' ↔ Discord ' + na.id
          + (r && r.collisions && r.collisions.length
            ? ' · colisiones: ' + r.collisions.length : '');
      } else {
        await window.RDOSend('addAltEdge', { userId: na.id, target: String(nb.id), note: 'conector sandbox' });
        const dup = s.edges.findIndex(e2 => e2.kind === 'r-r'
          && ((s.cells[e2.a] || {}).id === na.id && (s.cells[e2.b] || {}).id === nb.id
            || (s.cells[e2.a] || {}).id === nb.id && (s.cells[e2.b] || {}).id === na.id));
        if (dup < 0) s.edges.push({ a: ia, b: ib, kind: 'r-r' });
        msg = 'Conector manual guardado: Roblox ' + na.id + ' ↔ Roblox ' + nb.id + ' (arista MANUAL).';
      }
      /* v1.16: render PRIMERO, mensaje DESPUES: sbxRender repinta la card
         (con su hint por defecto) y machacaria el mensaje al reves. */
      sbxRender();
      say(msg);
    } catch (e) {
      say('Error: ' + e.message);
    }
  }

  async function sbxRemoveEdge(ei) {
    const s = state.sbx;
    const e = s.edges[ei];
    if (!e) return;
    /* v1.16: say re-consulta el nodo: sbxRender repinta la card y el
       elemento capturado quedaria desmontado (mensaje perdido). */
    const say = t => {
      const st = document.querySelector('#rdo-sbx .rdo-sbx-status');
      if (st) st.textContent = t;
    };
    try {
      let msg;
      if (e.kind === 'r-d') {
        const rb = s.cells[e.a] && s.cells[e.a].kind === 'roblox' ? s.cells[e.a] : s.cells[e.b];
        await window.RDOSend('discordUnlink', { userId: rb.id });
        s.edges.splice(ei, 1);
        s.pendingRemove = null;
        msg = 'Conector quitado: se borro el vinculo Roblox ' + rb.id + ' ↔ Discord.';
      } else {
        const ra = s.cells[e.a], rbb = s.cells[e.b];
        await window.RDOSend('removeAltEdge', { userId: ra.id, other: rbb.id, type: 'MANUAL' });
        s.edges.splice(ei, 1);
        s.pendingRemove = null;
        msg = 'Conector manual quitado entre ' + ra.id + ' y ' + rbb.id + ' (solo aristas MANUAL).';
      }
      sbxRender();
      say(msg);
    } catch (err) { say('Error: ' + err.message); }
  }

  function sbxOnRootClick(ev) {
    const t = ev.target;
    if (t.closest('.rdo-sbx-close')) { sbxClose(); return; }
    if (t.closest('.rdo-sbx-reset')) { sbxSeed(); sbxRender(); return; }
    if (t.closest('.rdo-sbx-addbtn')) {
      const inp = document.querySelector('#rdo-sbx .rdo-sbx-add');
      const id = inp ? String(inp.value || '').trim() : '';
      if (!DISC_ID_RE.test(id)) {
        const st = document.querySelector('#rdo-sbx .rdo-sbx-status');
        if (st) st.textContent = 'Escribe un Discord ID valido (16-21 digitos).';
        return;
      }
      const s = state.sbx;
      if (s.cells.some(c => c && c.kind === 'discord' && c.id === id)) {
        const st = document.querySelector('#rdo-sbx .rdo-sbx-status');
        if (st) st.textContent = 'Ese Discord ya esta en la baseplate.';
        return;
      }
      const free = s.cells.findIndex(c => !c);
      if (free < 0) {
        const st = document.querySelector('#rdo-sbx .rdo-sbx-status');
        if (st) st.textContent = 'Baseplate lleno (16 celdas): reinicia o cierra.';
        return;
      }
      s.cells[free] = { kind: 'discord', id, label: 'discord ' + id.slice(-4) };
      sbxRender();
      return;
    }
    /* v1.16: quitar conectores desde la lista (fiable) o desde la linea */
    const delBtn = t.closest('.rdo-sbx-edge-del');
    if (delBtn) {
      const s = state.sbx;
      const ei = Number(delBtn.dataset.ei);
      if (s.pendingRemove === ei) { sbxRemoveEdge(ei); }
      else {
        s.pendingRemove = ei;
        sbxRender();
        const st = document.querySelector('#rdo-sbx .rdo-sbx-status');
        if (st) st.textContent = 'Conector seleccionado: confirma para quitarlo (borra el vinculo).';
      }
      return;
    }
    const line = t.closest('.rdo-sbx-edge');
    if (line) {
      const s = state.sbx;
      const ei = Number(line.dataset.ei);
      if (s.pendingRemove === ei) { sbxRemoveEdge(ei); }
      else {
        s.pendingRemove = ei;
        sbxDrawEdges();
        const st = document.querySelector('#rdo-sbx .rdo-sbx-status');
        if (st) st.textContent = 'Conector seleccionado: pica OTRA VEZ para quitarlo (borra el vinculo).';
      }
      return;
    }
    const cell = t.closest('.rdo-sbx-cell');
    if (cell) {
      const s = state.sbx;
      const idx = Number(cell.dataset.idx);
      if (s.sel == null) {
        s.sel = idx;
        sbxRender();
        return;
      }
      if (s.sel === idx) { s.sel = null; sbxRender(); return; }
      const a = s.sel, b = idx;
      s.sel = null;
      sbxConnect(a, b);
      return;
    }
  }

  /* Carga/agregacion completa desde el engine */
  async function refresh() {
    state.loading = true;
    state.data = null;
    body.innerHTML = '<div class="rdo-empty">Consultando APIs de Roblox...</div>';
    try {
      state.data = await window.RDOSend('getPanelData', { userId });
    } catch (e) {
      state.data = null;
      sub.textContent = 'Error: ' + e.message;
    }
    state.loading = false;
    render();
  }

  /* Eventos por delegacion */
  panel.addEventListener('click', async ev => {
    const t = ev.target;

    if (t.closest('.rdo-close')) {
      /* El cierre lo gestiona el shell (ui.js) degradando con el modal */
      root.dispatchEvent(new CustomEvent('rdo:close', { bubbles: true }));
      return;
    }
    if (t.closest('.rdo-min')) {
      state.minimized = !state.minimized;
      panel.classList.toggle('rdo-minimized', state.minimized);
      return;
    }
    if (t.closest('.rdo-refresh')) { refresh(); return; }

    /* ===== v1.8: navegacion por pestañas (layout BetterBlox) ===== */
    if (t.closest('.rdo-navbtn')) {
      const next = t.closest('.rdo-navbtn').dataset.tab;
      if (next && next !== state.tab) {
        state.tab = next;
        render();
        /* Al abrir la pestaña Discord, carga la subvista activa */
        if (state.tab === 'discord') loadDiscTabData();
      }
      return;
    }

    /* ===== v1.8: sondeo puntual de presencia del objetivo ===== */
    if (t.closest('.rdo-pres-poll')) {
      sub.textContent = 'Sondeando presencia del usuario...';
      try {
        await window.RDOSend('presenceUser', { userId });
        sub.textContent = 'Presencia actualizada.';
        await refresh();
      } catch (e) {
        sub.textContent = 'Sondeo no disponible: ' + e.message;
      }
      return;
    }

    /* ===== v1.6: modo web + tracking + DeepScan ===== */
    if (t.closest('.rdo-max')) { toggleWebMode().catch(e => { sub.textContent = 'Error: ' + e.message; }); return; }
    if (t.closest('.rdo-track')) {
      try {
        if (state.data && state.data.track && state.data.track.tracked) {
          await window.RDOSend('untrack', { userId });
          sub.textContent = 'Tracking detenido (eventos de disco borrados).';
        } else {
          await window.RDOSend('track', { userId });
          sub.textContent = 'Tracking activo: se guarda cada cambio en disco (delta, poda 45d).';
        }
        await refresh();
      } catch (e) { sub.textContent = 'Error: ' + e.message; }
      return;
    }
    if (t.closest('.rdo-tl-build')) {
      sub.textContent = 'Reconstruyendo linea de tiempo via badges...';
      try {
        const r = await window.RDOSend('trackTimeline', { userId });
        sub.textContent = 'Linea de tiempo: +' + (r && r.added != null ? r.added : 0)
          + ' eventos nuevos (' + ((r && r.total) || 0) + ' en disco).';
        await loadTimeline();
      } catch (e) { sub.textContent = 'Error: ' + e.message; }
      return;
    }
    if (t.closest('.rdo-tl-load')) { await loadTimeline(); return; }
    if (t.closest('.rdo-deep-scan')) {
      sub.textContent = 'DeepScan: cruzando huellas estaticas (amigos, grupos, badges, favoritos, nombres)...';
      try {
        const r = await window.RDOSend('deepScan', { userId });
        state.deep = r;
        sub.textContent = 'DeepScan: ' + (r.scanned || 0) + ' cuenta(s) cruzada(s).';
        render();
      } catch (e) { sub.textContent = 'Error: ' + e.message; }
      return;
    }
    /* ===== v1.16: descartar candidato del DeepScan (falso positivo) ===== */
    if (t.closest('.rdo-deep-dismiss')) {
      const uid = String((t.closest('.rdo-deep-dismiss').dataset || {}).uid || '');
      if (!uid) return;
      sub.textContent = 'Descartando candidato ' + uid + ' (falso positivo declarado)...';
      try {
        await window.RDOSend('deepDismiss', { candidateId: Number(uid) });
        if (state.deep && Array.isArray(state.deep.candidates)) {
          state.deep.candidates = state.deep.candidates.filter(c => Number(c.userId) !== Number(uid));
          state.deep.dismissed = (state.deep.dismissed || 0) + 1;
        }
        sub.textContent = 'Candidato ' + uid + ' descartado: no vuelve a cruzarse.';
        render();
      } catch (e) { sub.textContent = 'Error: ' + e.message; }
      return;
    }
    /* ===== v1.16: quitar UNA arista del grafo ===== */
    if (t.closest('.rdo-edge-del')) {
      const btn = t.closest('.rdo-edge-del');
      const other = String((btn.dataset || {}).other || '');
      const type = String((btn.dataset || {}).type || '');
      if (!other || !type) return;
      sub.textContent = 'Quitando arista ' + type + ' con ' + other + '...';
      try {
        await window.RDOSend('removeAltEdge', { userId, other: Number(other), type });
        sub.textContent = 'Arista quitada del grafo.';
        await refresh();
      } catch (e) { sub.textContent = 'Error: ' + e.message; }
      return;
    }
    /* ===== v1.16: purgar aristas debiles del DeepScan ===== */
    if (t.closest('.rdo-purge-weak')) {
      const st = panel.querySelector('.rdo-purge-status');
      if (st) st.textContent = 'Purgando aristas debiles (favoritos/nombres/grupos/amigos/medallas)...';
      try {
        const r = await window.RDOSend('purgeWeakEdges', { userId });
        if (st) st.textContent = 'Limpias: ' + ((r && r.removed) || 0) + ' arista(s) debil(es) quitada(s). Manuales y observaciones directas intactas.';
        sub.textContent = 'Grafo limpio: ' + ((r && r.removed) || 0) + ' arista(s) debil(es) quitada(s).';
        await refresh();
      } catch (e) { if (st) st.textContent = 'Error: ' + e.message; }
      return;
    }
    /* ===== v1.16: card de medallas (paginada) ===== */
    if (t.closest('.rdo-bdg-load')) {
      state.bdg = { items: [], nextCursor: null, done: false, loading: false, opened: true, filter: state.bdg.filter || '' };
      await badgesLoadPage(true);
      return;
    }

    /* ===== v1.10: inventario bajo demanda (solo si es publico) =====
       v1.14: con privacidad confirmada por can-view-inventory, el engine
       cortocircuita y devuelve hidden:true sin 5 llamadas condenadas. */
    if (t.closest('.rdo-inv-scan')) {
      sub.textContent = 'Escaneando inventario (tipos publicos)...';
      try {
        const r = await window.RDOSend('inventoryScan', { userId });
        state.inventory = r;
        const pub = (r.types || []).filter(x => x.private === false && x.count != null);
        sub.textContent = r.hidden
          ? 'Inventario OCULTO (can-view-inventory: false) — escaneo ahorrado.'
          : pub.length
            ? 'Inventario: ' + pub.map(x => 'tipo ' + x.type + ': ' + x.count).join(' · ')
            : 'Inventario privado (403) o sin datos publicos.';
        render();
      } catch (e) { sub.textContent = 'Error: ' + e.message; }
      return;
    }

    /* ===== v1.14: chequeo manual de posesion de un item concreto ===== */
    if (t.closest('.rdo-item-check')) {
      const type = (panel.querySelector('.rdo-item-type') || {}).value || 'Asset';
      const idRaw = String(((panel.querySelector('.rdo-item-id') || {}).value) || '').trim();
      const out = panel.querySelector('.rdo-item-out');
      if (!/^\d+$/.test(idRaw)) {
        if (out) out.textContent = 'itemId invalido: introduce solo numeros.';
        return;
      }
      if (out) out.textContent = 'Comprobando ' + type + ' ' + idRaw + '...';
      try {
        const r = await window.RDOSend('itemCheck', { userId, itemType: type, itemId: Number(idRaw) });
        if (out) out.textContent = r.private === true
          ? type + ' ' + idRaw + ': SIN DATO (inventario privado 403).'
          : (r.owned === true
            ? type + ' ' + idRaw + ': SI lo posee' + (r.count != null ? ' (' + r.count + ' registro/s)' : '') + '.'
            : (r.owned === false
              ? type + ' ' + idRaw + ': NO lo posee.'
              : type + ' ' + idRaw + ': sin dato (error de red o item inexistente).'));
      } catch (e) { if (out) out.textContent = 'Error: ' + e.message; }
      return;
    }

    /* ===== v1.15: intel de GRUPO bajo demanda (renames + juegos del grupo) ===== */
    if (t.closest('.rdo-gintel-btn')) {
      const gid = String((t.closest('.rdo-gintel-btn').dataset || {}).gid || '');
      const out = gid ? panel.querySelector('.rdo-gintel-out[data-gout="' + gid + '"]') : null;
      if (out) out.innerHTML = '<div class="rdo-dim">Consultando intel del grupo ' + esc(gid) + '...</div>';
      try {
        const r = await window.RDOSend('groupIntel', { groupId: Number(gid) });
        if (out) out.innerHTML = groupIntelHtml(r);
      } catch (e) { if (out) out.textContent = 'Error: ' + e.message; }
      return;
    }

    /* ===== v1.15: favoritos + media del universo (juegos creados) ===== */
    if (t.closest('.rdo-gfav-btn')) {
      const uid = String((t.closest('.rdo-gfav-btn').dataset || {}).uid || '');
      const out = uid ? panel.querySelector('.rdo-gfav-out[data-uout="' + uid + '"]') : null;
      if (out) out.innerHTML = '<div class="rdo-dim">Consultando universo ' + esc(uid) + '...</div>';
      try {
        const r = await window.RDOSend('gameIntel', { universeId: Number(uid) });
        if (out) out.innerHTML = gameIntelHtml(r);
      } catch (e) { if (out) out.textContent = 'Error: ' + e.message; }
      return;
    }

    /* ===== v1.15: bundles que contienen un asset (coleccionables) ===== */
    if (t.closest('.rdo-bundles-btn')) {
      const aid = String((t.closest('.rdo-bundles-btn').dataset || {}).aid || '');
      const out = aid ? panel.querySelector('.rdo-bundles-out[data-aout="' + aid + '"]') : null;
      if (out) out.innerHTML = '<div class="rdo-dim">Consultando bundles del asset ' + esc(aid) + '...</div>';
      try {
        const r = await window.RDOSend('assetBundles', { assetId: Number(aid) });
        if (out) out.innerHTML = bundlesHtml(r);
      } catch (e) { if (out) out.textContent = 'Error: ' + e.message; }
      return;
    }

    /* ===== v1.14: diagnostico de sesion del investigador ===== */
    if (t.closest('.rdo-session-check')) {
      const out = panel.querySelector('.rdo-session-out');
      if (out) out.textContent = 'Comprobando sesion...';
      try {
        const r = await window.RDOSend('sessionCheck', {});
        if (out) out.textContent = r.ok
          ? 'Sesion activa' + (r.name ? ': ' + r.name + ' #' + r.userId : '') + ' — presence/CSRF y llamadas con cookie operativos.'
          : 'Sesion NO disponible (' + (r.reason || '401') + '): presence y llamadas con cookie fallaran hasta iniciar sesion.';
      } catch (e) { if (out) out.textContent = 'Error: ' + e.message; }
      return;
    }

    /* v1.4: "Conectar Alt" de la barra de acciones — v1.8: cambia a la
       pestaña Alts (donde vive el formulario) y lleva el foco al input.
       El vinculo es bidireccional y persistente. */
    if (t.closest('.rdo-connect-alt')) {
      if (state.tab !== 'alts') {
        state.tab = 'alts';
        render();
      }
      const input = panel.querySelector('.rdo-alt-target');
      if (input) {
        input.scrollIntoView({ block: 'center', behavior: 'smooth' });
        setTimeout(() => input.focus(), 250);
      }
      return;
    }

    /* v1.4: "Copiar Dossier" — dossier de texto al portapapeles, listo
       para pegar en reportes/Discord sin pasar por descargas. */
    if (t.closest('.rdo-copy-dossier')) {
      sub.textContent = 'Generando dossier...';
      try {
        const doc = await window.RDOSend('dossierText', { userId });
        const ok = await copyText(doc && doc.text ? doc.text : '');
        sub.textContent = ok
          ? 'Dossier copiado al portapapeles.'
          : 'No se pudo copiar; usa los botones TXT/MD/JSON.';
      } catch (e) {
        sub.textContent = 'Error: ' + e.message;
      }
      return;
    }

    if (t.closest('.rdo-dossier-md')) {
      await window.RDOSend('exportDossier', { userId, format: 'md' })
        .catch(e => { sub.textContent = 'Error: ' + e.message; });
      return;
    }
    if (t.closest('.rdo-dossier-txt')) {
      await window.RDOSend('exportDossier', { userId, format: 'txt' })
        .catch(e => { sub.textContent = 'Error: ' + e.message; });
      return;
    }
    if (t.closest('.rdo-dossier-json')) {
      await window.RDOSend('exportDossier', { userId, format: 'json' })
        .catch(e => { sub.textContent = 'Error: ' + e.message; });
      return;
    }
    if (t.closest('.rdo-link-alt')) {
      const target = (panel.querySelector('.rdo-alt-target') || {}).value || '';
      const note = (panel.querySelector('.rdo-alt-note') || {}).value || '';
      if (!target.trim()) return;
      try {
        await window.RDOSend('addAltEdge', { userId, target: target.trim(), note });
        await refresh();
      } catch (e) { sub.textContent = 'Error: ' + e.message; }
      return;
    }
    if (t.closest('.rdo-save-note')) {
      const note = (panel.querySelector('.rdo-note') || {}).value || '';
      await window.RDOSend('saveNote', { userId, note });
      sub.textContent = 'Nota guardada';
      return;
    }
    if (t.closest('.rdo-scan')) {
      const lastPlace = state.data && state.data.history.entries[0];
      if (!lastPlace) return;
      sub.textContent = 'Escaneando servidores del place ' + lastPlace.placeId + '...';
      try {
        const r = await window.RDOSend('scanPlace', { placeId: lastPlace.placeId });
        sub.textContent = 'Escaneo: ' + r.players + ' jugadores leidos';
        await refresh();
      } catch (e) {
        sub.textContent = 'Escaneo no disponible: ' + e.message;
      }
      return;
    }
    if (t.closest('.rdo-base-pin')) {
      await window.RDOSend('pinBaseline', { userId })
        .catch(e => { sub.textContent = 'Error: ' + e.message; });
      sub.textContent = 'Linea base fijada';
      await refresh();
      return;
    }
    if (t.closest('.rdo-base-unpin')) {
      await window.RDOSend('unpinBaseline', { userId });
      await refresh();
      return;
    }
    if (t.closest('.rdo-prev')) { state.page = Math.max(0, state.page - 1); render(); return; }
    if (t.closest('.rdo-next')) { state.page += 1; render(); return; }

    /* ===== v1.5: tarjeta Discord (OSINT) ===== */
    if (t.closest('.rdo-dtab')) {
      const b = t.closest('.rdo-dtab');
      state.disc.tab = b.dataset.tab;
      panel.querySelectorAll('.rdo-dtab').forEach(x =>
        x.classList.toggle('active', x.dataset.tab === state.disc.tab));
      renderDiscView();
      if (state.disc.tab === 'perfil') loadDiscPerfil();
      else if (state.disc.tab === 'servidores') loadDiscServidores();
      else if (state.disc.tab === 'conexiones') loadDiscConexiones();
      else loadDiscResenas();
      return;
    }
    if (t.closest('.rdo-disc-search')) {
      state.disc.input = discIdInput();
      state.disc.data.perfil = null;
      renderDiscView();
      await loadDiscPerfil();
      return;
    }
    /* v1.16: SOLO REVISAR — lectura pura del ID (sin vincular nada) */
    if (t.closest('.rdo-disc-review')) {
      await loadDiscReview();
      return;
    }
    /* v1.16: METODO SANDBOX — card con baseplate 4x4 para conectar */
    if (t.closest('.rdo-disc-sandbox')) {
      sbxOpen();
      return;
    }
    /* v1.7: decodificador de Snowflakes — calculo LOCAL en el propio
       content script (snowflakeDecode viene de shared/constants.js):
       cero mensajes al SW y cero consultas de red. */
    if (t.closest('.rdo-disc-decode')) {
      const id = discIdInput() || discStoredId() || '';
      if (!id) {
        setDiscStatus('Escribe un Discord ID para decodificarlo.');
        return;
      }
      state.disc.input = id;
      state.disc.decoded = snowflakeDecode(id);
      renderDiscDecode();
      return;
    }
    /* v1.7: pivoteo de alias (Maigret local) */
    if (t.closest('.rdo-pivot-run')) {
      const inp = panel.querySelector('.rdo-pivot-term');
      const term = inp ? inp.value.trim() : '';
      if (!term) { sub.textContent = 'Escribe un alias/ID para pivotar.'; return; }
      state.pivotTerm = term;
      sub.textContent = 'Pivotando "' + term + '" sobre los indices locales...';
      try {
        const r = await window.RDOSend('pivotScan', { term });
        state.pivot = r;
        sub.textContent = 'Pivote: ' + ((r && r.total) || 0) + ' coincidencia(s) en '
          + ((r && r.groups) || []).length + ' indice(s).';
        render();
      } catch (e) { sub.textContent = 'Error: ' + e.message; }
      return;
    }
    /* v1.9: grafo de relaciones exportable (idea BloxFinder) */
    if (t.closest('.rdo-graph-run')) {
      const btn = t.closest('.rdo-graph-run');
      const fmt = btn.getAttribute('data-fmt') === 'md' ? 'md' : 'json';
      const st = panel.querySelector('.rdo-graph-status');
      if (st) st.textContent = 'Armando grafo de ' + userId + ' (cruce con expediente + cadena de alts local)...';
      try {
        const r = await window.RDOSend('exportGraph', { userId, format: fmt });
        if (st) st.textContent = 'Grafo ' + ((r && r.filename) || fmt) + ': '
          + ((r && r.nodes) || 0) + ' nodos / ' + ((r && r.edges) || 0) + ' aristas'
          + ' (alts: ' + ((r && r.altMembers) || 0) + '). Descargado.';
      } catch (e) { if (st) st.textContent = 'Error: ' + e.message; }
      return;
    }
    /* ===== v1.12: interruptor del MODO COMPLETO de amigos (edicion testers) ===== */
    if (t.closest('.rdo-full-toggle')) {
      toggleFullSocial().catch(e => {
        const st = panel.querySelector('.rdo-fr-status');
        if (st) st.textContent = 'Error: ' + e.message;
      });
      return;
    }
    /* ===== v1.11: revelacion excepcional de la lista de amigos =====
       Flujo en dos pasos: (1) armar con advertencia, (2) justificacion
       escrita + consentimiento (expira en 15 min) + auditoria local. */
    if (t.closest('.rdo-fr-reveal')) {
      state.fr.armed = true;
      render();
      return;
    }
    if (t.closest('.rdo-fr-cancel')) {
      state.fr.armed = false;
      render();
      return;
    }
    if (t.closest('.rdo-fr-confirm')) {
      const ta = panel.querySelector('.rdo-fr-reason');
      const reason = (ta && ta.value ? ta.value : state.fr.reason || '').trim();
      state.fr.reason = reason;
      const st = panel.querySelector('.rdo-fr-status');
      if (reason.length < 10) {
        if (st) st.textContent = 'Justificacion insuficiente: describe el caso (minimo 10 caracteres).';
        return;
      }
      if (st) st.textContent = 'Registrando consentimiento y auditoria local...';
      try {
        await window.RDOSend('ethicsConsent', { grant: true, reason });
        const r = await window.RDOSend('friendsReveal', { userId, reason });
        if (r && r.needConsent) {
          if (st) st.textContent = r.error || 'Sin consentimiento vigente.';
        } else {
          state.fr.armed = false;
          state.fr.revealed = r;
          state.fr.revealedAt = new Date().toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
        }
        render();
      } catch (e) { if (st) st.textContent = 'Error: ' + e.message; }
      return;
    }
    if (t.classList && t.classList.contains('rdo-fr-reason')) {
      state.fr.reason = t.value || '';
      return;
    }
    if (t.closest('.rdo-disc-link')) {
      const id = discIdInput() || discStoredId();
      if (!DISC_ID_RE.test(id)) {
        setDiscStatus('Escribe un Discord ID valido (16-21 digitos) antes de vincular.');
        return;
      }
      setDiscStatus('Vinculando Roblox ' + userId + ' \u2194 ' + id + '...');
      try {
        const r = await window.RDOSend('discordLink', { userId, discordId: id, note: '' });
        let txt = 'Vinculado: Roblox ' + userId + ' \u2194 ' + id
          + (r.createdAt ? ' (creado ' + r.createdAt + ')' : '');
        if (r.collisions && r.collisions.length) {
          txt += ' · MISMO Discord en ' + r.collisions.length + ' cuenta(s) mas: '
            + r.collisions.map(c => c.username || c.userId).join(', ')
            + (r.edge ? ' — arista DISCORD añadida al grafo de alts.' : '');
        }
        setDiscStatus(txt);
        state.disc.data = {};
        state.disc.loaded = false;
        await refresh();
      } catch (e) { setDiscStatus('Error: ' + e.message); }
      return;
    }
    if (t.closest('.rdo-disc-unlink')) {
      try {
        await window.RDOSend('discordUnlink', { userId });
        setDiscStatus('Vinculo Discord eliminado.');
        state.disc.data = {};
        state.disc.loaded = false;
        await refresh();
      } catch (e) { setDiscStatus('Error: ' + e.message); }
      return;
    }
    if (t.closest('.rdo-inv-add')) {
      const id = discEffectiveId();
      if (!DISC_ID_RE.test(id)) {
        setDiscStatus('Escribe o vincula un Discord ID antes de añadir invitaciones.');
        return;
      }
      const codeInput = panel.querySelector('.rdo-inv-code');
      const code = codeInput ? codeInput.value.trim() : '';
      if (!code) return;
      try {
        await window.RDOSend('discordInviteAdd', { discordId: id, code });
        if (codeInput) codeInput.value = '';
        state.disc.data.servidores = await window.RDOSend('discordInvites', { discordId: id });
        renderDiscView();
      } catch (e) { setDiscStatus('Error: ' + e.message); }
      return;
    }
    if (t.closest('.rdo-inv-del')) {
      const id = discEffectiveId();
      const code = t.closest('.rdo-inv-del').dataset.code;
      if (!id || !code) return;
      try {
        await window.RDOSend('discordInviteRemove', { discordId: id, code });
        state.disc.data.servidores = await window.RDOSend('discordInvites', { discordId: id });
        renderDiscView();
      } catch (e) { setDiscStatus('Error: ' + e.message); }
      return;
    }
    if (t.closest('.rdo-rev-save')) {
      const id = discEffectiveId();
      const ta = panel.querySelector('.rdo-rev-note');
      const txt = ta ? ta.value.trim() : '';
      if (!DISC_ID_RE.test(id)) {
        setDiscStatus('Escribe o vincula un Discord ID antes de guardar notas.');
        return;
      }
      if (!txt) { setDiscStatus('Escribe la nota antes de guardar.'); return; }
      try {
        const r = await window.RDOSend('discordSaveNote', { discordId: id, note: txt });
        const prev = state.disc.data.resenas || {};
        state.disc.data.resenas = {
          ok: true,
          external: prev.external || { available: false, reason: 'sin_fuente' },
          local: r.local || []
        };
        renderDiscView();
        setDiscStatus('Nota guardada para ' + id + '.');
      } catch (e) { setDiscStatus('Error: ' + e.message); }
      return;
    }
    if (t.closest('.rdo-cfg-save')) {
      const val = sel => { const n = panel.querySelector(sel); return n ? n.value : ''; };
      const parseHdrs = s => {
        const out = {};
        for (const line of String(s || '').split(/\n+/)) {
          const i = line.indexOf(':');
          if (i > 0) out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
        }
        return out;
      };
      try {
        const pub = panel.querySelector('.rdo-cfg-pub');
        const r = await window.RDOSend('discordSetCfg', { cfg: {
          userEndpoint: val('.rdo-cfg-user'),
          userHeaders: parseHdrs(val('.rdo-cfg-user-h')),
          reviewsEndpoint: val('.rdo-cfg-reviews'),
          reviewsHeaders: parseHdrs(val('.rdo-cfg-reviews-h')),
          /* v1.16: opt-in de la fuente publica (japi.rest) */
          usePublicConnector: !!(pub && pub.checked)
        } });
        state.disc.cfg = r.cfg;
        state.disc.data = {}; // nueva fuente: invalida las subvistas cacheadas
        setDiscStatus('Config guardada. Fuente de perfil: '
          + (r.cfg.userEndpoint || (r.cfg.usePublicConnector ? 'publica (japi.rest, opt-in)' : 'ninguna')) + '.');
        fillDiscCfg();
        renderDiscView();
      } catch (e) { setDiscStatus('Error: ' + e.message); }
      return;
    }
  });

  /* v1.5: conserva la entrada del Discord ID entre re-renders del panel.
     v1.7: tambien el termino del pivote.
     v1.16: filtros de la zona de amigos y de la card de medallas — repintan
     SOLO su lista (sin re-render del panel, el foco del input se queda). */
  panel.addEventListener('input', ev => {
    if (ev.target.classList && ev.target.classList.contains('rdo-disc-id')) {
      state.disc.input = ev.target.value;
    }
    if (ev.target.classList && ev.target.classList.contains('rdo-pivot-term')) {
      state.pivotTerm = ev.target.value;
    }
    if (ev.target.classList && ev.target.classList.contains('rdo-fz-filter')) {
      state.fzFilter = ev.target.value;
      const listEl = panel.querySelector('.rdo-fz-list');
      if (listEl) {
        mountFriendsZone();
        /* mountFriendsZone re-lee el valor guardado; restaurar foco */
        const inp = panel.querySelector('.rdo-fz-filter');
        if (inp) { inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); }
      }
    }
    if (ev.target.classList && ev.target.classList.contains('rdo-bdg-filter')) {
      state.bdg.filter = ev.target.value;
      badgesRenderList();
      const inp = panel.querySelector('.rdo-bdg-filter');
      if (inp) { inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); }
    }
  });

  /* v1.16: scroll de la card de medallas — al llegar al final pide la
     siguiente tanda por cursor (si queda). Listener delegado en el panel:
     el contenedor se recrea con cada render, pero el evento burbuja. */
  panel.addEventListener('scroll', ev => {
    if (!ev.target.classList || !ev.target.classList.contains('rdo-bdg-list')) return;
    const box = ev.target;
    const b = state.bdg;
    if (b.loading || b.done || !b.nextCursor) return;
    if (box.scrollTop + box.clientHeight >= box.scrollHeight - 60) badgesLoadPage(false);
  }, true);

  /* Montaje: registrar en watchlist (genera sondeo inmediato) y cargar datos */
  (async () => {
    try { await window.RDOSend('watch', { userId }); } catch (e) { /* sin sesion */ }
    /* v1.5: config del conector Discord (para rellenar la tarjeta) */
    window.RDOSend('discordGetCfg', {})
      .then(c => { state.disc.cfg = c; fillDiscCfg(); })
      .catch(() => {});
    await refresh();
  })();

  return { refresh };
}
