# RBLX Detective OSINT (v1.16.0)

Extension de Chrome (Manifest V3) para **moderadores e investigadores de
comunidades Roblox**: boton flotante integrado en roblox.com, selector de modo
en tiempo real (**Normal / Detective OSINT**), panel Detective organizado en
**pestanas** (Resumen / Alts / Historial / Discord / Grupos / Red / Datos) con
tema monocromo tipo intelbyte, grafo de alts con evidencia, historial de juegos
de 45 dias, **iconos de grupos/comunidades**, co-presencia en servidores,
listas versionadas de grupos/owners marcados, dossiers exportables, **grafo de
relaciones exportable** (JSON / Markdown Obsidian), **capa nativa WASM**
(Rust + C++) con fallback automatico a JavaScript y **pestaña Discord OSINT**
(vinculo persistente Roblox<->Discord, invitaciones publicas,
discord-to-roblox via Bloxlink y conector configurable).

## Novedades v1.16 (correcciones de la ronda de testers + zona de amigos + card de medallas + Discord review/sandbox)

Correcciones directas sobre lo reportado en la ronda de pruebas:

- **Grupos BIEN ordenados**: la lista ya no sale en el orden arbitrario de la
  API. Orden estable: marcados (MARCADO) → owner/admin (rango alto primero) →
  tamano de la comunidad (masivos arriba) → A-Z. La pestana muestra la regla
  en una linea para que el reporte sea legible.
- **ZONA DE AMIGOS en el panel** (pestaña Red, MODO COMPLETO): visor con la
  lista publica completa (tope 200), **filtro por nombre/#id** y cada amigo
  enlazado a su perfil — sin abrir la pestana de amigos del objetivo. Render
  por tandas de 30 filas con IntersectionObserver: listas largas sin lag.
  En modo estricto la zona muestra solo el cruce con el expediente.
