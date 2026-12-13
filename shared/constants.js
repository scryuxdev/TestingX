/* RBLX Detective OSINT - shared/constants.js
   Constantes compartidas entre el service worker, los content scripts y el popup.
   Debe cargarse SIEMPRE primero en los tres contextos. */

const RDO = {
  MSG_NS: 'RDO_MSG',
  VERSION: '1.16.0',
  SNAPSHOT_SCHEMA: 'rdo.snapshot/v1',

  /* v1.4: modulo nativo WASM (rust-core + cpp-math) con puente
     shared/bridge.js y fallback automatico a JavaScript.
     Las senales de riesgo usan puntajes EN LOTE de cpp-math; el cruce
     masivo de groupId/ownerId, el BFS del grafo de alts y la agregacion
     del historial 45d corren en rust-core cuando el .wasm esta cargado. */
  WASM_ABI: 1,
  ANOMALY_Z_THRESHOLD: 3.0,

  /* v1.2: selector de modo en tiempo real.
     La clave EXACTA en chrome.storage.local es "extensionMode" y sus valores
     validos son "normal" | "osint". En Modo Normal el service worker NO
     ejecuta consultas OSINT (presencia, alts, Bloxlink, medallas, scans). */
  MODE_KEY: 'extensionMode',
  MODE: { NORMAL: 'normal', OSINT: 'osint' },

  // Correlacion por cambio de sesion (~60 s). Si A sale de un juego y B entra
  // dentro de esta ventana, se registra evidencia de cambio de sesion.
  SESSION_SWITCH_WINDOW_MS: 60 * 1000,

  // Dos cuentas vistas en el mismo servidor dentro de la misma ventana
  COPRESENCE_WINDOW_MS: 5 * 60 * 1000,

  // Historial de juegos conservado (45 dias)
  HISTORY_TTL_MS: 45 * 24 * 60 * 60 * 1000,

  /* v1.5: endpoint PUBLICO de invitaciones de Discord (sin autenticacion,
     documentado en Discord Developer Docs "Get Invite"). Devuelve nombre,
     descripcion y conteos aproximados SOLO si la guild los expone.
     Se usa con credentials:'omit': nunca se envian cookies ni tokens. */
  DISCORD_INVITES_API: 'https://discord.com/api/v10/invites/{code}?with_counts=true&with_expiration=true',

  /* v1.16: fuente PUBLICA de perfil de Discord opcional (opt-in del
     moderador en la config del conector). Mismo contrato que cualquier
     conector: URL con {id}, credentials:'omit', cache y rate limit.
     Desactivada por defecto: sin consentimiento no se consulta un
     tercero, aunque el endpoint sea publico. */
  DISCORD_PUBLIC_PROFILE_API: 'https://japi.rest/discord/v1/user/{id}',

  // Detector de alts competitivos (v1.1): guild comun pequena (<50k)
  SMALL_GUILD_THRESHOLD: 50000,
  BADGE_OVERLAP_MIN_RATIO: 0.5,
  BADGE_OVERLAP_MIN_COUNT: 10,

  // v1.3: cuenta recien creada (<90 dias) como senal de alt/re-registro
  SMALL_ACCOUNT_DAYS: 90,

  // Discord Snowflake epoch (2015-01-01T00:00:00Z)
  DISCORD_EPOCH: 1420070400000,

  PRESENCE_POLL_MINUTES: 1,
  LISTS_REFRESH_MINUTES: 360,
  PRUNE_ALARM_MINUTES: 720,

  /* ===== v1.7: presencia con privacidad (evita el falso "esta jugando") =====
     La API de presencia de Roblox devuelve Offline (tipo 0) cuando el usuario
     OCULTA su estado en privacidad, aunque este jugando. Reglas:
     - Un snapshot de presencia solo se muestra como CONFIRMADO si es fresco
       (menos de PRESENCE_FRESH_MS). Si es viejo, se degrada a "sin
       confirmacion en vivo": nunca se pinta "Jugando" con datos viejos.
     - Si la presencia dice Offline pero hay actividad publica reciente
       (badges ganados hace < PRIVACY_BADGE_WINDOW_MS o avistamiento hace
       < PRIVACY_SIGHTING_WINDOW_MS), el estado se marca como OCULTO por
       privacidad y la UI muestra la actividad INFERIDA por badges (los
       badges son publicos aunque la presencia este oculta). */
  PRESENCE_FRESH_MS: 5 * 60 * 1000,
  PRIVACY_BADGE_WINDOW_MS: 24 * 60 * 60 * 1000,
  PRIVACY_SIGHTING_WINDOW_MS: 15 * 60 * 1000,
  PRESENCE_BADGE_INFERRED_DAYS: 7,   // badges "actividad reciente" listados en la UI

  CACHE_TTL_MS: {
    user: 10 * 60 * 1000,
    groups: 10 * 60 * 1000,
    groupMeta: 30 * 60 * 1000,
    game: 6 * 60 * 60 * 1000,
    thumb: 30 * 60 * 1000,
    bloxlink: 30 * 60 * 1000,
    names: 60 * 60 * 1000,
    friends: 15 * 60 * 1000,
    badges: 30 * 60 * 1000,
    discordUser: 30 * 60 * 1000,    // v1.5: conector de perfil configurado
    discordInvite: 15 * 60 * 1000,  // v1.5: API publica de invitaciones
    discordReviews: 30 * 60 * 1000, // v1.5: fuente de resenas configurada
    favorites: 30 * 60 * 1000,      // v1.6: juegos favoritos publicos
    badgeMeta: 6 * 60 * 60 * 1000,  // v1.6: meta de badges (badgeIds -> universe)
    universe: 6 * 60 * 60 * 1000,   // v1.6: nombres de universos
    social: 15 * 60 * 1000,         // v1.10: counts amigos/seguidores/seguidos (publicos)
    createdGames: 30 * 60 * 1000,   // v1.10: juegos creados (games/v2 publico)
    inventory: 15 * 60 * 1000,      // v1.10: inventario bajo demanda (si es publico)
    avatar: 30 * 60 * 1000,         // v1.13: huella de avatar (avatar.roblox.com)
    primary: 30 * 60 * 1000,        // v1.14: grupo principal del usuario
    passes: 30 * 60 * 1000,         // v1.14: gamepasses visibles del usuario
    collectibles: 30 * 60 * 1000,   // v1.14: coleccionables/limitados visibles
    itemOwn: 15 * 60 * 1000,        // v1.14: chequeo de posesion de un item concreto
    /* v1.15: intel de GRUPOS (bajo demanda) y verificacion cruzada de presencia */
    groupNameHist: 60 * 60 * 1000,  // renames del grupo (cambios poco frecuentes)
    groupGames: 30 * 60 * 1000,     // juegos publicos asociados al grupo
    gameFav: 30 * 60 * 1000,        // favorites/count de un universo
    gameMedia: 60 * 60 * 1000,      // media de un universo
    bundles: 6 * 60 * 60 * 1000,    // bundles que contienen un asset (catalogo, cambia casi nunca)
    presenceX: 2 * 60 * 1000        // cross-check get-profiles (dato volatil, TTL corto)
  },

  /* ===== v1.14: ronda 2 de endpoints verificados en vivo (200 JSON < 1 s) =====
     INTEGRADOS (todos son datos PUBLICOS de la PROPIA cuenta objetivo:
     no exponen a terceros y no permiten pivoteo):
     1) GET groups.roblox.com/v1/users/{id}/groups/primary/role
        -> grupo PRINCIPAL marcado por el usuario (null si no tiene):
           afiliacion identitaria elegida por el propio objetivo.
     2) GET groups.roblox.com/v1/users/{id}/groups/roles?includeLocked=true
        -> variante v1 que TAMBIEN devuelve membresias en grupos
           bloqueados/cerrados (huella de comunidad que se oculta).
           Se fusiona con la v2: los ids que SOLO salen en v1 se marcan
           locked:true en el panel.
     3) GET groups.roblox.com/v1/groups/{groupId}/roles
        -> jerarquia completa del grupo: con el rank del objetivo se
           calcula a cuantos roles esta del owner (contexto de
           infiltracion de staff).
     4) GET apis.roblox.com/game-passes/v1/users/{id}/game-passes?count=50
        -> gamepasses visibles del objetivo: huella de inversion/juegos
           donde jugo (los pases comprados quedan asociados).
     5) GET thumbnails.roblox.com/v1/game-passes?gamePassIds=...
        -> miniaturas de los pases para la UI (mismo patron que groups/icons).
     6) GET inventory.roblox.com/v1/users/{id}/can-view-inventory
        -> 1 llamada barata que dice si el inventario es visible: el
           escaneo bajo demanda deja de disparar 5 peticiones que van a
           morir en 403 cuando el objetivo tiene privacidad.
     7) GET inventory.roblox.com/v1/users/{id}/assets/collectibles?limit=50
        -> limitados/coleccionables visibles: serial numbers y items
           raros (huella economica clasica para cruzar alts).
     8) GET inventory.roblox.com/v1/users/{id}/items/{itemType}/{itemId}
        -> "¿posee este item concreto?" (Asset/GamePass/Badge): verifica
           manualmente si dos cuentas comparten un item identificador.
     9) GET users.roblox.com/v1/users/authenticated
        -> diagnostico de SESION del VISITOR (200 logueado / 401 sin
           sesion): explica a los testers por que presence/CSRF funciona
           o no. Solo lee la cuenta del propio investigador.

     EVALUADOS Y DESCARTADOS (con razon, para no re-agregarlos):
     - POST catalog.roblox.com/v1/catalog/items/details: 403 sin headers
       especiales; sin senal clara para el caso de uso local.
     - GET catalog.roblox.com/v1/users/{id}/bundles/1: forma de respuesta
       ambigua y valor marginal frente al avatar fingerprint.
     - GET develop.roblox.com/v1/universes/{id}: redundante con
       games/v1?universeIds (ya resuelve nombre+creator del universo).
     - GET thumbnails.roblox.com/v1/users/avatar-bust: redundant con
       headshot + fullbody que ya cargan.
     - GET thumbnails.roblox.com/v1/users/outfits: necesita outfitIds de
       un endpoint NO verificado (avatar /outfits); pendiente de captura.
     - GET badges.roblox.com/v1/badges/{badgeId}: la lista de badges ya
       trae name + awarder.id; el detalle standalone no agrega nada.
     - GET thumbnails.roblox.com/v1/games/icons: nuestro flujo de iconos
       trabaja por placeId (places/gameicons); para universos usamos
       games/v1. Sin caso de uso propio.
     MUERTOS (no reintentar): api.roblox.com (DNS), presence/last-online,
     games favorite/games/count, games?accessFilter=All (501). */

  /* v1.14: endpoints nuevos */
  PRIMARY_GROUP_API: 'https://groups.roblox.com/v1/users/{userId}/groups/primary/role',
  GROUPS_LOCKED_API: 'https://groups.roblox.com/v1/users/{userId}/groups/roles?includeLocked=true',
  GROUP_ROLES_API: 'https://groups.roblox.com/v1/groups/{groupId}/roles',
  GAMEPASSES_API: 'https://apis.roblox.com/game-passes/v1/users/{userId}/game-passes?count=50',
  GAMEPASS_THUMB_API: 'https://thumbnails.roblox.com/v1/game-passes?gamePassIds={ids}&size=150x150&format=Png&isCircular=false',
  CAN_VIEW_INVENTORY_API: 'https://inventory.roblox.com/v1/users/{userId}/can-view-inventory',
  COLLECTIBLES_API: 'https://inventory.roblox.com/v1/users/{userId}/assets/collectibles?limit=50&sortOrder=Desc',
  ITEM_OWNERSHIP_API: 'https://inventory.roblox.com/v1/users/{userId}/items/{itemType}/{itemId}',
  SESSION_API: 'https://users.roblox.com/v1/users/authenticated',

  /* ===== v1.15: ronda 3 de endpoints verificados en vivo (200 JSON < 1 s) =====
     INTEGRADOS (todos son datos PUBLICOS sin exposicion de terceros):
     1) GET groups.roblox.com/v1/groups/{groupId}/name-history
        -> historial de RENAMES del grupo: una comunidad que cambia de
           nombre tras un baneo/escandalo es evidencia de rebranding.
           Solo al pulsar "intel" en un grupo (bajo demanda).
     2) GET games.roblox.com/v2/groups/{groupId}/games?accessFilter=Public
        -> juegos PUBLICOS asociados al grupo: cadena grupo->estudios/
           juegos (el mismo owner puede reaparecer en varios). Bajo demanda.
     3) GET games.roblox.com/v1/games/{universeId}/favorites/count
        -> favoritesCount del universo: senal de popularidad (un juego
           con pocas favoritos y visitas altas = granja de alts probable).
           NOTA: NO es el endpoint muerto documentado en v1.10
           (games/v1/users/{id}/favorite/games/count, ese SI murio):
           este es por-UNIVERSO y sigue vivo (captura 200).
     4) GET games.roblox.com/v1/games/{universeId}/media
        -> media asociada al universo (cuenta + muestra). Bajo demanda.
     5) GET catalog.roblox.com/v1/assets/{assetId}/bundles
        -> a que bundles pertenece un assetId (enriquece coleccionables:
           items de evento/raros que identifican al dueno). Bajo demanda.
     6) POST apis.roblox.com/user-profile-api/v1/user/profiles/get-profiles
        con fields [... "userPresenceType"]
        -> VERIFICACION CRUZADA de presencia en el lote multi-ID: cuando
           presence.roblox.com dice Offline (o no responde), get-profiles
           puede confirmar "en juego" sin placeId -> evidencia directa de
           estado oculto por privacidad. NO sustituye al sondeo oficial:
           solo aporta el tipo, nunca ubicacion.
     7) GET thumbnails.roblox.com/v1/users/avatar-headshot
        &returnPolicy=PlaceHolder -> el headshot devuelve imagen placeholder
           en vez de estado fallido (menos imagenes rotas con objetivos
           bloqueados/ocultos). Cambio de URL, mismo parseo.
     8) POST apis.roblox.com/profile-platform-api/v1/profiles/get con
        components [About, SocialLinks] (multi-componente CONFIRMADO en la
        captura del tester) -> enlaces sociales PUBLICOS que el propio
        objetivo publico en su perfil (materia prima del pivoteo tipo
        Maigret). Mismo POST que el About de v1.3: coste extra CERO.
        Los demas componentes confirmados (Communities, FavoriteExperiences,
        PlayerBadges, Statistics, Collections) NO se piden: marginal frente
        a lo ya cubierto (badges/games/collectibles tienen endpoints
        propios); se activan solo si un caso real los necesita.

     EVALUADOS Y SIN INTEGRAR (redundantes o pendientes, para no re-agregar):
     - GET avatar.roblox.com/v1/users/{id}/currently-wearing: el avatar/v1
       (huella v1.13) YA devuelve los assets equipados; el arreglo suelto
       de assetIds no aporta senal nueva.
     - GET groups.roblox.com/v1/users/{id}/groups/roles (v1 SIN includeLocked):
       ya se usa la variante includeLocked=true (superconjunto) desde v1.14.
     - GET thumbnails.roblox.com/v1/developer-products/icons: no hay flujo
       de developer products en el panel (los gamepasses ya tienen iconos).
     - GET inventory.roblox.com/v1/users/{id}/categories/favorites: la
       captura llego TRUNCADA (JSON incompleto) y el inventario ya esta
       cubierto por v2 + collectibles + can-view-inventory. Pendiente de
       captura completa antes de evaluar.

     ETICA: ninguno de los integrados expone a terceros. name-history de
     GRUPOS es el historial publico de la comunidad (no de personas);
     groups->games y favorites/media son contadores de contenido publico;
     bundles son metadatos de catalogo. La presencia via get-profiles
     consulta SOLO a los sujetos que el investigador YA sondea (watchlist/
     tracking) y no anade pivoteo ni listas de nadie. */

  /* v1.15: endpoints nuevos */
  GROUP_NAME_HISTORY_API: 'https://groups.roblox.com/v1/groups/{groupId}/name-history?limit=10&sortOrder=Desc',
  GROUP_GAMES_API: 'https://games.roblox.com/v2/groups/{groupId}/games?accessFilter=Public&limit=25',
  GAME_FAVORITES_API: 'https://games.roblox.com/v1/games/{universeId}/favorites/count',
  GAME_MEDIA_API: 'https://games.roblox.com/v1/games/{universeId}/media',
  ASSET_BUNDLES_API: 'https://catalog.roblox.com/v1/assets/{assetId}/bundles',
  /* POST con fields (names, displayName, combinedName, isVerified, isDeleted
     y AHORA userPresenceType): verificacion cruzada de presencia. El body
     usa userIds (misma clave que la variante GET ya integrada); si tu
     captura confirma otra clave, se ajusta aqui y no en el parseo. */
  PRESENCE_PROFILES_API: 'https://apis.roblox.com/user-profile-api/v1/user/profiles/get-profiles',
  PRESENCE_PROFILES_FIELDS: ['names', 'displayName', 'combinedName', 'isVerified', 'isDeleted', 'userPresenceType'],
  GROUP_INTEL_FAV_CAP: 8,   // cuantos juegos del grupo consultan favorites/count

  /* v1.14: tipos de item admitidos por el chequeo de posesion (items/{itemType}/{itemId}) */
  INVENTORY_ITEM_TYPES: ['Asset', 'GamePass', 'Badge'],

  /* ===== v1.13: capa 1 del analisis de endpoints (lista Gemini verificada)
     1) TIMEOUT de red: badges.roblox.com puede tardar hasta 10 s y responde
        403 cuando el objetivo oculta su inventario. Antes el panel confundia
        "privado" (403) con "0 badges". Ahora todo fetch soporta timeoutMs
        (AbortController, compatible con minimum_chrome_version 102) y el
        motor reporta el estado PRIVADO / SIN RESPUESTA sin bloquear la UI.
     2) RANGO DE GRUPO (role.rank 0-255): un rango >= 200 (o 255 = owner)
        revela afiliacion real, administracion o propiedad de la comunidad;
        estar en grupos masivos con rango 1 no dice nada. Se guarda, se
        pinta con chip destacado y sale en el dossier.
     3) HUELLA DE AVATAR (avatar.roblox.com/v1/users/{id}/avatar, publico):
        defaultShirtApplied + defaultPantsApplied + 0 items equipados =
        cuenta recien creada o alt (nunca personalizo su avatar). Sin IDs
        de emotes por defecto hardcodeados: la senal usa los booleanos que
        la propia API devuelve mas el recuento real de items equipados. */
  FETCH_TIMEOUT_MS: 3000,   // tope duro por request "lenta" (badges/inventario)
  HIGH_RANK_MIN: 200,       // role.rank >= 200 = admin/owner probable (255 = owner)
  AVATAR_API: 'https://avatar.roblox.com/v1/users/{userId}/avatar',

  /* ===== v1.10: cobertura completa de endpoints publicos de Roblox =====
     Verificados en vivo (sin auth): users/v1, username-history,
     usernames/users, friends/count, followers/count, followings/count,
     groups/v2 groups/roles, games/v2 users games, thumbnails users avatar
     (FullBody) y thumbnails groups/icons. Requieren cookie de sesion del
     navegador (credentials:'include', el usuario esta logueado): lista
     completa de amigos y badges. El inventario (inventory/v2) solo sale si
     el objetivo lo tiene publico; ante 403 se reporta "privado". */
  INVENTORY_ASSET_TYPES: [1, 2, 3, 8, 10],  // buckets clasicos (T-Shirt/Shirt/Pants/Face/Gear segun la API; los nombres REALES vienen en cada item)

  RISK_LEVELS: [
    [80, 'CRITICO'],
    [55, 'ALTO'],
    [30, 'MEDIO'],
    [0, 'BAJO']
  ],

  // Pesos por defecto de cada senal (ajustables en el popup)
  DEFAULT_WEIGHTS: {
    flaggedGroup: 40,   // grupo presente en lista marcada
    flaggedOwner: 50,   // creador/owner del grupo marcado
    sessionSwitch: 25,  // cambio de sesion correlacionado (~60 s)
    copresence: 10,     // co-presencia con cuentas observadas
    bloxlink: 30,       // vinculo Bloxlink activo
    manualNote: 20,     // vinculo/nota manual del moderador
    nameChurn: 10,      // rotacion de username en 90 dias
    smallGuild: 15,     // guild comun pequena con otra cuenta
    badgeOverlap: 10,   // solapamiento de medallas
    accountAge: 10,     // cuenta recien creada (<90 dias, insights de perfil)
    anomaly: 15         // anomalia heuristica (picos z-score de nombre/edad)
  },

  EDGE_TYPES: {
    SESSION_SWITCH: 'SESSION_SWITCH',
    COPRESENCE: 'COPRESENCE',
    BLOXLINK: 'BLOXLINK',
    GROUP_OWNER: 'GROUP_OWNER',
    MANUAL: 'MANUAL',
    SHARED_SMALL_GUILD: 'SHARED_SMALL_GUILD',
    BADGE_OVERLAP: 'BADGE_OVERLAP',
    DISCORD: 'DISCORD',             // v1.5: mismo Discord vinculado a varias cuentas
    /* v1.6: huellas estaticas de DeepScan (alts reales aunque la cuenta
       este inactiva) */
    MUTUAL_FRIENDS: 'MUTUAL_FRIENDS',   // >=3 amigos en comun (o red de nicho)
    SHARED_SMALL_GROUP: 'SHARED_SMALL_GROUP', // grupo Roblox < SMALL_GROUP_MAX_MEMBERS
    FAVORITES: 'FAVORITES',             // mismos juegos favoritos publicos
    NAME_SIMILAR: 'NAME_SIMILAR'        // username/alias historicamente similares
  },

  EDGE_WEIGHTS: {
    SESSION_SWITCH: 25,
    COPRESENCE: 10,
    BLOXLINK: 30,
    GROUP_OWNER: 20,
    MANUAL: 30,
    SHARED_SMALL_GUILD: 15,
    BADGE_OVERLAP: 10,
    DISCORD: 25,
    /* v1.6 */
    MUTUAL_FRIENDS: 15,
    SHARED_SMALL_GROUP: 20,
    FAVORITES: 5,
    NAME_SIMILAR: 15
  },

  /* ===== v1.6: DeepScan (alts reales de cuentas inactivas) =====
     Huellas estaticas publicas que NO dependen de que el usuario este
     conectado: amigos mutuos, grupos pequenos, badges con fecha proxima,
     favoritos y usernames historicos.
     v1.16: ANTI-FALSOS POSITIVOS (caso real: el propio investigador
     escaneado salia como "alt" de una cuenta meme). Tres reglas nuevas:
     - Los badges de juegos MASIVOS (millones de otorgamientos) valen
       CERO como huella: dos jugadores cualesquiera de un juego popular
       sacan los mismos badges con dias de diferencia.
     - "alt probable" exige CORROBORACION: puntaje alto + al menos
       DEEP_MIN_SIGNALS_STRONG senales DISTINTAS. Una senal sola, aunque
       sea fuerte, como maximo es "sospechoso".
     - El DeepScan NO escribe aristas debiles en el grafo: solo reporta.
       Una arista persistente exige corroboracion (o el boton manual). */
  SMALL_GROUP_MAX_MEMBERS: 50,       // grupo pequeño (<50): huella casi unica
  MUTUAL_FRIENDS_MIN: 3,             // >=3 amigos en comun = senal fuerte
  BADGE_DATE_WINDOW_DAYS: 7,         // mismo badge con <7d de diferencia
  BADGE_PROXIMITY_MIN: 3,            // >=3 badges proximos en el tiempo
  DEEP_SCAN_MAX_CANDIDATES: 12,      // tope de cuentas a cruzar por escaneo
  NAME_SIMILAR_MAX_DIST: 2,          // distancia de edicion tolerada
  BADGE_MASS_AWARDED_MAX: 50000,     // v1.16: badge con >50k otorgados = masivo (no huella)
  DEEP_ALT_PERSIST_SCORE: 35,        // v1.16: puntaje minimo para persistir arista del DeepScan
  DEEP_MIN_SIGNALS_STRONG: 2,        // v1.16: senales distintas para "alt probable"
  /* v1.16: tipos de arista DEBILES que el purgado limpia (huellas del
     DeepScan sin corroborar). MANUAL/BLOXLINK/SESSION_SWITCH/COPRESENCE
     nunca se purgan: son observacion directa o decision del moderador. */
  WEAK_EDGE_TYPES: ['FAVORITES', 'NAME_SIMILAR', 'SHARED_SMALL_GROUP',
    'MUTUAL_FRIENDS', 'BADGE_OVERLAP'],

  /* ===== v1.16: card de MEDALLAS completa (paginada, sin freeze) ===== */
  BADGES_CARD_PAGE: 50,              // badges por pagina (API + DOM por tandas)
  BADGES_DOM_CAP: 800,               // tope de filas en el DOM de la card
  FRIENDS_ZONE_CAP: 200,             // v1.16: amigos visibles en la zona de amigos (tope de la plataforma)

  /* ===== v1.6: Tracking con delta-save (Zero-RAM) =====
     Eventos de tracking en IndexedDB (disco, 0 RAM activa). Solo se escribe
     cuando el estado CAMBIA (offline->in-game, cambio de placeId, etc.)
     y se poda a los 45 dias, igual que el historial. */
  IDB_NAME: 'rdo-osint',
  IDB_VERSION: 1,
  IDB_STORE: 'events',

  HISTORY_GRID: 16,          // Grid 4x4 del panel
  MAX_HISTORY_ENTRIES: 200,  // tope por usuario
  MAX_ENCOUNTERS: 500,       // tope de encuentros por usuario
  WATCH_TTL_MS: 24 * 60 * 60 * 1000,

  // API v4 publica de Bloxlink (endpoints oficiales documentados):
  //   GET /v4/public/guilds/:serverID/roblox-to-discord/:robloxID
  //   GET /v4/public/guilds/:serverID/discord-to-roblox/:discordID
  BLOXLINK_ROBLOX_TO_DISCORD: 'https://api.blox.link/v4/public/guilds/{guild}/roblox-to-discord/{robloxId}',
  BLOXLINK_DISCORD_TO_ROBLOX: 'https://api.blox.link/v4/public/guilds/{guild}/discord-to-roblox/{discordId}',

  /* v1.10: endpoints publicos sin auth usados por los conectores nuevos.
     Cuenta social (friends.roblox.com, "Cookie: None" en la doc oficial):
     GET /v1/users/{id}/friends/count | followers/count | followings/count
     Juegos creados (games.roblox.com, publico):
     GET /v2/users/{id}/games?accessFilter=Public&limit=50&sortOrder=Desc
     Avatar de cuerpo entero (thumbnails.roblox.com, publico):
     GET /v1/users/avatar?userIds={id}&size=420x420&format=Png&type=FullBody */
  SOCIAL_COUNTS_API: 'https://friends.roblox.com/v1/users/{userId}/{kind}/count',
  CREATED_GAMES_API: 'https://games.roblox.com/v2/users/{userId}/games?accessFilter=Public&limit=50&sortOrder=Desc',
  FULLBODY_THUMB_API: 'https://thumbnails.roblox.com/v1/users/avatar?userIds={userId}&size=420x420&format=Png&type=FullBody',

  /* ===== v1.11: endpoints verificados en la captura del perfil (apr 2026) =====
     AUDITORIA DE USO: se integran SOLO los que aportan senal OSINT sin
     ampliar la exposicion de terceros. Los rechazados quedan documentados
     a proposito para que ninguna version futura los re-agregue sin
     revisar la politica (ver ETICA-Y-USO-RESPONSABLE.txt).

     INTEGRADOS (publicos, minimizacion de terceros):
     1) apis.roblox.com/user-profile-api/v1/user/profiles/get-profiles
        -> lote de perfiles: resuelve N usuarios en 1 peticion (menos
           carga al rate limiter) para poner nombres a encuentros, cadena
           de alts y nodos del grafo. Parse defensivo + fallback a
           users/v1 por id si la forma de respuesta cambia.
     2) apis.roblox.com/profile-platform-api/v1/profiles/get (ya v1.3):
        componente About (joinDateTime, description, nameHistory).
     3) presence.roblox.com/v1/presence/users (ya v1.0): con X-CSRF-TOKEN
        y respeto de privacidad (v1.7/1.8: nunca "jugando" sin sondeo
        fresco; offline + actividad publica = estado oculto probable).
     4) badges.roblox.com/v1/users/{id}/badges (ya v1.1) + AHORA el campo
        awarder.id de cada badge: es el universeId del juego que lo otorgo
        -> actividad inferida CON nombre del juego (games/v1 lote).
     5) friends.roblox.com/v1/users/{id}/friends?userSort=StatusFrequents:
        SOLO como cruce con el expediente local (v1.11, ver abajo).

     RECHAZADOS (decision etica + tecnica, NO re-agregar):
     - apis.roblox.com/user-blocking-api/v1/users/batch-check-reciprocal-block:
       expone relaciones de bloqueo (quien bloqueo a quien): dato de
       autodefensa de las victimas, no senal de investigacion. Fuera.
     - apis.roblox.com/platform-chat-api/v1/get-user-conversations:
       conversaciones privadas de chat. Riesgo directo de acoso/stalking.
       Nunca se integra (ademas 403 sin sesion de chat).
     - apis.roblox.com/platform-chat-api/v1/get-chat-moderation-statuses:
       estado de moderacion interno de la cuenta del VISOR, no del objetivo.
       Sin valor OSINT. Fuera.
     - apis.roblox.com/realtime-replay-api/v1/replay: 403 con token de
       sesion especifico; replay de trafico no aporta senal pasiva. Fuera. */
  BATCH_PROFILES_API: 'https://apis.roblox.com/user-profile-api/v1/user/profiles/get-profiles?userIds={ids}',
  UNIVERSE_NAMES_API: 'https://games.roblox.com/v1/games?universeIds={ids}',

  /* ===== v1.13: auditoria de la huella de avatar =====
     avatar.roblox.com/v1/users/{id}/avatar expone SOLO la vestimenta y
     accesorios PUBLICOS del propio objetivo: no incluye datos de terceros,
     no permite pivoteo a otras personas y no depende de sesion. Es una
     senal de la propia cuenta (cuenta sin personalizar = alt probable),
     por lo que entra en la capa 1 (nucleo) del analisis sin ampliar la
     exposicion de nadie. */
  /* ===== v1.11: LIMITES DE AMIGOS (minimizacion de terceros) =====
     La lista completa de amigos de un objetivo incluye a personas
     INOCENTES (amigos, familiares, menores) que pueden estar siendo
     acosadas por el mismo agresor. Exponerla entera convierte la
     extension en una herramienta de doble uso. Reglas tecnicas:
     - Por defecto SOLO se muestran los amigos que YA estan en el
       expediente local del investigador (cadena de alts, tracking,
       watchlist, notas, encuentros): el cruce responde "cuales de mis
       casos conectan con este objetivo" sin publicar extranos.
     - La lista completa SOLO sale con consentimiento explicito y fresco
       (CONSENT_TTL_MS), una justificacion escrita por el investigador,
       registro de auditoria local y tope duro de personas mostradas.
     - La lista completa JAMAS se exporta a archivos (grafo/dossier):
       el grafo solo lleva el cruce con el expediente + la cadena de alts.
     - Prohibido el pivoteo amigos-de-amigos (1 hop maximo, ya documentado). */
  /* ===== v1.12: EDICION TESTERS =====
     El modo estricto de v1.11 sigue integro (Friends.cross sin opts.full
     usa las mismas reglas), pero en ESTA build el interruptor cfg.fullSocial
     viene ACTIVADO por defecto: la lista publica de amigos sale en pantalla
     y en las exportaciones sin friccion, para evaluacion real de los
     testers. Cuando pidan privacidad, se desactiva el modo (popup o panel)
     y la v1.11 completa vuelve sin tocar codigo. La lista negra de
     endpoints (bloqueos reciprocos / chats / replay) NO se abre: no es
     censura, son endpoints muertos (403) o un oracle de "quien me
     bloqueo" que solo sirve para detectar la autodefensa de una victima. */
  CONSENT_TTL_MS: 15 * 60 * 1000,   // el consentimiento expira: hay que re-confirmar
  FRIENDS_REVEAL_CAP: 200,          // tope duro de personas mostradas en una revelacion
  FRIENDS_PANEL_CAP: 60,            // tope de nombres listados EN PANTALLA (perf de DOM)
  AUDIT_MAX: 300,                   // entradas del registro de auditoria local
  FRIENDS_REVEAL_MIN_REASON: 10     // caracteres minimos de la justificacion
};

