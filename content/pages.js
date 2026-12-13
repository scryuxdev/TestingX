/* RBLX Detective OSINT - content/pages.js
   Enrutado de paginas adaptado de nrmu9/ReBTRoblox (src/runtime/pages.json +
   runtime/page): la web actual de Roblox es una SPA, asi que la ruta se
   resuelve por expresiones regulares sobre location.pathname y se re-resuelve
   en cada navegacion sin recargar.

   Tabla basada en las rutas REALES vigentes del revival (verificadas en su
   repositorio): profile, bannedprofile (perfiles de cuentas baneadas),
   friends, inventory, home y la variante legada /users/profile?username=.

   IMPORTANTE: Roblox antepone el idioma a la ruta segun la region/cuenta
   (https://www.roblox.com/es/users/123/profile, /pt-br/, /fr/, ...).
   resolve() prueba primero el pathname tal cual y, si no hay match, lo
   reintenta sin el segmento de idioma inicial (es, es-419, pt-br, zh-cn...).
   Asi nunca se confunde un segmento real del sitio con un idioma. */

window.RDOPages = (function () {
  /* matches = regex sobre pathname; userId = grupo de captura opcional */
  const TABLE = {
    profile: {
      matches: /^\/users\/(\d+)\/profile/,
      userId: 1
    },
    /* Pagina real de Roblox para cuentas baneadas: clave para OSINT */
    bannedprofile: {
      matches: /^\/banned-users\/(\d+)\/profile/,
      userId: 1
    },
    friends: {
      matches: /^\/users\/(\d+)\/friends/,
      userId: 1
    },
    /* /users/friends sin id = tu propia lista */
    friendsOwn: {
      matches: /^\/users\/friends/,
      userId: null
    },
    inventory: {
      matches: /^\/users\/(\d+)\/inventory/,
      userId: 1
    },
    inventoryOwn: {
      matches: /^\/users\/inventory/,
      userId: null
    },
    home: {
      matches: /^\/home/,
      userId: null
    },
    /* Variante legada que redirige con ?username=NOMBRE */
    legacyProfile: {
      matches: /^\/users\/profile/,
      userId: null,
      legacyUsername: true
    }
  };

  /* Segmento de idioma: 2 letras o 2-3 letras + subtag (es, es-419,
     pt-br, zh-cn, zh-tw). Nunca colisiona con /users, /games, /home... */
  const LOCALE_SEG = /^[a-z]{2}(?:-[a-z0-9]{2,4})?$/i;

  let listeners = [];
  let lastUrl = location.href;
  let timer = null;

  function matchPath(path) {
    for (const [id, page] of Object.entries(TABLE)) {
      const m = path.match(page.matches);
      if (m) {
        return {
          id,
          path,
          userId: page.userId && m[page.userId] ? Number(m[page.userId]) : null,
          legacyUsername: !!page.legacyUsername,
          username: page.legacyUsername
            ? (new URLSearchParams(location.search).get('username') || null)
            : null,
          locale: null
        };
      }
    }
    return null;
  }

  function resolve() {
    const raw = location.pathname;
    const hit = matchPath(raw);
    if (hit) return hit;

    /* Ruta con prefijo de idioma: /es/users/123/profile -> /users/123/profile */
    const seg = raw.split('/').filter(Boolean);
    if (seg.length > 1 && LOCALE_SEG.test(seg[0])) {
      const rest = '/' + seg.slice(1).join('/');
      const hitLoc = matchPath(rest);
      if (hitLoc) {
        hitLoc.locale = seg[0];
        return hitLoc;
      }
    }
    return { id: null, path: raw, userId: null, legacyUsername: false, username: null, locale: null };
  }

  /* Navegacion SPA: re-resuelve la ruta y avisa sin recargar (pattern de
     runtime/page: page.onNavigate) */
  function watch(cb) {
    if (typeof cb === 'function') listeners.push(cb);
    if (timer) return;
    timer = setInterval(() => {
      if (location.href === lastUrl) return;
      lastUrl = location.href;
      const page = resolve();
      for (const fn of listeners) {
        try { fn(page); } catch (e) { /* un listener roto no frena el resto */ }
      }
    }, 1000);
  }

  return { current: resolve, watch, TABLE };
})();