- **DeepScan ANTI-FALSOS POSITIVOS** (el caso "me escaneo a mi mismo y dice
  que soy alt de una cuenta meme"):
  - Los badges de juegos MASIVOS (> 50.000 otorgados, segun
    `statistics.awardedCount` de `badges/v1/badges?badgeIds=`) valen CERO
    como huella: cualquier jugador de un juego popular los saca igual.
  - "alt probable" exige CORROBORACION: puntaje >= 35 y >= 2 senales
    DISTINTAS. Una senal sola, como maximo "sospechoso".
  - El DeepScan ya NO escribe aristas debiles en el grafo: solo reporta.
    Un falso positivo ya no contamina el dossier, el grafo ni la cadena.
  - Boton **"no es alt"** en cada candidato: lo descarta (queda en
    `rdo_deep_dismiss`) y no vuelve a cruzarse.
  - **Correccion del grafo existente**: boton "limpiar aristas debiles" en la
    pestana Alts (purga favoritos/nombres/grupos/amigos/medallas que
    versiones anteriores SI guardaron) + boton x por arista para quitar una
    concreta. Nunca toca MANUALES, Bloxlink, switches, co-presencia ni
    Discord.
  - Si escaneas TU propia sesion, el panel lo detecta (`users/authenticated`)
    y explica de donde salen los candidatos (watchlist/encuentros propios).
- **CARD DE MEDALLAS completa** (pestaña Datos, junto a inventario y
  gamepasses): todas las medallas publicas ordenadas (mas nuevas primero)
  dentro de una card con **paginacion por cursor** (tandas de 50 via
  `badgesLoad`), render por tandas de 30 filas, **filtro local** y tope duro
  de 800 filas en el DOM: cero freeze, RAM plana. 403 = PRIVADO, timeout =
  sin respuesta (nunca ceros fingidos).
- **Discord OSINT: SOLO REVISAR** (boton nuevo): revisa un ID completo —
  creacion exacta al milisegundo, fuente si hay, vinculos existentes con
  cuentas Roblox, invitaciones y notas — en LECTURA PURA: nada se guarda ni
  se vincula al dossier. Ademas, **fuente publica opt-in**: checkbox en
  Config (`japi.rest`) para que el perfil funcione sin conector propio; por
  defecto OFF (consultar un tercero exige consentimiento).
- **METODO SANDBOX** (boton nuevo en la tarjeta Discord): abre una card
  flotante con una **baseplate negra 4x4** (rejilla estilo Studio). Cada
  celda sostiene un nodo (R = Roblox, D = Discord; se siembran el perfil
  actual, su vinculo existente y la cadena). Clic celda + clic celda =
  conector dibujado en SVG: R-D guarda el vinculo (discordLink, con aristas
  si el mismo Discord esta en mas cuentas), R-R crea el vinculo manual del
  grafo. Pica un conector dos veces para quitarlo. Sin la card abierta no se
  toca nada.

## Novedades v1.15 (ronda 3 de endpoints: intel de grupos, favoritos por universo, cross-check de presencia)

Tercera tanda de endpoints probados en vivo por los testers (200 JSON
< 1 s). Todo lo nuevo es publico y bajo demanda (botones, no carga
automatica), asi que la ficha sigue abriendo en ~1-2 s:

- **Intel de GRUPO** (boton `intel` en cada fila de la pestana Grupos):
  - `groups/v1/groups/{id}/name-history`: historial de RENAMES de la
    comunidad — evidencia de rebranding tras baneo/escandalo (la
    comunidad conserva miembros y actividad aunque cambie de nombre).
  - `games/v2/groups/{id}/games?accessFilter=Public`: juegos PUBLICOS
    asociados al grupo (estudios/duplitas del mismo owner), enriquecidos
    con el `favoritesCount` de cada universo (tope 8).
- **Favoritos por universo** (boton `favoritos` en Juegos creados):
  `games/v1/games/{universeId}/favorites/count` + `games/v1/games/
  {universeId}/media`. OJO: NO es el endpoint muerto de v1.10
  (`users/{id}/favorite/games/count`): este es por-universo y vivo.
  Un juego con visitas y cero favoritos = decorativo/granja.
- **Bundles por asset** (boton `bundles` en Coleccionables):
  `catalog/v1/assets/{assetId}/bundles` — un limitado que pertenece a un
  bundle de EVENTO indica cuando se obtuvo (huella temporal para cruzar
  alts por items identificadores).
- **Verificacion cruzada de presencia** (anti "jugando con privacidad"):
  el lote `POST user-profile-api .../get-profiles` acepta el campo
  `userPresenceType`. Ahora:
  - Si el sondeo oficial dice Offline/esta viejo y get-profiles FRESCO
    reporta EN JUEGO -> `presenceState` marca OCULTO con evidencia
    directa (sin necesitar badges ni avistamientos). Caso C nuevo.
  - Si `presence.roblox.com` falla (401/sin sesion), el MISMO lote de
    perfiles sirve de FALLBACK: devuelve el TIPO sin ubicacion
    (`src:'profiles'`), que nunca cuenta como confirmado ni genera
    avistamiento/co-presencia (no trae placeId).
  - Economico: solo se cruzan las cuentas NO en juego (1 POST maximo
    por sondeo); las confirmadas en juego no se tocan.
- **Headshot con placeholder** (`returnPolicy=PlaceHolder`): en estado
  bloqueado/oculto la API devuelve imagen placeholder en vez de null —
  cero imagenes rotas en la ficha (es la misma imagen que ve un
  visitante anonimo, sin datos extra).
- **Enlaces sociales publicos** (componente `SocialLinks` del POST
  `profile-platform-api/v1/profiles/get`, multi-componente confirmado en
  captura): Twitter/YouTube/etc. que el propio objetivo publico en su
  perfil — materia prima del pivoteo tipo Maigret, con coste extra CERO
  (viaja en el mismo POST que el About de la v1.3). Salen en la pestana
  Red bajo los counts sociales (solo https, con `rel=noopener`).

Evaluados y SIN integrar (documentados en `shared/constants.js`):
`avatar/v1/.../currently-wearing` (redundante: el avatar/v1 de la huella
v1.13 ya da los items equipados), `groups/v1 users roles` SIN
includeLocked (ya se usa el superconjunto con includeLocked=true),
`thumbnails/developer-products/icons` (no hay flujo de dev products) y
`inventory/v1 .../categories/favorites` (captura TRUNCADA del tester:
pendiente de forma completa antes de evaluar; el inventario ya esta
cubierto por v2 + collectibles + can-view).

ETICA: los integrados no exponen a terceros — renames de GRUPOS son el
historial publico de la comunidad, groups->games y favorites/media son
contadores de contenido publico, bundles son metadatos de catalogo, y
el cross-check de presencia consulta SOLO a los sujetos que el
investigador YA sondea (watchlist/tracking). La lista negra
(bloqueos/chats/replay) sigue prohibida a nivel de `Ethics.guard()`.

## Novedades v1.14 (ronda 2 de endpoints verificados: grupo principal, bloqueados, gamepasses, coleccionables)

Segunda tanda de endpoints probados en vivo por los testers (200 JSON
< 1 s). Todo lo nuevo son datos PUBLICOS de la PROPIA cuenta objetivo:

- **Grupo principal** (`groups/v1/users/{id}/groups/primary/role`): la
  afiliacion identitaria marcada por el propio objetivo — arriba de la
  lista de Grupos y en el dossier. El alt suele repetir el grupo
  principal de la original: crucenlo entre cuentas de la cadena.
- **Grupos bloqueados** (`groups/v1 .../groups/roles?includeLocked=true`):
  fusion defensiva con la v2; los ids que SOLO salen en la v1 se marcan
  `locked:true` con chip "BLOQUEADO" y resumen con el total.
- **Jerarquia de roles** (`groups/v1/groups/{id}/roles`): para los
  grupos de alto rango (max 3) calcula `rolesAbove` — a cuantos roles
  esta del owner ("a 1 rol/es del owner" = staff infiltrado).
- **Gamepasses visibles** (`apis.roblox.com/game-passes/v1/users/{id}/
  game-passes` + thumbnails `game-passes`): nombre, precio en R$ e icono
  en la pestana Datos; huella de inversion. 401/403 → "PRIVADOS".
- **Coleccionables/limitados** (`inventory/v1 .../assets/collectibles`):
  items raros con **serial number** — el mismo limitado identificador en
  dos cuentas es de las senales mas fuertes de mismo dueno. 403 → "PRIVADOS".
- **can-view-inventory** (`inventory/v1 .../can-view-inventory`): 1
  llamada barata antes del escaneo de inventario; con privacidad
  confirmada el engine cortocircuita y no dispara 5 peticiones a 403.
- **¿Posee este item?** (`inventory/v1 .../items/{itemType}/{itemId}`):
  verificacion MANUAL en la pestana Datos (Asset/GamePass/Badge + itemId)
  para cruzar items identificadores entre cuentas de una cadena de alts.
- **Diagnostico de sesion** (`users/v1/users/authenticated`): 200 =
  sesion activa del investigador (explica por que presence/CSRF
  funcionan), 401 = sin sesion. Solo lee TU cuenta, nunca al objetivo.

Descartados con razon (documentados en `shared/constants.js` para no
re-agregarlos): catalog items/details (403 POST), catalog bundles,
develop universes (redundante con games/v1), avatar-bust, thumbnails
outfits (sin fuente de outfitIds verificada), badges standalone
(redundante: la lista ya trae awarder.id). Muertos: api.roblox.com,
presence/last-online, favorite/games/count, accessFilter=All.

## Novedades v1.13 (capa 1 de endpoints: huella de avatar, rango de grupos, badges con estado)

Implementacion de la priorizacion "3 capas" verificada (nucleo rapido y
estable / secundarios bajo demanda / opcionales con manejo estricto de
error). Lo nuevo de esta build:

- **Huella de avatar** (`avatar.roblox.com/v1/users/{id}/avatar`, publico,
  nucleo): senal clasica de alt/cuenta recien creada. `defaultShirtApplied`
  + `defaultPantsApplied` + 0 items equipados -> chip "SIN PERSONALIZAR =
  ALT PROBABLE" en Resumen; si el avatar esta decorado, muestra el count
  de items/emotes y hasta 6 nombres de lo que equipa (items raros o de
  evento). Cache 30 min; si no hay dato publico, la seccion se omite y
  el panel nunca se bloquea. Sin IDs de emotes hardcodeados: la senal
  usa solo los booleanos que la propia API devuelve.
- **Rango numerico de grupos** (`groups/v2 .../groups/roles`, nucleo):
  se guarda `role.rank` (0-255). En la pestana Grupos, rango >= 200 pinta
  chip "RANGO N · ADMIN" y 255 chip "RANGO 255 · OWNER" (afiliacion real
  de administracion/propiedad), con resumen "Afiliacion real" al inicio
  de la lista y linea "Alto rango" en el dossier (.txt/.md/.json).
- **Medallas con estado real** (`badges.roblox.com`, capa 3 con manejo
  estricto): el endpoint puede tardar hasta 10 s y responde 403 cuando
  el objetivo oculta su inventario. Antes eso se mostraba "Medallas
  publicas: 0". Ahora:
  - `403` -> "Medallas: PRIVADAS (403)", cacheado 30 min (no reintentos);
  - sin respuesta -> abortado a los 3 s ("sin respuesta", NO significa 0);
  - solo un `200` pinta count + nombres.
  El timeout (`RDO.FETCH_TIMEOUT_MS`, AbortController compatible con el
  `minimum_chrome_version: 102`) cubre panel, tracking, DeepScan y el
  cruce de medallas entre cuentas de la cadena.
- Sin nuevos endpoints de terceros ni campos que expongan a otras
  personas: la lista negra etica (blocking/chat/replay) y el flujo de
  amigos (cruce + revelacion auditable + modo completo etiquetado) quedan
  intactos.

## Novedades v1.12 (EDICION TESTERS: modo completo de amigos por defecto)

Build para evaluacion con testers: **el modo completo (sin limites de
amigos) viene ACTIVADO por defecto** — es la version "sin censura" que
pides para la ronda de testing:

- **En pantalla** (pestana Red): lista publica completa de amigos con
  nombre e ID (los primeros 60 en el DOM para no explotar el panel;
  el dato completo esta detras).
- **En exportaciones**: el grafo .json/.md y el dossier incluyen la
  lista publica entera, con la etiqueta `fullSocialMode: true` y una
  linea "MODO COMPLETO — usar solo para investigacion".
- **Interruptor doble**: boton "modo completo: ON/OFF" en la pestana Red
  del panel y checkbox en el popup. El panel recarga la Red al instante.
- **El modo estricto v1.11 sigue integro**: al desactivar el interruptor
  vuelven el cruce con expediente, la revelacion con justificacion +
  consentimiento (15 min) + auditoria y la regla "jamás se exporta".
  Cero codigo que reescribir: cuando los testers pidan privacidad,
  desactivas y listo (o cambias `fullSocial: false` en DEFAULT_CFG para
  que sea el default de la build publica).
- **Lo que NO se abre** (igual que v1.11): user-blocking-api (es un
  oracle de "quien me bloqueo": solo sirve para detectar la autodefensa
  de una victima), platform-chat-api (403 sin sesion de chat) y
  realtime-replay-api (403 siempre). Ethics.guard() sigue en toda
  peticion del SW.

Nota practica para la distribucion: si el ZIP de esta edicion se filtra
mas alla de los 5 testers, la version que circula es la que expone
listas completas sin friccion — decide tu si mandarles esta build o la
estricta con el interruptor ON para cada tester.

## Novedades v1.11 (minimizacion de terceros + endpoints de la captura del perfil)

Auditoria de los endpoints capturados al cargar un perfil real
(user-profile-api, profile-platform-api, presence, badges con awarder,
friends con userSort, blocking-api, platform-chat-api, realtime-replay).
**Se integran solo los que aportan senal OSINT sin ampliar la exposicion
de terceros; los demas quedan PROHIBIDOS a nivel de cliente de red**
(ver ETICA-Y-USO-RESPONSABLE.txt):

- **Lista negra dura**: `Ethics.guard()` corre en TODA peticion del
  service worker y rechaza user-blocking-api (relaciones de bloqueo:
  dato de autodefensa de las victimas), platform-chat-api (conversaciones
  privadas) y realtime-replay-api, aunque un modulo futuro lo intente.
- **Amigos con minimizacion de terceros** (el cambio central): la
  extension ya NO muestra ni exporta la lista completa de amigos.
  - Por defecto: count agregado + **cruce con el expediente** (amigos
    que ya estan en tus casos: cadena de alts, tracking, watchlist,
    notas, encuentros) con el rol de cada uno. Los amigos "inocentes"
    no salen en pantalla ni en grafo/dossier/snapshot.
  - Revelacion excepcional: boton "Revelar lista completa" en Red →
    exige **justificacion escrita** (min. 10 caracteres),
    **consentimiento con caducidad** (15 min) y queda en el
    **registro de auditoria local** (`rdo_audit`). Tope duro 200
    personas, solo en pantalla, JAMAS en archivos exportados.
  - El grafo (json/md) y el dossier llevan `friendsRosterIncluded:
    false` + nota de politica; solo incluyen el cruce + cadena de alts.
- **Lote de perfiles**: `apis.roblox.com/user-profile-api/v1/user/
  profiles/get-profiles?userIds=...` resuelve N usuarios en 1 peticion
  para poner nombre a encuentros y cadena de alts (antes eran hasta 50
  llamadas secuenciales). Parse defensivo con fallback a users/v1.
- **Badges -> juego real**: cada badge publica `awarder.id` (el
  universeId del juego que lo otorgo). La actividad inferida con
  privacidad activa ahora dice "badge X **en <nombre del juego>** hace
  2h" (resuelto en lote contra `games/v1?universeIds=`).
- **Correccion heredada**: el DeepScan de alts recibia de `getFriends`
  un objeto `{count, sample}` cuando esperaba un array: la senal
  MUTUAL_FRIENDS nunca podia calcularse. Ahora usa `getFriendsList`
  (array interno) y el cruce de amigos mutuos vuelve a funcionar.

## Novedades v1.10 (cobertura completa de endpoints publicos de Roblox)

Verificacion en vivo de cada endpoint (sin auth) antes de integrarlo.
Los que fallaron sin sesion se marcan como "requieren cookie" y se envian
con la sesion del propio navegador (`credentials:'include'`), nunca con
tokens ajenos:

- **Counts sociales PUBLICOS (siempre disponibles)**:
  `friends.roblox.com/v1/users/{id}/friends/count`, `/followers/count` y
  `/followings/count` (doc oficial: Cookie None). Salen AUNQUE la lista
  completa de amigos sea privada: la pestaña Red muestra ahora un bloque
  "Red social" con Amigos / Seguidores / Seguidos y la muestra de amigos
  solo si la lista es publica. La linea base ya no pierde el friendsCount
  por un 403 de la lista (usa el count publico de respaldo).
- **Juegos creados**: `games.roblox.com/v2/users/{id}/games` (publico,
  verificado 200). Pestaña Red → "Juegos creados": nombre con icono del
  place (reusa el conector por lotes del historial), visitas, place id y
  ultima actualizacion. Un juego con visitas dice DONDE estuvo activo
  incluso con la presencia oculta por privacidad.
- **Avatar de cuerpo entero**: `thumbnails.roblox.com/v1/users/avatar?
  userIds={id}&size=420x420&format=Png&type=FullBody` (publico). Va en
  `user.fullBody` del panel y del dossier JSON.
- **Inventario BAJO DEMANDA** (boton "escanear inventario" en Datos):
  `inventory.roblox.com/v2/users/{id}/inventory/{assetTypeId}`. El endpoint
  es Experimental y la doc no publica el enum de tipos: se sondean los
  buckets clasicos (1/2/3/8/10), el nombre REAL sale de los items que la
  propia API devuelve y ante 403 (privacidad) se reporta "privado" sin
  reintentar. No se consulta al abrir el panel (cero requests extra).
- **Confirmado sin auth vs con sesion** (probado con una cuenta real):
  sin auth OK → users/v1, username-history, usernames/users, counts,
  groups/v2 roles, games/v2, thumbnails (avatar + grupos), presence POST.
  403 sin auth (en el navegador salen con la sesion logueada): lista de
  amigos y badges. Inventario: solo si el objetivo lo expone publico.

> **Base arquitectonica (v1.3): [`nrmu9/ReBTRoblox`](https://github.com/nrmu9/ReBTRoblox)**,
> el revival mantenido del BTRoblox clasico (AntiBoomz), cuyo codigo fuente se
> reviso para extraer sus patrones vigentes: capa `dom/` con watchers que
> sobreviven a los re-render de React, tabla de rutas `runtime/pages.json`,
> endpoints por servicio con `parse` validado (api/check) y exclusiones de
> paginas publicitarias en el manifest. Del BTRoblox clasico solo se toman las
> IDEAS de funciones que siguen faltando; todos los selectores DOM y endpoints
> estan adaptados a la web ACTUAL de Roblox. No copia codigo de ninguno de los
> dos: usa unicamente APIs publicas de Roblox con la sesion del propio
> navegador y la API v4 publica de Bloxlink; respeta rate limits y terminos;
> herramienta de investigacion/moderacion, no de acoso.

## Novedades v1.9 (grafo de relaciones exportable)

- **Pestaña Red → "Amigos y medallas": dos botones nuevos, `grafo .json` y
  `grafo .md`** (idea portable de [`mateocallec/bloxfinder`](https://github.com/mateocallec/bloxfinder),
  licencia MIT): la extension ensambla UNA estructura de nodos/aristas con
  todo lo que ya tiene en disco — amigos publicos de 1 hop
  (`friends.roblox.com/v1`, cacheada), **cadena de alts completa con tipo y
  peso de evidencia** (motor WASM/JS), y marcas locales `tracked` /
  `watchlist` / `nota` por nodo — y la descarga en dos formatos:
  - `grafo_<id>.json` → `{schema: 'rdo.graph.v1', meta, nodes, edges}` para
    Graph Analysis / Juggl / cualquier herramienta de grafos.
  - `grafo_<id>.md` → Markdown con `[[wikilinks]]`: abrelo en Obsidian y
    activa la vista de grafo; cada enlace crea un nodo conectado.
  No se recorren "amigos de amigos" (una peticion por amigo sin senal
  nueva); el archivo de salida declara `friendsVisible: false` si la lista
  de amigos es privada.
- **Correspondencia con herramientas OSINT externas** (evaluacion honesta
  de la lista de referencias GitHub):
  - **Extrospect** (`johnnyzn/Extrospect`): audita extensiones de navegador
    (permisos, ofuscacion, exfiltracion). NO aplica a este proyecto: aqui no
    se analizan extensiones, se investigan cuentas Roblox/Discord.
  - **BloxFinder** → cubierto por el grafo exportable de esta version.
  - **roblox-pp-cli** (`investigate user`) → cubierto por el dossier
    exportable (txt/md/json) que ya agregaba todo el historial, alts,
    Bloxlink, grupos y Discord en una sola llamada.
  - **OathNet `discordToRoblox`** (requiere API key de terceros) → cubierto
    100% local: `Bloxlink.lookupDiscord` contra las guilds que tu configures
    (`api.blox.link/v4/public/.../discord-to-roblox/{id}`, endpoint publico
    sin key) desde la pestaña Discord → Conexiones; sin SDK externo ni
    credenciales.
- Archivos: nuevo `background/graph.js`; modificados `manifest.json`,
  `shared/constants.js`, `background/index.js`, `background/engine.js`
  (accion `exportGraph` + `getFriendsFull`), `content/panel.js`,
  `README.md`, `LEEME-INSTALACION.txt`.

## Novedades v1.8 (interfaz organizada + monocromo + iconos de grupos)

- **Panel reorganizado en pestanas (estilo BetterBlox)**: la nav numerada
  (Resumen / Alts · pivoteo / Historial 45d / Discord OSINT / Grupos /
  Red · encuentros / Datos · dossier) separa las secciones y SOLO se monta
  el DOM de la pestana activa (menos memoria). En modo web la nav pasa a
  barra lateral vertical, como la pagina de ajustes de BetterBlox; en
  compacto queda como tira de pestanas horizontal.
- **Tema monocromo tipo intelbyte.cc**: se elimina el verde fosforo del
  tema terminal. Negro #050506 con gradientes radiales sutiles, hairlines
  rgba(255,255,255,.1), labels monospace con tracking, botones pill que se
  invierten a blanco al hover, placa de riesgo monocroma con glow blanco
  y ambar #c9a15b SOLO para avisos/alertas. El popup de configuracion
  sigue el mismo estilo.
- **Iconos de los grupos de comunidades**: el engine consulta
  `thumbnails.roblox.com/v1/groups/icons` por lotes (cache 30 min) y el
  panel pinta el icono de cada grupo con su nombre enlazado, miembros,
  rol, owner y marca MARCADO; sin icono publico se muestra la inicial.
- **Correccion del falso "esta jugando" (privacidad)**: un sondeo viejo
  que decia EN JUEGO + evidencia de actividad publica reciente (badges o
  avistamiento) ahora se muestra como "ESTADO OCULTO (privacidad
  probable)" en lugar de "EN JUEGO (sin confirmacion)". Nuevo boton
  "sondear" en Estado y accion `presenceUser` para confirmar al instante.
- Archivos: modificados `manifest.json`, `shared/constants.js`,
  `background/engine.js`, `content/panel.js`, `content/panel.css`,
  `popup/popup.css`, `LEEME-INSTALACION.txt`.

## Novedades v1.7 (privacidad real + Snowflakes + pivoteo)

- **Estado (presencia) que no miente**: seccion nueva al inicio del panel. La
  API de presencia de Roblox devuelve Offline cuando el usuario OCULTA su
  estado en privacidad, aunque siga jugando; antes eso terminaba pintando
  "jugando" con datos viejos. Reglas nuevas: "EN JUEGO — CONFIRMADO" solo con
  sondeo fresco (<5 min); sondeo viejo -> "SIN CONFIRMACION EN VIVO";
  Offline + actividad publica reciente -> "ESTADO OCULTO (privacidad
  probable)" con la **actividad inferida por badges** (los badges publicos se
  siguen otorgando aunque la presencia este oculta). El dossier incluye la
  misma linea "Estado: ..." con la fuente del dato.
