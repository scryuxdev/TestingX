/* RBLX Detective OSINT - background/dossier.js (v1.1)
   Exportacion multi-formato del dossier (capa morada):
   - .md   : Discord Markdown (encabezados, negritas, subtexto -#)
   - .txt  : texto plano para pegar en cualquier lado
   - .json : datos crudos con schema para auditoria
   La descarga usa chrome.downloads con data URL (el service worker MV3
   no dispone de URL.createObjectURL). */

const Dossier = {
  async build(userId) {
    // Reutiliza la agregacion completa del panel (una sola fuente de verdad)
    const d = await Engine.getPanelData(Number(userId));
    const u = d.user || { name: String(userId), displayName: String(userId) };
    const iso = new Date().toISOString();

    const altsTxt = d.chain.edges.map(e => {
      const other = Number(e.a) === Number(userId) ? e.b : e.a;
      const ev = (e.evidence && e.evidence[0]) || {};
      let detalle = '';
      if (ev.gapSeg != null) detalle = ev.gapSeg + 's' + (ev.mismoJuego ? ' mismo juego' : '');
      else if (ev.guilds) detalle = 'guild ' + ev.guilds[0].id + ' (' + ev.guilds[0].miembros + ')';
      else if (ev.compartidas != null) detalle = 'medallas ' + ev.compartidas + ' (' + ev.ratio + ')';
      else if (ev.ownerId != null) detalle = 'owner ' + ev.ownerId;
      else if (ev.note) detalle = ev.note;
      return other + ' [' + e.type + (detalle ? ': ' + detalle : '') + ']';
    }).join(', ') || 'sin vinculos';

    const histTxt = d.history.entries.slice(0, 8).map(e =>
      (e.name || 'Oculto') + ' — ' + e.count + ' vistas, ultimo ' + relTime(e.last) +
      ' (' + e.sources.join('/') + ')'
    ).join(' | ') || 'sin historial';

    const encTxt = d.encounters.slice(0, 5).map(x =>
      x.name + ' en ' + x.placeId + ' (' + relTime(x.ts) + ')'
    ).join(', ') || 'sin encuentros';

    const blxTxt = d.bloxlink.length
      ? d.bloxlink.map(b => {
          const users = (b.discordUsers || []).map(x => x.id).join('/');
          return 'guild ' + b.guildId + ' -> ' +
            (b.ok ? (b.linked ? ('vinculado ' + users) : 'sin registro') : ('error ' + b.status));
        }).join(', ')
      : 'sin guilds configurados';

    const grpTxt = d.groups.all.filter(g => g.flagged).map(g => g.name + ' #' + g.id).join(', ') || 'ninguno';

    /* v1.13: rangos altos (>= 200, 255 = owner): afiliacion real de
       administracion/propiedad; y huella de avatar (cuenta sin
       personalizar = alt probable). Ambos son senales de la propia
       cuenta: no exponen a terceros. */
    const highRoles = (d.groups.highRoles || []);
    const highTxt = highRoles.length
      ? 'Alto rango (>= ' + RDO.HIGH_RANK_MIN + '): ' + highRoles.map(g =>
          g.name + ' (rango ' + g.rank + (g.role ? ', ' + g.role : '') + ')').join('; ')
      : 'Alto rango: ninguno';
    const am = d.avatarMeta || null;
    const avatarTxt = !am
      ? 'Huella de avatar: sin dato publico'
      : 'Huella de avatar: ' + (am.fresh
          ? 'SIN personalizar (camiseta+pantalon por defecto, 0 items) = alt/cuenta reciente probable'
          : 'decorado (' + am.equipped + ' items equipados' + (am.emotes ? ', ' + am.emotes + ' emotes' : '') + ')')
        + (am.sample && am.sample.length
          ? ' · equipa: ' + am.sample.map(a => a.name || ('tipo ' + a.type)).filter(Boolean).join(', ')
          : '');

    /* v1.14: grupo principal (afiliacion identitaria), grupos bloqueados
       (membresias que se ocultan), gamepasses visibles (huella de
       inversion) y coleccionables/limitados con serial (huella economica). */
    const prim = d.groups.primary;
    const primaryTxt = prim
      ? 'Grupo principal: ' + (prim.name || ('#' + prim.groupId))
        + (prim.rank != null ? ' (rango ' + prim.rank + (prim.role ? ', ' + prim.role : '') + ')' : '')
      : 'Grupo principal: ninguno marcado';
    const lockedN = (d.groups.lockedCount || 0);
    const lockedTxt = lockedN ? 'Grupos bloqueados/cerrados: ' + lockedN
      + ((d.groups.all.filter(g => g.locked) || []).slice(0, 5).map(g => g.name || ('#' + g.id)).join(', ')
        ? ' [' + d.groups.all.filter(g => g.locked).slice(0, 5).map(g => g.name || ('#' + g.id)).join(', ') + ']'
        : '')
      : 'Grupos bloqueados/cerrados: ninguno detectado';
    const gp = d.gamePasses || { count: null, private: null, sample: [] };
    const gpTxt = gp.private === true
      ? 'Gamepasses: PRIVADOS (401/403)'
      : 'Gamepasses visibles: ' + (gp.count || 0)
        + ((gp.sample || []).length
          ? ' [' + gp.sample.map(p => (p.name || ('#' + p.id)) + (p.price != null ? ' ' + p.price + 'R$' : '')).join(', ') + ']'
          : '');
    const col = d.collectibles || { count: null, private: null, sample: [] };
    const colTxt = col.private === true
      ? 'Coleccionables: PRIVADOS (403)'
      : 'Coleccionables visibles: ' + (col.count || 0)
        + ((col.sample || []).length
          ? ' [' + col.sample.map(c => (c.name || ('asset ' + c.assetId))
            + (c.serialNumber != null ? ' serial ' + c.serialNumber : '')).join(', ') + ']'
          : '');

    /* v1.10: counts sociales publicos (friends/followers/followings count;
     salen aunque la lista de amigos sea privada) y juegos creados
     (games/v2 publico: huella de desarrollador con visitas).
     v1.11: el dossier YA NO incluye la lista de amigos: solo el CRUCE con
     el expediente (personas ya conocidas del caso). Ningun extrano sale
     en un archivo exportado. */
    const soc = d.social || {};
    const socParts = [
      'amigos ' + (soc.friends != null ? soc.friends : (d.friends && d.friends.count != null ? d.friends.count : '?')),
      'seguidores ' + (soc.followers != null ? soc.followers : '?'),
      'seguidos ' + (soc.followings != null ? soc.followings : '?')
    ];
    const cross = (d.friends && d.friends.crossed) || [];
    const crossTxt = cross.length
      ? 'Cruce con expediente: ' + cross.map(f =>
          f.name + ' #' + f.id + ' [' + (f.roles || []).join('/') + ']').join(', ')
      : 'Cruce con expediente: ningun amigo conocido';
    /* v1.12 edicion testers: con modo completo el dossier anuncia (y lleva
       en el JSON) la lista publica completa; en modo estricto no sale. */
    const fullTxt = (d.friends && d.friends.fullMode && d.friends.full)
      ? ' · Lista completa (MODO COMPLETO): ' + d.friends.full.total + ' amigos publicos'
      : '';
    const socialTxt = 'Social (publico): ' + socParts.join(' · ') + fullTxt + ' · ' + crossTxt;
    const gamesTxt = (d.createdGames || []).length
      ? 'Juegos creados: ' + d.createdGames.slice(0, 6).map(g =>
          (g.name || 'universe ' + (g.id != null ? g.id : '?')) + ' (' + (g.placeVisits || 0) + ' visitas'
          + (g.rootPlaceId ? ', place ' + g.rootPlaceId : '') + ')').join('; ')
      : 'Juegos creados: ninguno publico';

    /* v1.5: vinculo Discord de la pestaña Discord (persistente en storage).
       La fecha de creacion se recalcula del snowflake (siempre disponible). */
    const disc = d.discord || { link: null, reverse: [] };
    const discTxt = disc.link
      ? 'ID ' + disc.link.discordId
        + (snowflakeDate(disc.link.discordId) ? ' (creado ' + snowflakeDate(disc.link.discordId) + ')' : '')
        + (disc.link.note ? ' · nota: ' + disc.link.note : '')
        + ((disc.reverse && disc.reverse.length)
            ? ' · COMPARTIDO con: ' + disc.reverse.join('/')
            : '')
      : 'sin vinculo registrado';

    /* v1.4: identidad completa del Grid 4x4 en el dossier */
    const acc = d.account || {};
    const idLine = 'UserID: ' + userId +
      (acc.created || acc.joined ? ' · Cuenta creada: ' + (acc.created || acc.joined) +
        (acc.ageDays != null ? ' (' + acc.ageDays + ' dias)' : '') : '');
    const prevNames = (acc.profileNames && acc.profileNames.length)
      ? acc.profileNames.slice(0, 6).join(', ')
      : null;
    const namesLine = prevNames
      ? 'Nombres previos (perfil): ' + prevNames
      : null;
    /* Motor nativo usado en esta agregacion (rust + cpp) */
    const wasm = d.wasm || { status: { rust: 'js', cpp: 'js' } };
    const engineLine = 'Motor: rust-core ' + (wasm.status.rust === 'wasm' ? 'WASM' : 'JS-fallback') +
      ' · cpp-math ' + (wasm.status.cpp === 'wasm' ? 'WASM' : 'JS-fallback');

    const riskLine = 'Riesgo: ' + d.risk.level + ' (' + d.risk.score + '/100)';
    const senales = d.risk.reasons.length
      ? 'Senales: ' + d.risk.reasons.map(r => r.code + '+' + r.points).join(', ')
      : 'Senales: -';

    /* v1.7/1.8: estado de presencia con privacidad en el dossier. Se indica
       SIEMPRE la fuente del dato (presencia confirmada / inferida por
       badges / oculto probable) para que el reporte no confunda un
       "Offline por privacidad" con un "Offline real".
       v1.8: la rama de privacidad va ANTES que "en juego sin confirmacion"
       (mismo orden que el panel): un sondeo viejo que decia EN JUEGO con
       evidencia de actividad reciente se reporta como estado OCULTO. */
    const pr = d.presence || null;
    let estadoTxt = 'sin sondeo de presencia';
    if (pr) {
      if (pr.state === 'game' && pr.confirmed) {
        estadoTxt = 'EN JUEGO (confirmado por presencia ' + relTime(pr.asOf) + ')' +
          (pr.lastLocation ? ' · ' + pr.lastLocation : '');
      } else if (pr.privacySuspected) {
        estadoTxt = 'estado OCULTO (privacidad probable: '
          + (pr.privacyReasons || []).join('; ')
          + (pr.inferred && pr.inferred.length
              ? ' · actividad inferida: ' + pr.inferred.slice(0, 3)
                  .map(i => i.badge + ' (' + relTime(i.at) + ')').join(', ')
              : '') + ')';
      } else if (pr.state === 'game') {
        estadoTxt = 'en juego ' + relTime(pr.asOf) + ' (SIN confirmacion en vivo)';
      } else if (pr.state === 'web') {
        estadoTxt = 'en la web de Roblox' + (pr.confirmed ? '' : ' (sin confirmacion en vivo)');
      } else if (pr.state === 'studio') {
        estadoTxt = 'en Roblox Studio' + (pr.confirmed ? '' : ' (sin confirmacion en vivo)');
      } else if (pr.state === 'offline') {
        estadoTxt = 'offline (confirmado por presencia ' + relTime(pr.asOf) + ')';
      } else if (pr.inferred && pr.inferred.length) {
        estadoTxt = 'sin sondeo · actividad inferida por badges: ' +
          pr.inferred.slice(0, 3).map(i => i.badge + ' (' + relTime(i.at) + ')').join(', ');
      }
    }

    const text = [
      'DOSSIER — ' + (u.displayName || u.name) + ' (@' + u.name + ') [id:' + userId + ']',
      idLine,
      namesLine,
      riskLine,
      senales,
      'Estado: ' + estadoTxt,
      'Alts: ' + altsTxt,
      avatarTxt,
      primaryTxt,
      lockedTxt,
      socialTxt,
      gamesTxt,
      gpTxt,
      colTxt,
      'Grupos marcados: ' + grpTxt,
      highTxt,
      'Historial 45d: ' + histTxt,
      'Encuentros: ' + encTxt,
      'Bloxlink: ' + blxTxt,
      'Discord: ' + discTxt,
      d.notes ? 'Nota: ' + d.notes : null,
      'Listas: ' + (d.lists.remote ? ('remota v' + d.lists.remote.version) : 'sin remota') +
        ' + local (' + d.lists.local.flaggedGroups + 'G/' + d.lists.local.flaggedOwners + 'O)',
      engineLine,
      'Generado: ' + iso + ' | RBLX Detective OSINT v' + RDO.VERSION
    ].filter(Boolean).join('\n');

    const markdown = [
      '## DOSSIER — ' + (u.displayName || u.name) + ' (@' + u.name + ')',
      '**UserID:** ' + userId + ' · **Riesgo:** ' + d.risk.level + ' (' + d.risk.score + '/100)' +
        (acc.created || acc.joined ? ' · **Cuenta:** ' + (acc.created || acc.joined) : ''),
      senales,
      '**Estado:** ' + estadoTxt,
      prevNames ? '**Nombres previos (perfil):** ' + prevNames : null,
      '**Alts:** ' + altsTxt,
      '**' + avatarTxt.replace(': ', ':** '),
      '**' + primaryTxt.replace(': ', ':** '),
      '**Social (publico):** ' + socParts.join(' · '),
      '**' + gamesTxt.replace(': ', ':** '),
      '**' + gpTxt.replace(': ', ':** '),
      '**' + colTxt.replace(': ', ':** '),
      '**Grupos marcados:** ' + grpTxt,
      '**' + highTxt.replace(': ', ':** '),
      '**Historial 45d:** ' + histTxt,
      '**Encuentros:** ' + encTxt,
      '**Bloxlink:** ' + blxTxt,
      '**Discord:** ' + discTxt,
      d.notes ? '**Nota:** ' + d.notes : null,
      '-# Motor: rust-core ' + (wasm.status.rust === 'wasm' ? 'WASM' : 'JS') +
        ' · cpp-math ' + (wasm.status.cpp === 'wasm' ? 'WASM' : 'JS') +
        ' · Generado ' + iso + ' · RBLX Detective OSINT v' + RDO.VERSION
    ].filter(Boolean).join('\n');

    const json = {
      schema: RDO.SNAPSHOT_SCHEMA + '.dossier',
      generatedAt: iso,
      ext: RDO.VERSION,
      user: u,
      account: acc,
      risk: d.risk,
      presence: pr,
      engine: wasm,
      alts: { members: d.chain.members, edges: d.chain.edges },
      groups: d.groups.all,
      /* v1.13: huella de avatar y rangos altos en el JSON de auditoria */
      avatarMeta: am,
      highRoles,
      /* v1.14: grupo principal, grupos bloqueados, gamepasses y
         coleccionables visibles (todo dato PUBLICO del objetivo) */
      primaryGroup: prim,
      lockedGroupsCount: lockedN,
      gamePasses: d.gamePasses || null,
      collectibles: d.collectibles || null,
      social: {
        counts: d.social || null,
        /* v1.11 cruce; v1.12: con modo completo TAMBIEN la lista publica
           completa (fullSocialMode marca el modo en el archivo). */
        friendsCrossed: (d.friends && d.friends.crossed) || [],
        friendsCrossedCount: d.friends ? d.friends.knownCount : 0,
        fullSocialMode: !!(d.friends && d.friends.fullMode),
        friendsFull: (d.friends && d.friends.full && d.friends.full.export) || null,
        ethicsNote: (d.friends && d.friends.fullMode)
          ? 'MODO COMPLETO: incluye la lista publica de amigos. Usar solo para investigacion.'
          : 'Modo estricto: lista completa de amigos no incluida (minimizacion de terceros).'
      },
      createdGames: d.createdGames || [],
      /* v1.13: estado de medallas (private/slow) para auditoria */
      badges: d.badges || null,
      history45: d.history.entries,
      encounters: d.encounters,
      bloxlink: d.bloxlink,
      discord: {
        link: disc.link,
        sharedWith: disc.reverse || [],
        createdAt: disc.link ? snowflakeDate(disc.link.discordId) : null
      },
      note: d.notes,
      lists: d.lists
    };
    return { text, markdown, json };
  },

  async download(filename, content) {
    const b64 = btoa(unescape(encodeURIComponent(content)));
    const url = 'data:text/plain;charset=utf-8;base64,' + b64;
    return new Promise(resolve =>
      chrome.downloads.download({ url, filename, saveAs: true }, id => resolve(id))
    );
  }
};
