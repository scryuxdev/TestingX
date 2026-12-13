/* RBLX Detective OSINT - content/ui.js
   Interfaz flotante integrada en Roblox (estilo BTRoblox). v1.2:
   - Boton discreto (FAB) en la esquina inferior derecha de roblox.com.
   - Mini-panel/modal PROPIO, separado del contenido de la pagina.
   - Selector de modo en tiempo real: Normal <-> Detective OSINT.
     Estado guardado en chrome.storage.local bajo la clave "extensionMode"
     ("normal" | "osint").
   - Al alternar el interruptor, el DOM reacciona AL INSTANTE (sin F5):
     chrome.storage.onChanged re-renderiza el modal y el service worker
     activa/pausa sus consultas OSINT. */

window.RDOShell = (function () {
  const MODE_KEY = RDO.MODE_KEY;            // 'extensionMode'
  const NORMAL = RDO.MODE.NORMAL;           // 'normal'
  const OSINT = RDO.MODE.OSINT;             // 'osint'

  const state = { mode: NORMAL, userId: null, panel: null, open: false };

  async function getMode() {
    const v = await Store.getOne(MODE_KEY, NORMAL);
    return v === OSINT ? OSINT : NORMAL;
  }

  function setMode(mode) {
    return Store.set({ [MODE_KEY]: mode === OSINT ? OSINT : NORMAL });
  }

  /* ---------- Construccion del DOM (FAB + modal) ---------- */

  function build() {
    if (document.getElementById('rdo-fab')) return;

    /* Boton flotante discreto */
    const fab = document.createElement('button');
    fab.id = 'rdo-fab';
    fab.type = 'button';
    fab.title = 'RBX Detective (Normal / Detective OSINT)';
    fab.innerHTML =
      '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">'
      + '<circle cx="10.5" cy="10.5" r="6" fill="none" stroke="currentColor" stroke-width="2.2"/>'
      + '<line x1="15.3" y1="15.3" x2="21" y2="21" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>'
      + '</svg>'
      + '<span class="rdo-fab-dot" id="rdo-fab-dot"></span>';
    fab.addEventListener('click', () => (state.open ? closeModal() : openModal()));
    document.body.appendChild(fab);

    /* Modal propio, separado del contenido de la pagina */
    const modal = document.createElement('div');
    modal.id = 'rdo-modal';
    modal.innerHTML =
      '<div class="rdo-modal-head">'
      + '<span class="rdo-modal-title">RBX DETECTIVE</span>'
      + '<div class="rdo-mswitch" id="rdo-mswitch" role="group" aria-label="Modo">'
      + '  <button type="button" class="rdo-msw-btn" data-mode="normal">Normal</button>'
      + '  <button type="button" class="rdo-msw-btn" data-mode="osint">Detective OSINT</button>'
      + '</div>'
      + '<button type="button" class="rdo-modal-close" id="rdo-modal-close" title="Cerrar">x</button>'
      + '</div>'
      + '<div class="rdo-modal-body" id="rdo-modal-body"></div>';
    document.body.appendChild(modal);

    document.getElementById('rdo-modal-close').addEventListener('click', closeModal);

    /* Interruptor de modo: escribe "extensionMode" y el listener de
       chrome.storage.onChanged aplica el cambio en caliente */
    document.getElementById('rdo-mswitch').addEventListener('click', ev => {
      const btn = ev.target.closest('.rdo-msw-btn');
      if (btn) setMode(btn.dataset.mode).catch(() => {});
    });

    /* El panel (panel.js) emite rdo:close al pulsar su boton de cerrar */
    modal.addEventListener('rdo:close', closeModal);
  }

  /* ---------- Render del cuerpo del modal segun el modo ---------- */

  function renderBody() {
    const body = document.getElementById('rdo-modal-body');
    if (!body) return;

    /* Destruir el panel anterior para liberar memoria */
    state.panel = null;
    body.innerHTML = '';

    if (state.mode !== OSINT) {
      body.innerHTML =
        '<div class="rdo-normal-view">'
        + '<div class="rdo-nv-badge">MODO NORMAL</div>'
        + '<div class="rdo-nv-title">Mejoras visuales activas</div>'
        + '<p>Interfaz limpia, sin ruido de investigacion. El service worker esta '
        + 'en reposo: <b>no</b> consulta presencia, alts, Bloxlink ni medallas.</p>'
        + '<p class="rdo-dim">Cambia a <b>Detective OSINT</b> para activar el grafo '
        + 'de alts, el historial de 45 dias, las alertas y los dossiers.</p>'
        + '</div>';
      return;
    }

    if (!state.userId) {
      body.innerHTML =
        '<div class="rdo-osint-hint">Modo Detective activo. Abre el perfil de un '
        + 'usuario de Roblox para analizarlo.</div>';
      return;
    }

    const holder = document.createElement('div');
    holder.className = 'rdo-modal-panel';
    body.appendChild(holder);
    if (typeof RDOPanel === 'function') {
      state.panel = RDOPanel(holder, state.userId);
    }
  }

  /* ---------- Aplicacion de modo (reaccion instantanea) ---------- */

  function applyMode(mode) {
    state.mode = mode;

    /* Interruptor */
    document.querySelectorAll('.rdo-msw-btn').forEach(b => {
      b.classList.toggle('active', b.dataset.mode === mode);
    });

    /* Punto de estado del boton flotante */
    const fab = document.getElementById('rdo-fab');
    if (fab) fab.classList.toggle('rdo-osint', mode === OSINT);

    /* v1.4: tema oscuro tipo terminal SOLO en Modo Detective; el modal
       conserva el tema neutral en Modo Normal. */
    const modal = document.getElementById('rdo-modal');
    if (modal) modal.classList.toggle('rdo-terminal', mode === OSINT);

    /* Observador DOM solo en OSINT y solo con perfil abierto */
    if (mode === OSINT && state.userId && window.RDOStartSightings) {
      window.RDOStartSightings(state.userId);
    } else if (window.RDOStopSightings) {
      window.RDOStopSightings();
    }

    /* Cuerpo del modal solo si esta abierto */
    if (state.open) renderBody();
  }

  /* ---------- Apertura/cierre del modal ---------- */

  function openModal() {
    const modal = document.getElementById('rdo-modal');
    if (!modal) return;
    state.open = true;
    modal.classList.add('rdo-open');
    renderBody();
  }

  function closeModal() {
    const modal = document.getElementById('rdo-modal');
    state.open = false;
    if (modal) modal.classList.remove('rdo-open');
    state.panel = null;
    const body = document.getElementById('rdo-modal-body');
    if (body) body.innerHTML = '';
  }

  /* ---------- v1.6: interfaz extendida (modo web) ----------
     Con rdo_cfg.webMode=true el modal se expande a pantalla grande (como
     una web OSINT tipo indica.blue / intelbyte) y el panel renderiza sus
     secciones extra (linea de tiempo + DeepScan). Sin recargar: el propio
     panel.js y este shell reaccionan a storage.onChanged. */

  function applyWebMode(on) {
    const modal = document.getElementById('rdo-modal');
    if (modal) modal.classList.toggle('rdo-web', !!on);
    /* El cuerpo re-renderiza para añadir/quitar las secciones extra */
    if (state.open) renderBody();
  }

  async function applyWebModeFromCfg() {
    const cfg = Object.assign({}, DEFAULT_CFG, await Store.getOne(KEYS.CFG, {}));
    applyWebMode(cfg.webMode === true);
  }

  /* ---------- Navegacion SPA (cambio de perfil sin recargar) ---------- */

  async function onNavigate() {
    let uid = null;
    try { uid = await window.RDOCurrentUser(); } catch (e) { uid = null; }
    const changed = uid !== state.userId;
    state.userId = uid;

    if (state.mode === OSINT) {
      if (uid && window.RDOStartSightings) await window.RDOStartSightings(uid);
      else if (window.RDOStopSightings) window.RDOStopSightings();
      if (state.open && changed) renderBody();
    }
  }

  /* ---------- Arranque ---------- */

  async function init() {
    build();
    try { state.userId = await window.RDOCurrentUser(); } catch (e) { state.userId = null; }
    const mode = await getMode();
    applyMode(mode);

    /* Reaccion en caliente: cualquier contexto (FAB, popup, otra pestana)
       que escriba "extensionMode" actualiza esta pestana sin recargar */
    try {
      chrome.storage.onChanged.addListener((changes, area) => {
        if (area === 'local' && MODE_KEY in changes) {
          applyMode(changes[MODE_KEY].newValue === OSINT ? OSINT : NORMAL);
        }
        /* v1.6: reaccion en caliente a la config (interfaz extendida). Si se
           activa webMode desde el popup o el boton ⤢ del panel, el modal se
           hace grande al instante, sin recargar. */
        if (area === 'local' && KEYS.CFG in changes) {
          applyWebMode((changes[KEYS.CFG].newValue || {}).webMode === true);
        }
      });
    } catch (e) { /* entorno sin storage.onChanged */ }

    /* v1.6: estado inicial de la interfaz extendida */
    applyWebModeFromCfg().catch(() => {});
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => setTimeout(init, 300));
  } else {
    setTimeout(init, 300);
  }

  return { onNavigate, openModal, closeModal, setMode, getMode };
})();