- **Decodificador de Discord Snowflakes (tecnica OSINT adaptada, cero red)**:
  boton "Decodificar" en la tarjeta Discord y accion `discordSnowflake`.
  Matematica pura con BigInt: `(id >> 22) + epoch de Discord` -> fecha de
  creacion EXACTA (al milisegundo) + worker/proceso/incremento. Corre en JS
  del propio content script (el WASM no aporta nada en un shift de bits).
- **Pivotear alias (Maigret local)**: seccion nueva que busca un termino en
  TODOS los indices que la extension ya acumulo en disco: grafo de alts,
  notas del moderador, vinculos y notas de Discord, tracking/watchlist y
  ultima presencia; con recursion 1-hop a los usernames historicos publicos
  de hasta 3 cuentas encontradas. Sin enumeracion de sitios externos.
- Archivos: NUEVO `background/pivot.js`; modificados `shared/constants.js`,
  `background/engine.js`, `background/discord_osint.js`,
  `background/dossier.js`, `background/index.js`, `content/panel.js`,
  `content/panel.css` y `manifest.json`.

## Novedades v1.5 (pestaña Discord OSINT)

Nueva tarjeta **"Discord (OSINT)"** dentro del panel Detective (tras Bloxlink),
con subvistas tipo visor OSINT estilo indica.blue. Archivos: NUEVO
`background/discord_osint.js`; modificados `shared/constants.js`,
`background/engine.js`, `background/dossier.js`, `background/index.js`,
`content/panel.js`, `content/panel.css` y `manifest.json`.