// Configuracion por defecto (el popup la edita).
// El modo Normal/OSINT NO vive aqui: es la clave top-level "extensionMode".
const DEFAULT_CFG = {
  remoteListUrl: '',    // URL del JSON remoto (ej. raw.githubusercontent.com)
  guildIds: [],         // IDs de guild de Discord donde consulta Bloxlink
  copresenceEnabled: true,
  weights: { ...RDO.DEFAULT_WEIGHTS },
  /* v1.6: interfaz extendida "modo web" (estilo indica.blue / intelbyte):
     el panel se expande a pantalla grande con secciones extra (linea de
     tiempo, DeepScan de alts). En modo compacto esas secciones no aparecen. */
  webMode: false,
  /* v1.6: auto-guardado del tracking en IndexedDB con delta-save */
  trackAutoSave: true,
  /* v1.12 (edicion testers): MODO COMPLETO de amigos por defecto.
     true  = sin censura: lista publica de amigos en pantalla y en el
             grafo/dossier exportable (evaluacion de testers).
     false = modo estricto v1.11: solo cruce con expediente; la lista
             completa exige justificacion + consentimiento + auditoria
             y jamas se exporta. Se alterna desde el popup o el panel. */
  fullSocial: true
};

// Claves de chrome.storage.local
const KEYS = {
  CFG: 'rdo_cfg',
  ALTGRAPH: 'rdo_altgraph',
  NOTES: 'rdo_notes',
  LOCAL_LIST: 'rdo_local_list',
  REMOTE_LIST: 'rdo_remote_list',
  WATCH: 'rdo_watch',
  PRESENCE_SNAP: 'rdo_presence_snap',
  HISTORY: id => 'rdo_hist_' + id,
  ENCOUNTERS: id => 'rdo_enc_' + id,
  CACHE: k => 'rdo_cache_' + k,
  /* v1.5: pestaña Discord (OSINT) */
  DISCORD_LINKS: 'rdo_discord_links',   // { robloxUserId: {discordId, linkedAt, source, note} }
  DISCORD_NOTES: 'rdo_discord_notes',   // { discordId: [{ts, text}] }
  DISCORD_INVITES: 'rdo_discord_invites', // { discordId: [codigo/vanity] }
  DISCORD_CFG: 'rdo_discord_cfg',       // { userEndpoint, userHeaders, reviewsEndpoint, reviewsHeaders }
  /* v1.6: tracking persistente gestionado por el moderador (sin expiracion) */
  TRACKED: 'rdo_tracked',               // { userId: desde (ms) }
  /* v1.11: etica y minimizacion de terceros */
  AUDIT: 'rdo_audit',                   // [{ts, action, subject, reason?, detail?}]
  CONSENT: 'rdo_consent',               // { friends_full: {grantedAt, reason} }
  /* v1.16: candidatos del DeepScan DESCARTADOS por el moderador (falsos
     positivos declarados): { "userId": {ts, note} }. No se re-escanean. */
  DEEP_DISMISS: 'rdo_deep_dismiss'
};

