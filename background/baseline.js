/* RBLX Detective OSINT - background/baseline.js (v1.1)
   Linea base por objetivo (capa azul: "baseline target pinning & diff alerts").
   Fija un snapshot compacto de metricas del objetivo y genera alertas de
   diferencia cuando el panel detecta cambios: riesgo, alts nuevos, flags,
   historial 45d, amigos y medallas. */

const Baseline = {
  KEY: id => 'rdo_baseline_' + id,

  async load(userId) {
    return await Store.getOne(this.KEY(userId), null);
  },

  async pin(userId, metrics) {
    const rec = Object.assign({ ts: Date.now() }, metrics);
    await Store.set({ [this.KEY(userId)]: rec });
    return rec;
  },

  async unpin(userId) {
    await Store.remove([this.KEY(userId)]);
    return true;
  },

  /* base = snapshot guardado; cur = metricas actuales. Devuelve alerts[]. */
  diff(base, cur) {
    const alerts = [];
    const push = (type, msg) => alerts.push({ type, msg });

    if (base.riskScore != null && cur.riskScore != null && cur.riskScore > base.riskScore) {
      push('risk_up', 'Riesgo subio: ' + base.riskScore + ' -> ' + cur.riskScore);
    }
    if (base.riskLevel && cur.riskLevel && base.riskLevel !== cur.riskLevel) {
      push('level', 'Nivel de riesgo: ' + base.riskLevel + ' -> ' + cur.riskLevel);
    }
    if (base.flaggedCount != null && cur.flaggedCount != null && cur.flaggedCount > base.flaggedCount) {
      push('new_flag', 'Nuevos grupos/owners marcados (' + base.flaggedCount + ' -> ' + cur.flaggedCount + ')');
    }
    if (base.altCount != null && cur.altCount != null && cur.altCount > base.altCount) {
      push('new_alt', 'Red de alts crecio: ' + base.altCount + ' -> ' + cur.altCount + ' cuentas');
    }
    if (base.historyCount != null && cur.historyCount != null && cur.historyCount > base.historyCount) {
      push('history', 'Nuevo juego en historial 45d (' + base.historyCount + ' -> ' + cur.historyCount + ')');
    }
    if (base.friendsCount != null && cur.friendsCount != null && cur.friendsCount !== base.friendsCount) {
      push('friends', 'Amigos: ' + base.friendsCount + ' -> ' + cur.friendsCount);
    }
    if (base.badgeCount != null && cur.badgeCount != null && cur.badgeCount > base.badgeCount) {
      push('badges', 'Medallas nuevas (' + base.badgeCount + ' -> ' + cur.badgeCount + ')');
    }
    return alerts;
  }
};