1. **Buscar y vincular Discord ID**: entrada de snowflake (16-21 digitos) +
   botones Buscar / Vincular / Quitar. El vinculo vive en
   `chrome.storage.local` (`rdo_discord_links`) y aparece en el Dossier
   (TXT/MD/JSON). **Senal de alt automatica**: si el mismo Discord ID se
   vincula a varias cuentas Roblox, se crea una arista `DISCORD` (peso 25)
   en el grafo de alts entre todas ellas.
2. **Subvista Perfil**: ID, usuario, @global, discriminador, bio, avatar,
   bot y fecha de creacion. La fecha se calcula SIEMPRE en local desde el
   snowflake (desplazamiento de 22 bits, con BigInt para no perder
   precision); si la fuente trae fecha propia se muestra ambas.
3. **Subvista Servidores**: cards con datos PUBLICOS de la API de
   invitaciones de Discord (`GET /api/v10/invites/{code}?with_counts=true`,
   sin autenticacion, documentada por Discord): nombre, invitacion/vanity,
   descripcion, canal, miembros/online y expiracion. Codigos invalidos,
   expirados, DM grupales o conteos ocultos muestran un aviso claro; nunca
   se intenta extraer datos no expuestos. Los codigos conocidos se guardan
   por Discord ID (`rdo_discord_invites`, max 12).
