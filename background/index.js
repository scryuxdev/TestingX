/* RBLX Detective OSINT - background/index.js
   Punto de entrada del service worker (Manifest V3). Importa los modulos en
   orden (constants -> storage -> bridge WASM -> infraestructura -> dominio ->
   engine) y registra listeners de mensajes, alarmas y cambios de modo.

   v1.4 - Capa nativa WASM: Bridge.init() carga rust_core.wasm (cruce de IDs,
   BFS de alts, agregacion 45d) y cpp_math.wasm (riesgo en lote, curvas,
   anomalias). Si el .wasm no esta compilado o falla, todo sigue en JS.

   v1.2 - Optimizacion de memoria (equipos de 4 GB):
   - La alarma de presencia SOLO existe en Modo Detective OSINT.
   - Al cambiar a Modo Normal se cancela la alarma: el SW deja de despertarse
     cada minuto y no ejecuta correlacion de alts, Bloxlink ni medallas.
   - Al volver a OSINT se recrea la alarma y se lanza un sondeo inmediato. */

importScripts(
  '../shared/constants.js',
  '../shared/storage.js',
  '../shared/bridge.js',
  '../shared/idb.js',
  'queue.js',
  'cache.js',
  'lists.js',
  'bloxlink.js',
  'discord_osint.js',
  'history.js',
  'alts.js',
  'graph.js',
  'baseline.js',
  'track.js',
  'deepalts.js',
  'risk.js',
  'dossier.js',
  'pivot.js',
  'ethics.js',   // v1.11: minimizacion de terceros + auditoria (debe cargar ANTES de engine)
  'engine.js'
);

/* Carga de los modulos WASM en segundo plano (no bloquea: los metodos del
   Bridge usan el camino JS hasta que el .wasm queda listo). */
Bridge.init().catch(() => {});

/* Router de mensajes: panel y popup -> engine */
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.ns !== RDO.MSG_NS) return;
  Engine.handle(msg.action, msg.payload || {})
    .then(r => sendResponse(r === undefined ? { ok: true } : r))
    .catch(e => sendResponse({ error: String((e && e.message) || e) }));
  return true; // respuesta asincrona
});

/* Al cambiar el modo desde cualquier contexto (FAB, popup, otra pestana):
   - osint  -> crear alarma de presencia + sondeo inmediato
   - normal -> cancelar la alarma (cero despertares del SW) */
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !(RDO.MODE_KEY in changes)) return;
  if (changes[RDO.MODE_KEY].newValue === RDO.MODE.OSINT) {
    chrome.alarms.create('rdo_presence', { periodInMinutes: RDO.PRESENCE_POLL_MINUTES });
    Engine.pollAll().catch(() => {});
  } else {
    chrome.alarms.clear('rdo_presence');
  }
});

/* Instalacion/actualizacion: migracion del viejo cfg.enabled -> extensionMode
   y creacion de alarmas (la de presencia solo si ya se esta en OSINT) */
chrome.runtime.onInstalled.addListener(async () => {
  try {
    const cur = await Store.getOne(RDO.MODE_KEY, null);
    if (cur !== RDO.MODE.OSINT && cur !== RDO.MODE.NORMAL) {
      const oldCfg = (await Store.getOne(KEYS.CFG, {})) || {};
      await Store.set({
        [RDO.MODE_KEY]: oldCfg.enabled === false ? RDO.MODE.NORMAL : RDO.MODE.OSINT
      });
    }
  } catch (e) { /* se usara el modo por defecto */ }

  chrome.alarms.create('rdo_lists', { periodInMinutes: RDO.LISTS_REFRESH_MINUTES });
  chrome.alarms.create('rdo_prune', { periodInMinutes: RDO.PRUNE_ALARM_MINUTES });
  getMode().then(m => {
    if (m === RDO.MODE.OSINT) {
      chrome.alarms.create('rdo_presence', { periodInMinutes: RDO.PRESENCE_POLL_MINUTES });
      Engine.pollAll().catch(() => {});
    }
  }).catch(() => {});
  Lists.refresh(true).catch(() => {});
});

/* Alarmas periodicas */
chrome.alarms.onAlarm.addListener(alarm => {
  if (alarm.name === 'rdo_presence') {
    /* Doble puerta: si el modo ya no es OSINT, la alarma se elimina sola */
    getMode().then(m => {
      if (m !== RDO.MODE.OSINT) return chrome.alarms.clear('rdo_presence');
      return Engine.pollAll().catch(() => {});
    }).catch(() => {});
  } else if (alarm.name === 'rdo_lists') {
    /* Las listas solo se refrescan si el motor OSINT esta activo */
    getMode().then(m => {
      if (m === RDO.MODE.OSINT) return Lists.refresh();
    }).catch(() => {});
  } else if (alarm.name === 'rdo_prune') {
    /* Poda de caches: mantenimiento local ligero, siempre activo */
    Cache.prune().catch(() => {});
    History.pruneAll().catch(() => {});
    /* v1.6: poda de eventos de tracking en IndexedDB (45 dias) */
    Track.prune().catch(() => {});
  }
});
