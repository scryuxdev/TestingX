/* RBLX Detective OSINT - background/risk.js
   Motor de riesgo con pesos configurables (direccion 3 del proyecto).
   Cada senal suma puntos segun el peso elegido por el investigador en el popup;
   el objetivo es poder bajar falsos positivos ajustando pesos, no tocar codigo.

   v1.4: el calculo EN LOTE (suma ponderada + contribucion por senal + corte
   a 100) lo hace cpp_math.wasm via Bridge.riskBatch. Si el modulo nativo no
   esta compilado o falla, Bridge ejecuta la MISMA matematica en JavaScript,
   asi el puntaje no cambia segun el motor. */

/* Orden fijo de las senales: posiciones de weights[] y hits[] en el lote. */
const RISK_SIGNALS = [
  'flaggedGroup',
  'flaggedOwner',
  'sessionSwitch',
  'copresence',
  'bloxlink',
  'manualNote',
  'smallGuild',
  'badgeOverlap',
  'nameChurn',
  'accountAge',
  'anomaly'
];

const Risk = {
  async weights() {
    const cfg = await Lists.cfg();
    return Object.assign({}, RDO.DEFAULT_WEIGHTS, (cfg && cfg.weights) || {});
  },

  /* Traduce el input del panel a la intensidad [0..1+] de cada senal:
     es el "hit" que cpp-math multiplica por su peso. */
  hitsOf(input) {
    const nameChanges = Number(input.nameChanges90d) || 0;
    const age = input.accountAgeDays;

    /* v1.4: heuristica de anomalia (posible cuenta comprometida/PGed):
       gaps entre cambios de nombre analizados con z-score EN LOTE en
       cpp-math (Bridge.anomalyZ). Un pico fuera de la serie = cambio
       brusco. Sin serie suficiente, la senal vale 0. */
    let anomalyHit = 0;
    let anomalyDetail = null;
    if (Array.isArray(input.nameChangeGaps) && input.nameChangeGaps.length >= 3) {
      const a = Bridge.anomalyZ(input.nameChangeGaps, input.nameChangeGaps.length);
      if (a.max >= RDO.ANOMALY_Z_THRESHOLD) {
        anomalyHit = 1;
        anomalyDetail = 'pico anomalo en rotacion de nombres (z=' +
          a.max.toFixed(1) + ')';
      }
    }

    /* Serie de apoyo: cuenta recien creada tambien alimenta la anomalia
       (re-registro clasico), con la mitad del impacto. */
    const youngAccount = age != null && age < RDO.SMALL_ACCOUNT_DAYS;

    return {
      hits: {
        flaggedGroup: Math.min(Math.max(0, Number(input.flaggedGroups) || 0), 2),
        flaggedOwner: (Number(input.flaggedOwners) || 0) > 0 ? 1 : 0,
        sessionSwitch: (Number(input.sessionSwitchEdges) || 0) > 0 ? 1 : 0,
        copresence: (Number(input.copresenceEdges) || 0) > 0 ? 1 : 0,
        bloxlink: (Number(input.bloxlinkHits) || 0) > 0 ? 1 : 0,
        manualNote: (Number(input.manualEdges) || 0) > 0 ? 1 : 0,
        smallGuild: (Number(input.smallGuildHits) || 0) > 0 ? 1 : 0,
        badgeOverlap: (Number(input.badgeOverlapHits) || 0) > 0 ? 1 : 0,
        nameChurn: nameChanges >= 3 ? 1 : 0,
        accountAge: (age != null && age < RDO.SMALL_ACCOUNT_DAYS)
          ? (age < 30 ? 1 : 0.5)
          : 0,
        anomaly: anomalyHit + (youngAccount && anomalyHit ? 0.5 : 0)
      },
      anomalyDetail
    };
  },

  /* input: {
       flaggedGroups, flaggedOwners, sessionSwitchEdges, copresenceEdges,
       bloxlinkHits, manualEdges, smallGuildHits, badgeOverlapHits,
       nameChanges90d, nameChangeGaps: [dias], accountAgeDays, flaggedDetail: [string]
     } */
  async evaluate(input) {
    const w = await this.weights();
    const { hits, anomalyDetail } = this.hitsOf(input);

    /* Lote de cpp-math: parts[i] = w[i]*hits[i]; total = min(100, suma). */
    const weightVec = RISK_SIGNALS.map(code => Number(w[code]) || 0);
    const hitVec = RISK_SIGNALS.map(code => Number(hits[code]) || 0);
    const batch = Bridge.riskBatch(weightVec, hitVec, 100);

    /* Detalles legibles por senal (solo las activas, como antes). */
    const DETAILS = {
      flaggedGroup: () => (input.flaggedDetail && input.flaggedDetail.join(' · ')) || 'grupos marcados',
      flaggedOwner: () => 'creador/owner marcado (' + input.flaggedOwners + ')',
      sessionSwitch: () => 'cambios de sesion correlacionados (' + input.sessionSwitchEdges + ')',
      copresence: () => 'co-presencia con cuentas observadas (' + input.copresenceEdges + ')',
      bloxlink: () => 'vinculo Bloxlink activo (' + input.bloxlinkHits + ' guild)',
      manualNote: () => 'vinculos/notas manuales (' + input.manualEdges + ')',
      smallGuild: () => 'guild comun pequena con cuentas vinculadas (' + input.smallGuildHits + ')',
      badgeOverlap: () => 'solapamiento de medallas (' + input.badgeOverlapHits + ')',
      nameChurn: () => (Number(input.nameChanges90d) || 0) + ' cambios de usuario en 90 dias',
      accountAge: () => 'cuenta de ' + input.accountAgeDays + ' dias de edad',
      anomaly: () => anomalyDetail || 'patron anomalo detectado (z-score)'
    };

    const reasons = [];
    RISK_SIGNALS.forEach((code, i) => {
      const points = Math.round(batch.parts[i] * 100) / 100;
      if (points > 0 && hitVec[i] > 0) {
        reasons.push({ code, points, detail: DETAILS[code]() });
      }
    });

    const score = Math.min(100, Math.max(0, Math.round(batch.total)));
    let level = RDO.RISK_LEVELS[RDO.RISK_LEVELS.length - 1][1];
    for (const [min, name] of RDO.RISK_LEVELS) {
      if (score >= min) { level = name; break; }
    }
    return { score, level, reasons, engine: Bridge.lastUsed().cpp };
  }
};