4. **Subvista Conexiones**: vinculo manual actual, otras cuentas Roblox que
   comparten el mismo Discord ID (con username resuelto) y mapeo Bloxlink
   `discord-to-roblox` por cada guild configurada en el popup.
5. **Subvista Reseñas**: resenas de una fuente externa SI el moderador
   configura su API (endpoint con `{id}`), mas notas locales por Discord ID
   (`rdo_discord_notes`, max 20, con fecha relativa).
6. **Conector configurable y cache**: `Config del conector` en la propia
   tarjeta guarda endpoint de perfil y de resenas (URL con `{id}`) y
   cabeceras opcionales (`Nombre: valor`, una por linea) en
   `rdo_discord_cfg`. Ejemplo publico verificado para Perfil:
   `https://japi.rest/discord/v1/user/{id}`. Cache TTL 30 min (perfil y
   resenas) y 15 min (invitaciones) via `Cache`; rate limit 350 ms/host
   via `RateQueue`.
7. **Limites estrictos (sin excepciones)**: NO self-bots, NO tokens de
   usuario de Discord, NO scraping de paginas internas, NO cookies:
   todas las peticiones salen del service worker con `credentials:'omit'`
   y van solo a la API publica de invitaciones (`discord.com`) o al
   conector que el propio moderador configuro. Sin fuente configurada, la
   pestaña sigue siendo util (fecha de creacion local + vinculo + notas).

**Fuentes y trazabilidad (referencias conceptuales)**: estructura de
conectores, cache y limites guiados por `awesome-osint`
(github.com/jbarnett/awesome-osint); patron de "un conector por fuente con
resultado found/not-found explicito" inspirado en `Maigret` y `Sherlock`
(busqueda de perfiles por identificador); base de UI/integracion
`nrmu9/ReBTRoblox`. Ninguno se copia: solo se adoptan sus pautas publicas.

**Nuevas acciones del engine (bloqueadas en Modo Normal, como el resto de
consultas OSINT)**: `discordLookup`, `discordLink`, `discordUnlink`,
`discordConnections`, `discordInvites`, `discordInviteAdd`,
`discordInviteRemove`, `discordReviews`, `discordSaveNote`; la configuracion
(`discordGetCfg` / `discordSetCfg`) queda disponible en ambos modos.

## Novedades v1.4 (capa nativa WASM + tema terminal)

