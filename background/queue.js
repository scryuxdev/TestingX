/* RBLX Detective OSINT - background/queue.js
   Cola con limite de peticiones por host (capa "API Rate Limit Queue" de la arquitectura).
   Serializa peticiones por dominio con separacion minima y reintenta con backoff
   exponencial ante 429/503 respetando Retry-After. */

class RateQueue {
  constructor(minGapMs = 350) {
    this.gap = minGapMs;
    this.last = {};
    this.chains = {};
  }

  /* enqueue(host, task): task es una funcion que devuelve una Promise<Response>.
     Devuelve la Response final (aunque se agoten los reintentos, el llamador decide). */
  enqueue(host, task) {
    const prev = this.chains[host] || Promise.resolve();
    const run = prev.then(async () => {
      const wait = Math.max(0, (this.last[host] || 0) + this.gap - Date.now());
      if (wait > 0) await new Promise(r => setTimeout(r, wait));
      this.last[host] = Date.now();

      let attempt = 0;
      while (true) {
        const res = await task();
        if (res.status === 429 || res.status === 503) {
          attempt++;
          if (attempt > 4) return res; // degradar: el llamador decide que hacer
          const ra = Number(res.headers.get('retry-after')) * 1000;
          const back = Number.isFinite(ra) && ra > 0 ? ra : Math.min(60000, 800 * Math.pow(2, attempt));
          await new Promise(r => setTimeout(r, back));
          this.last[host] = Date.now();
          continue;
        }
        return res;
      }
    });
    // La cadena sigue viva aunque una tarea falle
    this.chains[host] = run.then(() => undefined, () => undefined);
    return run;
  }
}

const Queue = new RateQueue(350);
