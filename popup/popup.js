/* RBLX Detective OSINT - popup/popup.js
   Configuracion del investigador: modo detective, pesos de senales, listas
   versionadas (remota + local), guilds de Bloxlink e import/export de snapshots.
   Corresponde a la capa cian "Configuracion" de la arquitectura. */

function sendMsg(action, payload = {}) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage({ ns: RDO.MSG_NS, action, payload }, res => {
      const err = chrome.runtime.lastError;
      if (err) return reject(new Error(err.message));
      if (res && res.error) return reject(new Error(res.error));
      resolve(res);
    });
  });
}

const WEIGHT_LABELS = {
  flaggedGroup: 'Grupo marcado',
  flaggedOwner: 'Owner marcado',
  sessionSwitch: 'Cambio de sesion (~60s)',
  copresence: 'Co-presencia',
  bloxlink: 'Vinculo Bloxlink',
  manualNote: 'Nota/vinculo manual',
  nameChurn: 'Rotacion de username',
  smallGuild: 'Guild comun pequena (<50k)',
  badgeOverlap: 'Solapamiento de medallas',
  accountAge: 'Cuenta reciente (<90 dias)',
  anomaly: 'Anomalia (pico z-score de nombres)'
};

function setOut(id, text, cls) {
  const n = document.getElementById(id);
  n.textContent = text;
  n.className = 'dim small ' + (cls || '');
}

async function loadCfg() {
  const cfg = Object.assign({}, DEFAULT_CFG, await Store.getOne(KEYS.CFG, DEFAULT_CFG));
  document.getElementById('ver').textContent = 'v' + RDO.VERSION;
  document.getElementById('copresence').checked = cfg.copresenceEnabled !== false;
  document.getElementById('webMode').checked = cfg.webMode === true;
  /* v1.12 (edicion testers): modo completo de amigos (por defecto ON en
     esta build; al desactivarlo vuelve el modo estricto v1.11). */
  document.getElementById('fullSocial').checked = cfg.fullSocial !== false;
  document.getElementById('remoteUrl').value = cfg.remoteListUrl || '';
  document.getElementById('guilds').value = (cfg.guildIds || []).join(', ');
  await loadMode();

  const wRoot = document.getElementById('weights');
  wRoot.innerHTML = '';
  for (const key of Object.keys(RDO.DEFAULT_WEIGHTS)) {
    const row = document.createElement('div');
    row.className = 'wrow';
    row.innerHTML = '<label>' + WEIGHT_LABELS[key] + '</label>'
      + '<input type="number" min="0" max="100" data-w="' + key + '" value="'
      + Number((cfg.weights && cfg.weights[key]) != null ? cfg.weights[key] : RDO.DEFAULT_WEIGHTS[key]) + '">';
    wRoot.appendChild(row);
  }

  // Refresco de estado y listas
  refreshListStatus();
  refreshStats();
}

async function persistCfg(patch) {
  const cur = Object.assign({}, DEFAULT_CFG, await Store.getOne(KEYS.CFG, DEFAULT_CFG));
  const next = Object.assign({}, cur, patch);
  next.weights = Object.assign({}, RDO.DEFAULT_WEIGHTS, (cur.weights || {}), (patch.weights || {}));
  await Store.set({ [KEYS.CFG]: next });
  return next;
}

/* v1.2: modo Normal <-> Detective OSINT (clave top-level "extensionMode").
   El cambio se aplica en caliente en todas las pestanas via
   chrome.storage.onChanged; el SW activa/pausa sus alarmas y consultas. */
async function loadMode() {
  const mode = await Store.getOne(RDO.MODE_KEY, RDO.MODE.NORMAL);
  const isOsint = mode === RDO.MODE.OSINT;
  document.getElementById('modeOsint').classList.toggle('active', isOsint);
  document.getElementById('modeNormal').classList.toggle('active', !isOsint);
  document.getElementById('modeHint').textContent = isOsint
    ? 'Detective OSINT: panel completo, grafo de alts, sondeo de presencia cada 1 min y dossiers.'
    : 'Normal: mejoras visuales limpias. El service worker NO consulta alts, Bloxlink ni medallas.';
}

async function setMode(mode) {
  await Store.set({ [RDO.MODE_KEY]: mode === RDO.MODE.OSINT ? RDO.MODE.OSINT : RDO.MODE.NORMAL });
  await loadMode();
}

async function refreshListStatus() {
  try {
    const st = await sendMsg('listsStatus');
    const r = st.remote;
    document.getElementById('listStatus').textContent = r
      ? 'Remota: v' + r.version + ' (' + r.updatedAt + ') · ' + r.flaggedGroups + ' grupos / '
        + r.flaggedOwners + ' owners · Local: ' + st.local.flaggedGroups + 'G/' + st.local.flaggedOwners + 'O'
      : 'Sin lista remota cargada. Local: ' + st.local.flaggedGroups + 'G/' + st.local.flaggedOwners + 'O';
  } catch (e) {
    setOut('listStatus', 'Error: ' + e.message, 'err');
  }
}