1. **Módulos compilados a WebAssembly** con puente unico y fallback:
   - `native-wasm/rust-core` (Rust, `no_std`, cero dependencias, ~1.8 KB):
     cruce masivo de `groupId`/`ownerId` (interseccion de dos lotes ordenados),
     recorrido/cadenas del grafo de alts (BFS) y agregacion/filtrado de
     lotes del historial de 45 dias.
   - `native-wasm/cpp-math` (C++ freestanding, sin libc, ~2.6 KB): puntajes
     ponderados de riesgo EN LOTE, curvas de normalizacion, escalas de
     intensidad para variables CSS/UI y deteccion de anomalias (z-score con
     ventana deslizante; picos tras historia constante tambien se marcan).
   - `shared/bridge.js`: cargador central. Si el `.wasm` aun no esta
     compilado o falla al cargar, cada metodo ejecuta la MISMA matematica en
     JavaScript: el resultado nunca cambia segun el motor.
2. **Tema oscuro tipo terminal** en Modo Detective (clase `.rdo-terminal` en
   el modal): monospace, verde fosforo, scanlines y cursor parpadeante; las
   animaciones de botones y celdas usan solo `transform` y `opacity`.
   En Modo Normal el modal conserva el tema neutral.
3. **Grid 4x4 completo**: barra de acciones con **Conectar Alt** (vinculo
   bidireccional persistente con nota) y **Copiar Dossier** (resumen
   estructurado al portapapeles, listo para reportes/Discord) + grid de
   identidad (Username, @DisplayName, UserID, antiguedad) e insignia del
   motor nativo (`rust:WASM cpp:WASM` / `JS`).
4. **Heuristica de anomalias**: gaps entre cambios de nombre analizados con
   z-score en lote (cpp-math); pico brusco = nueva senal `anomaly` (peso
   ajustable, por defecto 15).
5. **Riesgo en lote nativo**: `Risk.evaluate` delega la suma ponderada y la
   contribucion por senal a `cpp_math.wasm` via `Bridge.riskBatch`; el cruce
   de listas se hace UNA vez por lote (`Lists.crossFlaggedGroups/Owners`)
   en rust-core, en vez de un `isGroupFlagged` por grupo.

## Novedades v1.3 (base ReBTRoblox)

1. **Capa DOM robusta** (`content/dom.js`, adaptada de `src/dom/query.ts` +
   `src/dom/watch/` del revival): helpers `find/req/findAll/closestTo` con
   `scopeSelector` y un motor `watch(sel, fn, {signal})` con MutationObserver
   + AbortSignal: nada de selectores usados una sola vez que se rompen con
   cada re-render de React.
2. **Enrutado de paginas** (`content/pages.js`, adaptado de
   `src/runtime/pages.json`): tabla de rutas vigentes, incluida la pagina real
   de cuentas baneadas `/banned-users/(\d+)/profile` (clave para OSINT),
   `/users/(\d+)/profile`, amigos/inventario propios y la variante legada
   `?username=`. La navegacion SPA se re-resuelve sin recargar.
3. **Endpoints actuales con parse validado** (adaptado de
   `src/api/endpoints/profiles.ts` + `src/api/check.ts`, URLs verificadas en
   el codigo fuente del revival):
   - `POST apis.roblox.com/profile-insights-api/v1/multiProfileInsights`
     (rankingStrategy `profile_info_boost`): fecha de CREACION de la cuenta y
     universo donde juegan juntos.
   - `POST apis.roblox.com/profile-platform-api/v1/profiles/get`
     (componente `About`): joinDateTime e historial de nombres del perfil.
   - `RBXCheck` (isRecord/isId/listOf/protoTime) valida cada respuesta: una
     forma inesperada devuelve null, nunca rompe el panel.
4. **Nueva senal de riesgo `accountAge`** (peso ajustable, por defecto 10):
   cuenta de menos de 90 dias = senal clasica de alt/re-registro
   (peso completo bajo 30 dias, mitad entre 30 y 90).
5. **Exclusiones del manifest** copiadas del revival (`userads` /
   `user-sponsorship`) y bloque "Cuenta" nuevo en el panel.

## Novedades v1.2

1. **Un solo paquete**: todo vive en esta carpeta y se empaqueta en un unico
   `rblx-detective-osint.zip`.
2. **Interfaz flotante integrada en Roblox**: boton discreto en la esquina que
   abre un **mini-panel/modal propio**, separado del contenido de la pagina.
3. **Selector de modo en tiempo real**: interruptor **Normal <-> Detective
   OSINT** dentro del modal; estado en `chrome.storage.local` bajo la clave
   exacta `extensionMode` (`"normal"` | `"osint"`); reaccion al instante sin
   F5 (via `chrome.storage.onChanged`).
4. **Optimizacion de memoria (4 GB RAM)**: en **Modo Normal** el service worker
   cancela la alarma de presencia (cero despertares) y rechaza las acciones
   OSINT; al volver a OSINT se recrea la alarma con sondeo inmediato.

## Arquitectura en capas (que hace cada lenguaje)

| Capa | Tecnologia | Responsabilidad exacta |
|------|-----------|------------------------|
| UI, DOM y red | **JavaScript** | Inyeccion del FAB/modal, watchers DOM, routing SPA, cliente Roblox (CSRF, rate limit, cache), storage, alarmas, mensajeria |
| Estilos y animaciones | **CSS** | Tema neutral + tema terminal, hover/active de botones y celdas con `transform`/`opacity`, scanlines, glow del riesgo (variable `--rdo-glow`) |
| Computo puro estructural | **Rust -> rust_core.wasm** | `cross_ids` (cruce masivo de groupId/ownerId), `graph_chain` (BFS de cadenas de alts), `hist_aggregate`/`hist_filter` (lotes 45d) |
| Computo numerico en lote | **C++ -> cpp_math.wasm** | `risk_batch` (score ponderado + contribucion por senal), `normalize_batch`, `intensity` (curvas para variables CSS/UI), `anomaly_z` (anomalias) |

El DOM y las animaciones NUNCA pasan por Rust/C++: los modulos nativos solo
devuelven numeros; JS los aplica a la UI (el glow del riesgo, por ejemplo,
usa `Bridge.intensity(risk/100, 1)` calculado por cpp-math).

## Arbol de carpetas

