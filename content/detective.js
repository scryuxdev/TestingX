/* RBLX Detective OSINT - content/detective.js
   Capa de inyeccion (verde en la arquitectura). v1.3 sobre la base
   arquitectonica de nrmu9/ReBTRoblox:
   - Puente de mensajes hacia el service worker (window.RDOSend).
   - userId resuelto por el enrutado RDOPages (perfiles, /banned-users/...)
     con fallback ?username= (window.RDOCurrentUser).
   - Avistamientos DOM SOLO en Modo OSINT, con el watcher RDODom (sobrevive
     a re-renders de React) y AbortSignal para liberarlo al cambiar de modo.
   - La navegacion SPA la emite RDOPages hacia el shell (RDOShell.onNavigate). */

(function () {
  if (window.__rdoActive) return;
  window.__rdoActive = true;

  const Dom = window.RDODom;
  const Pages = window.RDOPages;

  /* Puente de mensajes: promesa sobre chrome.runtime.sendMessage */
  function sendMsg(action, payload = {}) {
    return new Promise((resolve, reject) => {
      try {
        chrome.runtime.sendMessage({ ns: RDO.MSG_NS, action, payload }, res => {
          const err = chrome.runtime.lastError;
          if (err) return reject(new Error(err.message));
          if (res && res.error) return reject(new Error(res.error));
          resolve(res);
        });
      } catch (e) {
        reject(e);
      }
    });
  }
  window.RDOSend = sendMsg;

  /* userId del perfil actual: tabla de paginas (incluye /banned-users/) y,
     en la variante legada ?username=NOMBRE, resolucion via SW (solo OSINT). */
  async function currentUserId() {
    const page = Pages.current();
    if (page.userId) return page.userId;
    if (page.legacyUsername && page.username) {
      try {
        const id = await sendMsg('resolveUsername', { username: page.username });
        if (id) return Number(id);
      } catch (e) { /* bloqueado en Modo Normal o sin sesion */ }
    }
    return null;
  }
  window.RDOCurrentUser = currentUserId;

  /* --- Avistamientos DOM (solo Modo OSINT, watcher con signal) --- */
  let sightingsCtrl = null;

  async function startSightings(userId) {
    if (sightingsCtrl || !userId || !Dom) return;
    sightingsCtrl = new AbortController();
    const signal = sightingsCtrl.signal;
    const seen = new Set();

    /* Enlaces a juegos dentro del encabezado del perfil: fuente "DOM".
       Selector actual del encabezado: .user-profile-header y sus secciones. */
    Dom.watch(
      '.user-profile-header a[href*="/games/"], section a[href*="/games/"], .profile-header a[href*="/games/"]',
      a => {
        const m = (a.getAttribute('href') || '').match(/\/games\/(\d+)/);
        if (!m || seen.has(m[1])) return;
        seen.add(m[1]);
        sendMsg('recordSighting', {
          userId,
          placeId: Number(m[1]),
          source: 'DOM'
        }).catch(() => {});
      },
      { signal, root: document }
    );
  }

  function stopSightings() {
    if (sightingsCtrl) {
      /* AbortSignal detiene el watcher RDODom (mismo patron que ReBTRoblox) */
      try { sightingsCtrl.abort(); } catch (e) {}
      sightingsCtrl = null;
    }
  }
  window.RDOStartSightings = startSightings;
  window.RDOStopSightings = stopSightings;

  /* Navegacion SPA la detecta RDOPages; aqui solo puentear al shell */
  Pages.watch(() => {
    if (window.RDOShell && typeof window.RDOShell.onNavigate === 'function') {
      window.RDOShell.onNavigate().catch(() => {});
    }
  });
})();
