/* RBLX Detective OSINT - content/dom.js
   Capa DOM adaptada de nrmu9/ReBTRoblox (src/dom/query.ts + src/dom/watch/):
   Roblox renderiza con React y re-renderiza constantemente, asi que NUNCA
   consultamos el DOM una sola vez: usamos helpers con fallback y un motor
   de observacion (MutationObserver + AbortSignal) que sobrevive a los
   re-render. Todos los selectores llevan prefijo/fallback pensados para la
   web actual de Roblox. */

window.RDODom = (function () {
  /* Un ">" inicial significa "hijo directo de este elemento" (igual que
     scopeSelector en ReBTRoblox): querySelector no soporta > al inicio. */
  const LEADING_CHILD = /(^|,)\s*(?=>)/g;
  const scopeSelector = sel => sel.replace(LEADING_CHILD, m => m + ':scope');

  function find(root, sel) {
    try { return root.querySelector(scopeSelector(sel)); } catch (e) { return null; }
  }

  function req(root, sel) {
    const found = find(root, sel);
    if (!found) throw new Error('No element matches "' + sel + '"');
    return found;
  }

  /* Array (no NodeList): mas estable entre contextos de content script. */
  function findAll(root, sel) {
    try {
      return Array.from(root.querySelectorAll(scopeSelector(sel)));
    } catch (e) { return []; }
  }

  function closestTo(target, sel) {
    return target instanceof Element ? target.closest(sel) : null;
  }

  const noop = () => {};

  /* watch(sel, fn, {signal, once}): llama a fn por cada elemento que
     coincida, ahora y cuando aparezca (MutationObserver). Devuelve Stop().
     ReBTRoblox lo llama "watch": es la pieza que evita selectores rotos. */
  function watch(sel, fn, options = {}) {
    const { signal, once = false, root = document } = options;
    if (signal && signal.aborted) return noop;

    const seen = new WeakSet();

    const scan = () => {
      let nodes = [];
      try { nodes = findAll(root, sel); } catch (e) { return; }
      for (const el of nodes) {
        if (seen.has(el)) continue;
        seen.add(el);
        try { fn(el); } catch (e) { /* un fallo no mata al watcher */ }
        if (once) { stop(); return; }
      }
    };

    let observer = null;
    try {
      observer = new MutationObserver(() => scan());
      observer.observe(root.documentElement || root, { childList: true, subtree: true });
    } catch (e) { observer = null; }
    scan();

    function stop() {
      if (observer) { observer.disconnect(); observer = null; }
      if (signal) signal.removeEventListener('abort', stop);
    }
    if (signal) signal.addEventListener('abort', stop, { once: true });
    return stop;
  }

  /* waitFor(sel, {timeout, signal}): Promise<Element|null> */
  function waitFor(sel, options = {}) {
    const { timeout = 10000, signal } = options;
    return new Promise(resolve => {
      const present = document.querySelector(scopeSelector(sel));
      if (present) return resolve(present);
      if (signal && signal.aborted) return resolve(null);

      let done = false;
      const timer = timeout > 0
        ? setTimeout(() => { if (!done) { done = true; stop(); resolve(null); } }, timeout)
        : null;
      const stopWatch = watch(sel, el => {
        done = true;
        if (timer) clearTimeout(timer);
        stop();
        resolve(el);
      }, { signal });

      function stop() { if (stopWatch) stopWatch(); }
    });
  }

  /* observe(target, init, fn, {signal}): MutationObserver con Stop() */
  function observe(target, init, fn, options = {}) {
    const { signal } = options;
    if (signal && signal.aborted) return noop;
    let observer = null;
    try {
      observer = new MutationObserver(fn);
      observer.observe(target, init);
    } catch (e) { return noop; }
    const stop = () => {
      if (observer) { observer.disconnect(); observer = null; }
      if (signal) signal.removeEventListener('abort', stop);
    };
    if (signal) signal.addEventListener('abort', stop, { once: true });
    return stop;
  }

  return { scopeSelector, find, req, findAll, closestTo, watch, waitFor, observe };
})();