```
rblx-detective-osint/
├── manifest.json               # MV3: permisos, hosts, content scripts
├── shared/
│   ├── constants.js            # RDO: modos, pesos, tipos de arista, claves
│   ├── storage.js              # Wrapper de chrome.storage.local
│   └── bridge.js               # PUENTE WASM: carga rust/cpp + fallback JS
├── background/                 # Service worker (MV3)
│   ├── index.js                # importScripts, router, alarmas por modo
│   ├── engine.js               # Data Hub: API Roblox + CSRF + getPanelData
│   ├── queue.js                # Rate limit por host (429/503 backoff)
│   ├── cache.js                # Cache TTL (memoria + disco)
│   ├── history.js              # Historial 45d + encuentros + aggregate45
│   ├── alts.js                 # Grafo de alts (BFS via Bridge)
│   ├── lists.js                # Listas remotas/local + cruce masivo
│   ├── bloxlink.js             # API v4 publica de Bloxlink
│   ├── baseline.js             # Linea base + alertas de diferencia
│   ├── risk.js                 # Riesgo: senales x pesos (lote cpp-math)
│   └── dossier.js              # Dossier txt/md/json + Copiar
├── content/                    # Content scripts en roblox.com
│   ├── dom.js                  # Watchers ReBTRoblox (MutationObserver)
│   ├── pages.js                # Routing SPA + /banned-users/
│   ├── detective.js            # Puente de mensajes + avistamientos DOM
│   ├── panel.js                # Panel OSINT: identidad, Grid 4x4, dossier
│   ├── ui.js                   # FAB + modal + interruptor de modo
│   └── panel.css               # Temas: neutral + terminal (OSINT)
├── popup/                      # Popup: pesos, listas, guilds, snapshots
├── native-wasm/
│   ├── rust-core/              # Rust no_std -> rust_core.wasm (COMPILADO)
│   │   ├── src/lib.rs
│   │   ├── Cargo.toml
│   │   ├── build.sh
│   │   └── rust_core.wasm
│   └── cpp-math/               # C++ freestanding -> cpp_math.wasm (COMPILADO)
│       ├── mathcore.cpp
│       ├── build.sh
│       └── cpp_math.wasm
└── icons/                      # 16/48/128
```

Ambos `.wasm` ya vienen compilados y validados (ABI v1, pruebas con
resultados identicos al fallback JS). Para recompilar:

```bash
# Rust (requiere rustup target add wasm32-unknown-unknown)
bash native-wasm/rust-core/build.sh
# C++ (requiere clang con target wasm o el clang de wasi-sdk)
bash native-wasm/cpp-math/build.sh
# Con wasi-sdk:
WASI_CLANG=/ruta/wasi-sdk-25.0/bin/clang bash native-wasm/cpp-math/build.sh
```

Sin los `.wasm` la extension funciona IGUAL: bridge.js degrada cada metodo
a JavaScript con la misma matematica.

## Flujo de datos paso a paso

1. El usuario abre `/users/{userId}/profile` (o `/banned-users/...`) y pulsa
   el **FAB** flotante. El interruptor del modal escribe `extensionMode`;
   si esta en **Normal** el cuerpo del modal muestra solo el aviso (el SW
   esta en reposo) y ahi termina.
2. En **Detective OSINT**, `detective.js` resuelve el userId (tabla de rutas
   de `pages.js`, fallback `?username=`) y `panel.js` pide `getPanelData`.
3. `engine.js` agrega en paralelo: usuario, miniatura, grupos, historial de
   nombres (API + componente About + insights), amigos, medallas, linea base.
4. **Cruce masivo**: los groupId del objetivo se cruzan contra las listas
   marcadas con `rust_core.wasm` (una lectura de listas, una interseccion);
   los ownerId de sus grupos se cruzan igual. Los grupos marcados piden
   meta cacheada para correlacionar owners con `Alts.setOwners`.
5. **Grafo de alts**: `Alts.chain()` recorre el grafo con `rust_core.wasm`
   (BFS del componente conexo); las aristas SESSION_SWITCH/COPRESENCE/etc
   aportan la evidencia de la cadena A-B-C.
6. **Historial 45d**: `History.get45` resuelve nombres de lugares con cache;
   `History.aggregate45` agrupa el lote completo en rust-core (unicos,
   avistamientos, top) y alimenta el Grid 4x4 con iconos.
7. **Riesgo**: `Risk.evaluate` arma el lote senal x peso y llama a
   `cpp_math.wasm` (`risk_batch`): total recortado a 0-100, contribucion por
   senal y, si hay serie de nombres, `anomaly_z` para la senal anomalia.
   La intensidad del glow de la placa sale de `Bridge.intensity`.
8. **Panel**: render del Grid 4x4 (identidad, riesgo, alts, historial con
   fuente `Caché 45d`/`Presencia`, encuentros, Bloxlink, grupos marcados,
   nota). **Conectar Alt** crea el vinculo bidireccional persistente con
   nota; **Copiar Dossier** copia el dossier de texto al portapapeles;
   TXT/MD/JSON descargan el dossier completo via `chrome.downloads`.
9. **Snapshot**: `exportSnapshot/importSnapshot` fusionan `.json` entre
   moderadores (historial por placeId, aristas dedupe, pesos merge) sin
   depender de servidores pagos.

## Instalacion (modo desarrollador)

1. Descarga y descomprime `rblx-detective-osint.zip`.
2. Abre `chrome://extensions` (o `edge://extensions`).
3. Activa **Modo de desarrollador** (arriba a la derecha).
4. **Cargar descomprimida** y selecciona la carpeta.
5. Inicia sesion en `www.roblox.com` (la presencia y el CSRF usan tu sesion).
6. Veras el **boton flotante** abajo a la derecha; pulsa para abrir el modal.
   - Modo por defecto en instalacion limpia: **Detective OSINT**
     (si venias de v1 con el detective apagado, se migra a Normal).
7. Abre el perfil de un usuario y pulsa el boton: el panel de investigacion
   aparece dentro del modal.

## Mapa de archivos (orden de construccion)