async function refreshStats() {
  const g = await Store.getOne(KEYS.ALTGRAPH, { nodes: {}, edges: [] });
  const all = await new Promise(res => chrome.storage.local.get(null, d => res(d || {})));
  const histUsers = Object.keys(all).filter(k => k.startsWith('rdo_hist_')).length;
  const cacheKeys = Object.keys(all).filter(k => k.startsWith('rdo_cache_')).length;
  document.getElementById('stats').textContent =
    'Grafo: ' + Object.keys(g.nodes || {}).length + ' cuentas, ' +
    (g.edges || []).length + ' aristas · Historiales: ' + histUsers +
    ' usuarios · Cache: ' + cacheKeys + ' entradas';
}

/* Wiring */
document.addEventListener('DOMContentLoaded', loadCfg);

document.getElementById('modeNormal').addEventListener('click', () => setMode(RDO.MODE.NORMAL));
document.getElementById('modeOsint').addEventListener('click', () => setMode(RDO.MODE.OSINT));

document.getElementById('copresence').addEventListener('change', async e => {
  await persistCfg({ copresenceEnabled: e.target.checked });
});

/* v1.6: interfaz extendida (modo web) — el panel y el modal reaccionan al
   instante via chrome.storage.onChanged, sin recargar roblox.com */
document.getElementById('webMode').addEventListener('change', async e => {
  await persistCfg({ webMode: e.target.checked });
});

/* v1.12 (edicion testers): modo completo de amigos. El panel de roblox.com
   reacciona al instante via storage.onChanged de ui.js (recarga de datos
   al abrir la pestana Red). */
document.getElementById('fullSocial').addEventListener('change', async e => {
  await persistCfg({ fullSocial: e.target.checked });
});

document.getElementById('resetWeights').addEventListener('click', async () => {
  await persistCfg({ weights: { ...RDO.DEFAULT_WEIGHTS } });
  loadCfg();
});

document.getElementById('weights').addEventListener('change', async e => {
  const key = e.target && e.target.dataset && e.target.dataset.w;
  if (!key) return;
  const cfg = await Store.getOne(KEYS.CFG, DEFAULT_CFG);
  const w = Object.assign({}, RDO.DEFAULT_WEIGHTS, (cfg && cfg.weights) || {});
  w[key] = Math.max(0, Math.min(100, Number(e.target.value) || 0));
  await persistCfg({ weights: w });
});

document.getElementById('saveList').addEventListener('click', async () => {
  const url = document.getElementById('remoteUrl').value.trim();
  await persistCfg({ remoteListUrl: url });
  try {
    const r = await sendMsg('refreshLists');
    setOut('listStatus', r.ok
      ? 'Lista cargada: v' + r.version + ' (' + (r.updatedAt || 'sin fecha') + ')'
      : 'No cargada: ' + r.reason, r.ok ? 'ok' : 'err');
  } catch (e) {
    setOut('listStatus', 'Error: ' + e.message, 'err');
  }
});

document.getElementById('importLocal').addEventListener('click', () => {
  document.getElementById('localFile').click();
});
document.getElementById('localFile').addEventListener('change', async e => {
  const file = e.target.files[0];
  if (!file) return;
  try {
    const json = JSON.parse(await file.text());
    await sendMsg('saveLocalList', { list: json });
    setOut('listStatus', 'Lista local importada.', 'ok');
    refreshListStatus();
  } catch (err) {
    setOut('listStatus', 'Local invalida: ' + err.message, 'err');
  }
  e.target.value = '';
});

document.getElementById('saveGuilds').addEventListener('click', async () => {
  const raw = document.getElementById('guilds').value;
  const guildIds = raw.split(',').map(s => s.trim()).filter(Boolean);
  await persistCfg({ guildIds });
  setOut('pollOut', guildIds.length + ' guild(s) guardados.', 'ok');
});

document.getElementById('pollNow').addEventListener('click', async () => {
  try {
    const n = await sendMsg('pollNow');
    setOut('pollOut', 'Sondeo: ' + n + ' cuenta(s) vigilada(s).', 'ok');
  } catch (e) {
    setOut('pollOut', 'Error: ' + e.message, 'err');
  }
});

/* Snapshots: exportar descarga un .json con todo; importar fusiona */
document.getElementById('exportSnap').addEventListener('click', async () => {
  try {
    const snap = await sendMsg('exportSnapshot');
    const blob = new Blob([JSON.stringify(snap, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const name = 'rdo_snapshot_' + new Date().toISOString().slice(0, 10) + '.json';
    chrome.downloads.download({ url, filename: name, saveAs: true }, () => {
      URL.revokeObjectURL(url);
    });
    setOut('snapOut', 'Snapshot exportado.', 'ok');
  } catch (e) {
    setOut('snapOut', 'Error: ' + e.message, 'err');
  }
});

document.getElementById('importSnapBtn').addEventListener('click', () => {
  document.getElementById('snapFile').click();
});
document.getElementById('snapFile').addEventListener('change', async e => {
  const file = e.target.files[0];
  if (!file) return;
  try {
    const snap = JSON.parse(await file.text());
    const stats = await sendMsg('importSnapshot', { snapshot: snap });
    setOut('snapOut', 'Importado: ' + stats.history + ' historiales, '
      + stats.encounters + ' encuentros, ' + stats.edges + ' aristas en grafo.', 'ok');
    refreshStats();
  } catch (err) {
    setOut('snapOut', 'Import invalido: ' + err.message, 'err');
  }
  e.target.value = '';
});