/* Tipos de consentimiento de la capa etica (v1.11) */
const CONSENT_KINDS = {
  FRIENDS_FULL: 'friends_full'          // revelar lista completa de amigos (local, con tope)
};

/* Motivos de presencia en el expediente (v1.11): cada persona del cruce
   de amigos lleva por que YA es conocida del investigador. */
const KNOWN_ROLES = {
  alt: 'cadena de alts',
  tracked: 'tracking',
  watched: 'watchlist',
  noted: 'nota del caso',
  encounter: 'encuentro en servidor'
};

/* ===== v1.11: endpoints RECHAZADOS por politica (lista negra dura) =====
   Ethics.guard() rechaza cualquier URL hacia estos servicios aunque una
   version futura o un conector configurable intentara usarlos. */
const REJECTED_ENDPOINTS = [
  'user-blocking-api',      // relaciones de bloqueo: dato de defensa de victimas
  'platform-chat-api',      // conversaciones privadas de chat
  'realtime-replay-api'     // replay de trafico, sin valor pasivo
];

const REJECTED_REASON = {
  'user-blocking-api': 'expone relaciones de bloqueo (autodefensa de victimas)',
  'platform-chat-api': 'conversaciones privadas: riesgo directo de acoso',
  'realtime-replay-api': 'replay de trafico sin valor OSINT pasivo'
};