| # | TMPFILE | Capa de la arquitectura |
|---|---------|--------------------------|
| 1 | `manifest.json` | Registro MV3: permisos, host_permissions, content scripts |
| 2 | `shared/constants.js` | Constantes compartidas: modos, ventanas de tiempo, pesos, tipos de arista, claves de storage |
| 3 | `shared/storage.js` | Wrapper de `chrome.storage.local` (capa cian) |
| 4 | `background/queue.js` | **API Rate Limit Queue**: serializa por host, backoff en 429/503 |
| 5 | `background/cache.js` | **Local Cache** con TTL (memoria + disco, poda diaria) |
| 6 | `background/engine.js` | **Data Hub**: cliente Roblox con CSRF, watchlist, sondeo, agregador `getPanelData`, router de mensajes, puerta de modo |
| 7 | `background/history.js` | **45-Day Game History Tracker** + registro de encuentros |
| 8 | `background/alts.js` | **Grafo de alts**: aristas con peso/tipo/evidencia, cadenas A-B-C, deteccion de cambio de sesion (~60 s) |
| 9 | `background/lists.js` | **Listas remotas versionadas** (GitHub) + listas locales |
| 10 | `background/bloxlink.js` | **Bloxlink** via API v4 publica (roblox-to-discord) |
| 11 | `background/risk.js` | Motor de riesgo: senales x pesos ajustables -> score 0-100 |
| 12 | `background/baseline.js` | **Linea base** del objetivo + alertas de diferencia |
| 13 | `background/dossier.js` | **Dossier exportable** (Discord md/txt + JSON + Copiar) via `chrome.downloads` |
| 14 | `background/index.js` | Service worker: router de mensajes, alarmas condicionales por modo, migracion, carga WASM |
| 15 | `shared/bridge.js` | **Puente WASM**: carga rust_core/cpp_math con validacion ABI v1 + fallback JS identico |
| 16 | `content/dom.js` | **Capa DOM (base ReBTRoblox)**: scopeSelector, find/findAll, watch/waitFor/observe con AbortSignal |
| 17 | `content/pages.js` | **Enrutado de paginas (base ReBTRoblox)**: rutas vigentes incl. `/banned-users/`, navegacion SPA |
| 18 | `content/detective.js` | Inyeccion: puente de mensajes, userId via Pages, avistamientos DOM (solo OSINT) |
| 19 | `content/panel.js` | **Panel OSINT**: identidad, acciones, riesgo, cadena de alts, Grid 4x4 45d, encuentros, Bloxlink, nota, dossier |
| 20 | `content/ui.js` | **Shell flotante**: FAB + modal propio + interruptor de modo en caliente + tema terminal |
| 21 | `content/panel.css` | Temas: neutral (Normal) + terminal verde fosforo (Detective) |
| 22 | `popup/popup.*` | Popup: modo, pesos, listas, guilds Bloxlink, snapshots |
| 23 | `native-wasm/rust-core/` | **Rust no_std -> wasm**: lib.rs (cross_ids, graph_chain, hist_aggregate, hist_filter) + build.sh + .wasm compilado |
| 24 | `native-wasm/cpp-math/` | **C++ freestanding -> wasm**: mathcore.cpp (risk_batch, normalize, intensity, anomaly_z) + build.sh + .wasm compilado |
| 25 | `icons/` | Iconos 16/48/128 generados |

## Los 4 ejes de la arquitectura

1. **Grafo de alts con evidencia** (`background/alts.js`): nodos = userId,
   aristas = `{a, b, type, weight, evidence[], ts, hits}` con tipos
   `SESSION_SWITCH (~60 s)` / `COPRESENCE` / `BLOXLINK` / `GROUP_OWNER` /
   `MANUAL` / `SHARED_SMALL_GUILD` / `BADGE_OVERLAP`. `Alts.chain()` devuelve la
   cadena completa A-B-C por componentes conexas; el panel la muestra y el
   riesgo la pondera.
2. **Historial 45 dias + co-presencia** (`background/history.js`): el Grid 4x4
   conserva nombre resuelto, fecha y fuente (`Presencia` / `Caché 45d` /
   `Servidor` / `DOM`); aunque presence diga "Hidden", se muestra el nombre del
   registro previo. Los encuentros (mismo servidor/ventana) detectan la
   reaparicion de cuentas recien baneadas.
3. **Listas versionadas + pesos ajustables** (`background/lists.js`): JSON
   remoto con `version`/`updatedAt`/`flaggedGroups`/`flaggedOwners` + lista
   local del equipo; cada senal tiene peso 0-100 editable en el popup para
   reducir falsos positivos.
4. **Dossiers y snapshots** (`background/dossier.js`, `Engine.snapshot*`):
   exportacion md/txt/json por usuario y fusion idempotente de snapshots
   `.json` entre moderadores (historial por placeId, aristas deduplicadas).

## Como funciona el selector de modo

- **Clave de storage**: `extensionMode` en `chrome.storage.local` (top-level,
  fuera de `rdo_cfg`). Valores: `"normal"` | `"osint"`.
- **Desde la pagina**: el interruptor del modal (o el popup) escribe la clave;
  todas las pestañas lo reciben por `chrome.storage.onChanged` y el modal
  cambia de vista al instante, sin F5.
- **Service worker**:
  - `extensionMode = "osint"` -> crea la alarma `rdo_presence` (1 min) y lanza
    `Engine.pollAll()` inmediatamente.
  - `extensionMode = "normal"` -> cancela la alarma; `Engine.handle()` rechaza
    las acciones OSINT (`getPanelData`, `scanPlace`, `addAltEdge`, dossiers...)
    con un mensaje claro. La configuracion (listas, pesos, snapshots) sigue
    accesible desde el popup.

## Formato del JSON remoto (listas versionadas)

```json
{
  "version": 7,
  "updatedAt": "2026-12-13",
  "flaggedGroups": [1234567, 7654321],
  "flaggedOwners": [42, 1337]
}
```

Sirvelo desde `raw.githubusercontent.com` y pon la URL en el popup. La lista
local del equipo se importa igual (`.json`) y se fusiona con la remota.

## Limitaciones conocidas (honestas)

- La presencia requiere sesion iniciada en Roblox y respeta rate limits; sin
  sesion, el panel funciona con el historial DOM/local.
- El escaneo de servidores usa el endpoint heredado
  `getgameinstancesjson`: si Roblox lo retira, degrada sin romper el resto.
- Bloxlink necesita guild IDs configurados en el popup (API v4 publica).
- El cambio de sesion ~60 s es evidencia estadistica, no prueba: se deben
  cruzar las senales (manual, Bloxlink, grupos) antes de actuar.
- `url.createObjectURL` no existe en service workers MV3: los dossiers se
  descargan via data URL y `chrome.downloads`.
