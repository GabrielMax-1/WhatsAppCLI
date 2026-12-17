# API del CLI

Uso: `node main.js <comando> [argumentos]` o, compilado, `wa4ai.exe` (Windows) / `./wa4ai-linux-x64` (Linux) con los mismos comandos y opciones.

Sin argumentos muestra la ayuda.

## Ejecutables (wa4ai)

Un solo archivo que no necesita Node instalado.

| Sistema | Compilar (desde esta carpeta) | Resultado |
|---|---|---|
| Windows x64 | `npm run build` (en Windows) | `wa4ai.exe` (~100 MB) |
| Linux x86_64 (Ubuntu 22.04+, p. ej. 24.04) | `npm run build:linux` (desde Windows o Linux) | `wa4ai-linux-x64` (~47 MB) y `wa4ai-linux-x64.tar.gz` |

En Linux:

```bash
tar -xzf wa4ai-linux-x64.tar.gz      # o copia wa4ai-linux-x64 y haz: chmod +x wa4ai-linux-x64
./wa4ai-linux-x64 login /tmp/qr.png
```

- Se pueden ejecutar desde cualquier carpeta: la sesión y los datos viven en `auth/`, **junto al ejecutable**. En esta carpeta, `wa4ai.exe` comparte la sesión con `node main.js`. Si mueves el ejecutable, mueve también `auth/` o vuelve a hacer `login`.
- La primera vez que se ejecuta cada versión se extrae a una caché: `%LOCALAPPDATA%\wa4ai\` en Windows (unos 10 MB) y `~/.cache/wa4ai/` en Linux (unos 130 MB, incluye Node). Se puede borrar cuando quieras; las versiones viejas no se borran solas.
- La primera compilación para Linux descarga Node para Linux de nodejs.org (verificado con su checksum) y lo guarda en `build-cache/`.
- Hay que recompilar tras cambiar el código.
- Para agentes de IA hay una Skill lista en `skill/wa4ai/SKILL.md`.

## Comandos

| Comando | Qué hace |
|---|---|
| `status` | dice si hay una cuenta vinculada |
| `login <ruta.png>` | vincula la cuenta; guarda el QR temporal en esa ruta |
| `logout` | cierra la sesión y borra las credenciales |
| `sync` | descarga el historial de mensajes, contactos y grupos |
| `send <chat> [texto] [--archivo ruta]` | envía un mensaje y/o adjuntos |
| `contacts [texto] [--todos] [--json]` | lista tus contactos guardados o los busca por nombre/número (sin conexión) |
| `contacts sync` | descarga la agenda y los grupos de WhatsApp |
| `contacts import <archivo.vcf>` | añade nombres desde un archivo de la agenda (opcional) |
| `groups [texto] [--json]` | lista grupos o los busca por nombre |
| `search <texto> [--todos] [--json]` | busca en contactos y grupos a la vez |
| `messages <contacto\|grupo> [opciones]` | lee los mensajes de un chat |
| `chats [-n 20] [--json]` | chats recientes con su último mensaje y cuántos sin leer (sin conexión) |
| `unread [--marcar] [--json]` | todos los mensajes sin leer, agrupados por chat |
| `prefix <prefijo> [...]` | tus mensajes nuevos que empiezan con un prefijo (para una IA) |
| `msg <acción> <chat> ...` | responde, reacciona, edita, borra, fija, destaca o reenvía un mensaje |
| `chat <acción> <chat>` | archiva, silencia, fija, marca leído/no leído o borra un chat entero |
| `group <acción> <grupo> ...` | administra grupos: crear, miembros, ajustes, enlace, salir |
| `listen` | imprime los mensajes entrantes hasta Ctrl+C |

## status

```bash
node main.js status
# Sesión iniciada: 5215512345678@s.whatsapp.net
# Sin sesión
# Sincronizando historial...   (segunda línea, solo justo después de un login)
```

## login

```bash
node main.js login C:\temp\qr.png
# Escanea el QR: C:\temp\qr.png
# Vigencia: 60 seg
```

El comando termina enseguida; el escaneo se espera en segundo plano.

1. Abre la imagen en la ruta indicada.
2. En el teléfono: **WhatsApp → Dispositivos vinculados → Vincular un dispositivo** y escanéala antes de 60 seg.
3. Comprueba con `status`. La imagen se borra sola al vincular o al vencer.
4. **No uses otros comandos hasta que termine la sincronización** (hasta ~10 min; `status` muestra `Sincronizando historial...` mientras dure). En ese tiempo se descargan tus contactos y grupos, y WhatsApp envía el historial de mensajes. Usar otro comando a la vez la interrumpe.

Después del `login`, ejecuta `sync` (y repítelo hasta que diga `0 nuevos`) para bajar el historial completo.

Si había una sesión dañada o a medias, `login` la descarta y empieza de cero.

- Si el QR vence, vuelve a ejecutar `login`.
- Si ya hay sesión, muestra la misma salida que `status`.
- Sin ruta falla: `Uso: login <ruta.png> ...`.

## sync

```bash
node main.js sync
# Mensajes guardados: 44856 (4389 nuevos)
```

Tras vincular, el teléfono envía el historial completo **en lotes, y solo mientras el programa está conectado**. `sync` se queda conectado hasta que dejan de llegar (2 min sin lotes nuevos; máximo 30 min) y también refresca contactos y grupos.

- La primera vez puede tardar varios minutos y necesitar varias ejecuciones: repítelo hasta que diga `(0 nuevos)`.
- Necesita el teléfono con internet. No uses otros comandos mientras corre.
- Para un chat concreto, `messages <contacto> --historial` pide los mensajes anteriores directamente.

## logout

```bash
node main.js logout
# Sesión cerrada
```

Desvincula el dispositivo y borra las credenciales locales.

## send

```bash
node main.js send sara "hola, ¿qué tal?"                 # por nombre
node main.js send "Sara Lider" "hola"                     # nombres con espacios, entre comillas
node main.js send 573052993627 "hola"                     # por número
node main.js send 573052993627@s.whatsapp.net "hola"      # por JID
node main.js send "Polirobots Developers" "hola"           # grupo por nombre
node main.js send 120363000000000000@g.us "hola"          # grupo por id
```

- Contacto: el primer argumento; el resto es el mensaje. Se busca por nombre en tus contactos (`contacts sync` los descarga). Si varios coinciden, falla y los lista: usa un nombre más específico o el número.
### Adjuntos

```bash
node main.js send sara "mira esto" --archivo C:\fotos\playa.jpg      # imagen con pie de foto
node main.js send sara --archivo informe.pdf                          # documento
node main.js send sara --archivo a.jpg --archivo b.jpg "dos fotos"    # varios; el texto va en el primero
node main.js send sara --archivo audio.ogg                            # nota de voz
node main.js send sara --archivo foto.jpg --documento                 # forzar como documento (sin comprimir)
node main.js send sara --archivo foto.jpg --una-vez                   # se ve una sola vez
```

| Archivo | Se envía como |
|---|---|
| `.jpg .jpeg .png .webp` | imagen (el texto es el pie de foto) |
| `.mp4 .mov .3gp` | video (el texto es el pie de foto) |
| `.ogg .opus` | nota de voz |
| `.mp3 .m4a .aac .wav` | audio |
| cualquier otro (`.pdf`, `.docx`, `.zip`...) o con `--documento` | documento con su nombre |

- `--una-vez` sirve para imagen, video y audio; no se combina con `--documento`.
- El texto de un audio va como mensaje aparte (los audios no llevan pie de foto).
- Si el texto empieza con `-`, ponlo después de `--`: `send sara -- -hola`.
- Si el archivo no existe, falla antes de conectarse.
- No se generan miniaturas (haría falta instalar `sharp` o `ffmpeg`): los mensajes se envían igual, solo sin vista previa.

### Destino y confirmación

- Número: con código de país; acepta `+`, espacios y guiones.
- Grupo: por nombre o por id (sácalo con `groups`).
- Si un nombre coincide con un contacto y un grupo a la vez, falla y lista ambos.
- Si el número no tiene WhatsApp: `Ese número no está en WhatsApp`; salida 1.
- Imprime `Enviado` solo cuando el servidor de WhatsApp confirma la recepción (hasta 15 seg); si no, `Sin confirmación del servidor...` y salida 1.
- Necesita sesión.

## contacts, groups y search

```bash
node main.js contacts            # tus contactos guardados
node main.js contacts --todos    # también quienes no tienes guardados
node main.js contacts cami       # buscar
node main.js groups              # todos los grupos
node main.js groups robotica     # buscar grupos
node main.js search panas        # contactos y grupos
node main.js search cami --json  # salida para programas
```

Salida (separada por tabuladores): `tipo`, `nombre`, `número` (contactos) o `id` (grupos).

```
contacto    Camilo               573001234567
grupo       🏓Los panas🥊        120363313754430544@g.us
```

**Cómo busca**
- No tiene que ser exacto: basta con que cada palabra aparezca en el nombre, el número o el id.
- Ignora mayúsculas y acentos (`robotica` encuentra `ROBÓTICA`).
- Primero salen los que empiezan con lo buscado, luego los que lo contienen.
- Sin coincidencias: `Sin coincidencias`.

**Con `--json`** devuelve una lista de objetos `{ tipo, nombre, publico, numero, id }`. `publico` es el nombre que el propio contacto se puso; `numero` es `null` si no se conoce.

**Qué hay que saber**
- `groups` y `search` se conectan para traer los grupos actuales (tardan unos segundos y necesitan sesión). `contacts` funciona sin conexión.
- Por defecto solo salen los **contactos que tienes guardados** en tu agenda de WhatsApp (se descargan al vincular, con `contacts sync` y en cada `search`).
- `--todos` añade también a quienes **no tienes guardados** y el programa conoce: miembros de tus grupos y gente que te escribió. Salen con su número, o con el nombre que ellos mismos se pusieron, o como `(sin nombre)`.
- `send` y `messages` encuentran a cualquiera de esos aunque no aparezcan en la lista normal, por número o JID.
- Contactos de tu agenda que no usan WhatsApp no aparecen (WhatsApp no los envía). Para esos existe `contacts import`.
- Si de un contacto solo se conoce un identificador interno (`...@lid`), en vez del número aparece ese identificador.
- La lista se guarda dentro de `auth/`; `logout` la borra.

### contacts sync

```bash
node main.js contacts sync
# Contactos: 102 con nombre
```

Descarga de nuevo la agenda y los grupos. Úsalo si agregaste contactos en el teléfono. Necesita sesión.

### contacts import (opcional)

```bash
node main.js contacts import C:\temp\contactos.vcf
# Importados: 312 números
```

Carga los nombres y números de un archivo **vCard (.vcf)**. Necesita sesión.

1. Expórtalo desde el teléfono: **Contactos → Ajustes → Exportar** (Android), o desde [Google Contactos](https://contacts.google.com) → **Exportar → vCard**.
2. Ejecuta el comando con la ruta del archivo.

- Números con `+` o `00` se toman tal cual. Números de 10 dígitos sin código de país reciben el de tu propia cuenta.
- Si un contacto ya existía (por un grupo), se le agrega el nombre. Puedes importar de nuevo cuando quieras.
- Cada contacto con varios teléfonos aparece una vez por número.

## messages

```bash
node main.js messages sara                       # últimos 20 mensajes con Sara
node main.js messages 573052993627 -n 50         # por número; últimos 50
node main.js messages 573052993627@s.whatsapp.net  # por JID (también sirve el @lid)
node main.js messages sara -n 0                  # todos los guardados
node main.js messages sara --no-leidos           # solo los que no has leído
node main.js messages sara --no-leidos --unread  # verlos sin marcarlos como leídos
node main.js messages sara --mios                # solo los que enviaste tú
node main.js messages sara --suyos               # solo los de ella
node main.js messages sara --fecha 2026-12-15    # de un día
node main.js messages sara --desde 2026-12-01 --hasta 2026-12-15
node main.js messages sara --buscar "reunión"    # por contenido
node main.js messages sara --json                # salida para programas
node main.js messages "Polirobots Developers"    # un grupo, por nombre (o por id ...@g.us)
node main.js messages robotica --de sara         # en un grupo, solo lo que escribió Sara
```

Salida: `fecha  quién: texto`, del más viejo al más nuevo.

```
2026-12-15 22:52  yo: prueba mensajes 1
2026-12-15 22:53  Sara: ¡recibido!
```

**Opciones** (se pueden combinar)

| Opción | Qué hace |
|---|---|
| `-n <N>` | últimos N mensajes, después de aplicar los demás filtros (por defecto 20; `0` = todos) |
| `--no-leidos` | solo los recibidos que aún no has leído con este programa |
| `--unread` | **no** marcar como leídos los mensajes que se muestran |
| `--mios` / `--suyos` | solo los tuyos / solo los de la otra persona (en grupos: de todos menos tú) |
| `--de <persona>` | solo grupos: lo que escribió esa persona (nombre, número o JID) |
| `--fecha AAAA-MM-DD` | solo ese día |
| `--desde`, `--hasta AAAA-MM-DD` | rango de fechas (incluye ambos días) |
| `--buscar <texto>` | mensajes que contengan todas las palabras; ignora mayúsculas y acentos |
| `--solo-adjuntos` | solo mensajes con imagen, video, audio, documento o sticker |
| `--ids` | antepone a cada línea su id corto (para usar con `msg --id`) |
| `--descargar <carpeta>` | descarga los adjuntos que se muestran a esa carpeta (ver abajo) |
| `--historial` | antes de mostrar, pide al teléfono mensajes anteriores de ese chat (hasta N, o 1000 con `-n 0`) |
| `--json` | lista de `{ id, fecha, de, texto, leido }` |

**Descargar adjuntos**

```bash
node main.js messages sara --solo-adjuntos --descargar C:\descargas
# 2026-12-15 23:45  Sara: [imagen] la playa
#                    -> C:\descargas\202612152345_3EB0F0C5D4413627880A40.jpg
```

- Los archivos se guardan como `fecha_nombre`; los documentos conservan su nombre.
- En `--json` cada mensaje trae `adjunto` (el tipo) y `archivo` (la ruta, si se descargó).
- Solo se pueden descargar adjuntos de mensajes guardados **desde esta versión**; el historial que se descargó antes con `sync` no guardó los datos para bajarlos y solo muestra `[imagen]`, `[documento] nombre`... Para esos, vuelve a vincular y `sync`.
- Necesita conexión. Si WhatsApp ya borró el archivo de sus servidores, le pide al teléfono que lo vuelva a subir; si no puede, ese adjunto se omite con un aviso y los demás se descargan.

**Marcar como leído**
- Sin `--unread`, los mensajes recibidos que se muestran y estaban sin leer se marcan como leídos: la otra persona verá los dos checks azules.
- Con `--unread` no se envía nada ni se marca nada.
- "Sin leer" significa que aún no los has leído con este programa; no refleja lo que viste en el teléfono.

**Chat:** un solo contacto o grupo, por nombre, número (con o sin `+`) o JID (`...@s.whatsapp.net`, `...@lid`, `...@g.us`). Primero busca en tu agenda y tus grupos; si no, entre quienes no tienes guardados. Si varios coinciden, falla y los lista: usa el número/id o un nombre más específico. Si no lo encuentra, ejecuta `contacts sync`.

En grupos, cada mensaje muestra quién lo escribió: el nombre de tu agenda, si no el que la persona se puso, si no su número.

**Qué mensajes hay**
- El programa guarda lo que llega mientras está conectado: mensajes nuevos, lo recibido mientras estuvo cerrado y el historial que envía el teléfono (`sync`).
- Al ejecutar `messages` se conecta y espera unos segundos a que lleguen los mensajes pendientes.
- Grupos: los mensajes de grupo se guardan desde ahora (antes el programa los descartaba). Para traer el historial de un grupo con `--historial` hace falta al menos un mensaje guardado de ese grupo.
- Si a un chat le faltan mensajes viejos, `--historial` se los pide al teléfono de a 50, partiendo del más antiguo guardado de ese chat. Necesita al menos un mensaje guardado de ese chat y el teléfono con internet.
- Los mensajes que no son de texto salen como `[imagen]`, `[audio]`, `[documento]`... con su pie de foto si lo tienen.
- Los mensajes se guardan en `auth/`; `logout` los borra.

## chats

```bash
node main.js chats            # los 20 chats más recientes
node main.js chats -n 0 --json
# 2026-12-16 00:16  Vexxs (grupo) [3]: [audio]
```

Lee lo guardado, sin conectarse. `[3]` = mensajes sin leer. Con `--json`: `chat` (id), `tipo`, `nombre`, `sinLeer`, `fecha`, `ultimo`.

## unread

Todos los mensajes sin leer de todos los chats, agrupados por chat (el más reciente primero).

```bash
node main.js unread
# Ana — 2 sin leer
#   2026-12-16 10:00  hola
#   2026-12-16 10:01  ¿estás?
# Familia (grupo) — 1 sin leer
#   2026-12-16 09:30  Pedro: buenos días
```

| Opción | Qué hace |
|---|---|
| `--marcar` | además los marca como leídos (doble check azul para quien los envió) |
| `--sin-grupos` | solo chats con personas |
| `--descargar <carpeta>` | descarga los adjuntos sin leer |
| `--json` | `[{ chat, tipo, nombre, mensajes: [{ id, fecha, de, texto, adjunto, archivo }] }]` |

Sin `--marcar` no marca nada: puedes llamarlo las veces que quieras.

Qué cuenta como sin leer:
- Lo que llega desde ahora (con el programa abierto o mientras estuvo cerrado) y aún no leíste.
- Lo que lees en el teléfono deja de contar la próxima vez que el programa se conecta.
- Al vincular (`login`), los chats que el teléfono tenía sin leer.
- Los mensajes que ya estaban guardados antes de esta versión cuentan como leídos; para traer el estado real del teléfono hay que volver a vincular.

## prefix

Para que una IA reciba órdenes tuyas por WhatsApp: escribes desde tu teléfono, en cualquier chat (lo normal: el chat contigo mismo), un mensaje que empiece con un prefijo, y `prefix` devuelve solo esos mensajes, **solo los que enviaste tú** y **solo los que no había entregado antes**.

```bash
# en el teléfono escribes:  ia: resume el chat con Ana
node main.js prefix ia:
# 2026-12-16 10:05  [Yo] resume el chat con Ana
node main.js prefix ia:
# Nada nuevo
```

| Opción | Qué hace |
|---|---|
| `--esperar <segundos>` | si no hay nada nuevo, se queda conectado hasta que llegue uno o pase ese tiempo |
| `--ver` | muestra los nuevos sin darlos por entregados |
| `--todos` | incluye los ya entregados (no cambia nada) |
| `--descargar <carpeta>` | descarga los adjuntos (el prefijo va en el pie de foto) |
| `--json` | `[{ id, fecha, chat, en, texto, adjunto, archivo }]`; `texto` va sin el prefijo |

- El prefijo no distingue mayúsculas ni acentos (`IA:` = `ia:` = `ía:`) y debe ir al inicio.
- Cada prefijo lleva su propia cuenta de entregados: `prefix ia:` y `prefix tarea:` son independientes.
- Usa un prefijo que no escribas por casualidad. La primera vez también devuelve los mensajes viejos que ya lo tenían.

## msg

Actúa sobre un mensaje ya guardado de un chat (persona o grupo).

```bash
node main.js msg <acción> <chat> [texto|emoji] <selector> [opciones]
```

**Selector** (obligatorio, solo uno): `--id <id>` (los primeros caracteres bastan; salen con `messages <chat> --ids`), `--ultimo`, `--ultimo-mio`, `--ultimo-suyo`.

| Acción | Ejemplo |
|---|---|
| responder (cita el mensaje) | `msg responder ana "va" --ultimo-suyo` |
| reaccionar | `msg reaccionar ana 👍 --id 3EB032E0` · quitar: `--quitar` |
| editar (solo tuyos) | `msg editar ana "texto nuevo" --ultimo-mio` |
| borrar para todos (solo tuyos, o cualquiera si eres admin) | `msg borrar ana --ultimo-mio` · solo para ti: `--para-mi` |
| fijar | `msg fijar ana --ultimo --por 7d` (`24h` por defecto, `7d`, `30d`) · desfijar: `--quitar` |
| destacar | `msg destacar ana --ultimo` · quitar: `--quitar` |
| reenviar | `msg reenviar ana --ultimo --a luis` |

Notas:
- Imprime `Hecho` al terminar. Si el servidor no confirma el envío avisa (`Sin confirmación del servidor`) y sale con 1; en fijar la confirmación puede no llegar aunque se aplique.
- Reenviar y responder solo conservan el texto del mensaje; reenviar no admite mensajes con adjuntos.
- WhatsApp limita el tiempo para editar y borrar para todos (unos minutos); pasado ese plazo la acción no tiene efecto.
- La lista local de `messages` no refleja ediciones ni borrados.

## chat

Actúa sobre un chat completo (persona o grupo). Necesita al menos un mensaje guardado de ese chat.

```bash
node main.js chat <acción> <chat> [opciones]
```

| Acción | Ejemplo |
|---|---|
| archivar | `chat archivar ana` · desarchivar: `--quitar` |
| silenciar | `chat silenciar ana --por 7d` (`8h` por defecto, `7d`) · quitar: `--quitar` |
| fijar (arriba de la lista) | `chat fijar ana` · desfijar: `--quitar` |
| leido / no-leido | `chat no-leido ana` · `chat leido ana` (marca el chat en tu teléfono) |
| borrar | `chat borrar ana --confirmar` (lo quita de tu lista; no borra para los demás) |

Imprime `Hecho` al terminar. No confirma que el teléfono lo haya aplicado; revisa la app si importa. `borrar` no se ha probado.
Para fijar un *mensaje* dentro del chat usa `msg fijar`.

## group

Administración de grupos. Casi todo exige ser **admin** del grupo; si no lo eres, sale `Error: ...` con salida 1. `<grupo>` es nombre o id; las personas, nombre o número.

| Acción | Ejemplo |
|---|---|
| crear | `group crear "Nombre" [personas...]` (imprime el id) |
| info | `group info <grupo>` (descripción, ajustes y miembros con su rol) |
| nombre / descripcion | `group nombre <grupo> Texto nuevo` |
| agregar / quitar | `group agregar <grupo> ana 5215512345678` (imprime ok/error por persona) |
| admin / quitar-admin | `group admin <grupo> ana` |
| modo | `group modo <grupo> solo-admins-escriben` · `todos-escriben` · `solo-admins-ajustes` · `todos-ajustes` |
| agregan | `group agregan <grupo> admins` o `todos` (quién puede añadir miembros) |
| enlace | `group enlace <grupo>` · invalidar el anterior y crear otro: `--revocar` |
| unirse | `group unirse <código o enlace>` |
| solicitudes | `group solicitudes <grupo>` · `--aprobar ana` / `--rechazar ana` (solo si el grupo exige aprobación) |
| efimeros | `group efimeros <grupo> off` · `24h` · `7d` · `90d` |
| salir | `group salir <grupo> --confirmar` |

Probado en un grupo creado solo con tu cuenta: crear, info, nombre, descripcion, modo, agregan, efimeros, enlace (con y sin `--revocar`), quitar y salir. Sin probar con otras personas: agregar, admin, quitar-admin, unirse y aprobar/rechazar solicitudes.

## listen

```bash
node main.js listen
# [Ana 5215512345678@s.whatsapp.net] hola
```

Solo muestra mensajes de texto recibidos. Si la conexión se cae, termina con error (no reconecta).

## Uso desde una IA

- Cada comando se conecta, hace su trabajo y termina; no hay servidor. Salida `0` = bien, `1` = error (el motivo va a stderr).
- Para leer datos usa `--json` (`contacts`, `groups`, `search`, `chats`, `messages`, `unread`, `prefix`); los avisos como "Sin resultados" van a stderr, así stdout siempre es JSON válido.
- No ejecutes dos comandos a la vez: comparten la sesión.
- Flujo típico de un asistente:
  1. `prefix ia: --esperar 300 --json` → recoge órdenes nuevas tuyas (en bucle).
  2. `chats --json` / `unread --json` → ve qué hay.
  3. `messages <chat> --ids --unread --json` → lee un chat sin marcarlo como leído.
  4. `send <chat> "texto"` / `msg responder <chat> "texto" --id <id>` → responde.

## Errores

| Situación | Resultado |
|---|---|
| Comando que necesita sesión y no hay | `No hay sesión. Ejecuta: node main.js login <ruta.png>`; salida 1 |
| Comando desconocido | muestra la ayuda; salida 1 |
| Sesión cerrada desde el teléfono | se borran las credenciales; haz `login` otra vez |

Código de salida: `0` si todo salió bien, `1` si hubo error.

## Aún no incluye

- Mensajes interactivos (botones, listas, encuestas).

## Servidor MCP

`mcp.js` expone el CLI como herramientas MCP (status, login, logout, sync, send, contacts, groups, search, messages, unread, prefix, chats, msg, chat, group), con los mismos nombres y opciones que el CLI. `login` devuelve el QR como imagen.

- HTTP: `MCP_TOKEN=<mínimo 24 caracteres> node mcp.js` → `http://127.0.0.1:3000/mcp` (`PORT`, `HOST`). Cada petición lleva `Authorization: Bearer <MCP_TOKEN>`. Quien tenga el token controla tu WhatsApp: ponlo detrás de HTTPS.
- Local por stdio: `node mcp.js --stdio`.
- Docker (Northflank u otro): `docker build -t wa4ai .`; puerto 3000, variable `MCP_TOKEN` y un volumen persistente montado en `/data` (ahí queda `auth/`). Una sola réplica: dos copias con la misma sesión se desconectan entre sí.
- Las llamadas se ejecutan de una en una; mientras corre `sync` (o la sincronización tras vincular) las demás responden que están ocupadas.
- Subir archivos sin base64: la herramienta `subir` (con el `nombre` que tendrá, con extensión) devuelve un enlace de un solo uso, válido 10 min. Se sube con `curl -T archivo <enlace>` o abriendo el enlace en el navegador y eligiendo el archivo (máx. 50 MB). Luego `send` con `adjuntos: [{nombre, archivo: "volante.png"}]` lo envía las veces que haga falta; `archivos` lista lo subido. **Los archivos se borran solos a las 24 h.** También hay `PUT /archivos/<nombre>` con el token Bearer (`GET /archivos` lista, `DELETE /archivos/<nombre>` borra). Se guardan en `/data/archivos` (`WA_FILES` lo cambia). Detrás de un proxy el enlace se arma con `x-forwarded-host`; si sale mal, define `PUBLIC_URL`.
- Adjuntos: `send` acepta `adjuntos` (cada uno con `nombre` y `archivo` subido, `base64` (solo pequeños) o `url` https pública; máx. 50 MB; `documento` y `una_vez` como en el CLI). `messages`, `unread` y `prefix` aceptan `descargar: true` y devuelven los archivos recibidos como contenido de la respuesta (imagen, audio o recurso; máx. 20 MB en total).