/* Reglas de la capa etica aplicadas en engine.js (v1.11).
   La lista de amigos NUNCA se consulta de forma automatica para mostrarla:
   solo pasa por Friends.cross (cruce con expediente) o Friends.reveal
   (consentimiento fresco + justificacion + auditoria + tope). */
const ETHICS_RULES = {
  friendsFullRequiresConsent: true,
  friendsFullRequiresReason: true,
  friendsFullAudited: true,
  friendsFullExportable: false,
  maxFriendsPivotHops: 1
};

/* Motivos estandar que ofrece la UI al revelar la lista (v1.11): todos son
   usos de investigacion/proteccion; la justificacion libre es obligatoria. */
const REVEAL_PURPOSES = [
  'Caso abierto (acoso, amenazas, grooming o estafa)',
  'Identificar la red de cuentas del agresor (alts/complices)',
  'Verificar si una victima protegida sigue conectada al agresor',
  'Adjuntar evidencia a un reporte a Roblox o a las autoridades'
];

/* Utilidades compartidas */

function relTime(ts) {
  if (!ts) return '?';
  const d = Date.now() - Number(ts);
  if (d < 0) return 'futuro';
  const m = Math.round(d / 60000);
  if (m < 1) return 'ahora';
  if (m < 60) return 'hace ' + m + 'm';
  const h = Math.round(m / 60);
  if (h < 24) return 'hace ' + h + 'h';
  return 'hace ' + Math.round(h / 24) + 'd';
}

function chunk(arr, n) {
  const out = [];
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
  return out;
}

/* ===== v1.7: decodificador COMPLETO de Discord Snowflakes (matematica
   pura en local, cero red). Cualquier ID de Discord (usuario, guild,
   mensaje, canal, invitacion a nivel de guild) contiene incrustada la
   fecha exacta de creacion: (id >> 22) + epoch de Discord.
   Tecnica adaptada de los decodificadores de Snowflake de los toolkits
   OSINT (Cybersight OSINT-Toolkit y similares): aqui corre en JavaScript
   con BigInt (los IDs actuales superan 2^53 y Number perdia precision),
   sin compilar WASM: es un desplazamiento de bits, el resultado es
   identico y no hace NI UNA consulta a internet.
   Devuelve {id, valid, reason?, timestampMs, iso, date, datetime, workerId,
   processId, increment} o valid:false con reason ('formato'|'futuro'). */
function snowflakeDecode(id) {
  const s = String(id == null ? '' : id).trim();
  const out = { id: s, valid: false, reason: null };
  if (!/^\d{16,21}$/.test(s)) { out.reason = 'formato'; return out; }
  try {
    const n = BigInt(s);
    if (n <= 0n) { out.reason = 'formato'; return out; }
    const ms = Number((n >> 22n) + BigInt(RDO.DISCORD_EPOCH));
    if (!Number.isFinite(ms) || ms > Date.now() + 86400000) {
      out.reason = 'futuro'; return out;   // fecha futura = ID invalido
    }
    out.valid = true;
    out.timestampMs = ms;
    out.iso = new Date(ms).toISOString();
    out.date = out.iso.slice(0, 10);
    out.datetime = out.iso.slice(0, 19).replace('T', ' ') + ' UTC';
    out.workerId = Number((n >> 17n) & 0x1fn);   // 5 bits: worker interno
    out.processId = Number((n >> 12n) & 0x1fn);  // 5 bits: proceso interno
    out.increment = Number(n & 0xfffn);          // 12 bits: secuencia por ms
  } catch (e) {
    out.reason = 'formato';
  }
  return out;
}

/* Fecha (solo dia) de un snowflake. Se mantiene por compatibilidad con
   las llamadas v1.5/1.6 (dossier, panel, Bloxlink). */
function snowflakeDate(id) {
  const d = snowflakeDecode(id);
  return d.valid ? d.date : null;
}
