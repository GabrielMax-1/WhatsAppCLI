#!/usr/bin/env node
// Servidor MCP: cada herramienta ejecuta el CLI (main.js) como subproceso y devuelve su salida.
//   MCP_TOKEN=<secreto> node mcp.js      → HTTP en http://127.0.0.1:3000/mcp (PORT / HOST para cambiarlo)
//   node mcp.js --stdio                  → por stdin/stdout (Claude Desktop, pruebas locales)
// shortcut: abre una conexión a WhatsApp por llamada y las serializa; si hace falta menos latencia, mantener un socket vivo.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'
import { AUTH } from './rutas.js'
import { spawn } from 'node:child_process'
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { lookup } from 'node:dns/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { basename, extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const MAIN = fileURLToPath(new URL('./main.js', import.meta.url))

// Dos procesos con la misma sesión se desconectan entre sí: las llamadas que conectan van de una en una.
let cola = Promise.resolve()
const enCola = (fn) => { const r = cola.then(fn); cola = r.catch(() => {}); return r }

let syncEnCurso = false
function ocupado() {
  if (syncEnCurso) return 'Hay un sync en curso (hasta 30 min); espera a que termine'
  try { if (Date.now() - statSync(`${AUTH}/sincronizando`).mtimeMs < 30000) return 'Sincronizando el historial tras vincular; espera unos minutos (status lo indica)' } catch { /* sin marca */ }
  return null
}

const ejecutar = (args, timeoutMs) => new Promise((resolve) => {
  const p = spawn(process.execPath, [MAIN, ...args], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
  let out = '', err = ''
  p.stdout.on('data', (d) => (out += d))
  p.stderr.on('data', (d) => (err += d))
  const t = setTimeout(() => { err += '\nTiempo agotado'; p.kill() }, timeoutMs)
  p.on('error', (e) => resolve({ code: 1, out, err: e.message }))
  p.on('close', (code) => { clearTimeout(t); resolve({ code: code ?? 1, out, err }) })
})

// online=true: el comando abre el socket de WhatsApp (en cola y no mientras haya un sync). Offline: solo lee archivos locales.
async function cli(args, { online = true, timeoutMs = 180000 } = {}) {
  if (!online) return ejecutar(args, timeoutMs)
  return enCola(async () => {
    const motivo = ocupado()
    return motivo ? { code: 1, out: '', err: motivo } : ejecutar(args, timeoutMs)
  })
}

const texto = (t, isError = false) => ({ content: [{ type: 'text', text: t }], isError })
const resultado = (r) => (r.code === 0 ? texto(r.out.trim() || r.err.trim() || 'Hecho') : texto(r.err.trim() || r.out.trim() || 'Error', true))
// Opciones del CLI a partir de params opcionales: true → --flag, valor → --flag valor, vacío → nada.
const o = (flag, v) => (v == null || v === false ? [] : v === true ? [flag] : [flag, String(v)])

// ---- Adjuntos: el servidor está en la nube, así que los archivos viajan dentro de la llamada (base64 / URL / contenido MCP).
const MAX_ADJUNTO = 50 * 1024 * 1024 // por archivo enviado
const MAX_RESPUESTA = 20 * 1024 * 1024 // total de archivos recibidos que se devuelven en una respuesta
const MIME = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', mp4: 'video/mp4', mov: 'video/quicktime',
  ogg: 'audio/ogg', opus: 'audio/ogg', mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', wav: 'audio/wav', pdf: 'application/pdf', txt: 'text/plain', csv: 'text/csv', zip: 'application/zip',
}

async function conCarpeta(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'wa4ai-'))
  try { return await fn(dir) } finally { rmSync(dir, { recursive: true, force: true }) }
}

const privada = (ip) => /^(::ffff:)?(127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|0\.)|^(::1|f[cd]|fe80)/i.test(ip)

// shortcut: la IP se comprueba antes de descargar, no durante (rebinding de DNS); sin redirecciones; límite de tamaño por cabecera y al terminar.
async function descargarUrl(texto) {
  const url = new URL(texto)
  if (url.protocol !== 'https:') throw new Error('Solo se aceptan URLs https')
  for (const { address } of await lookup(url.hostname, { all: true })) if (privada(address)) throw new Error('URL no permitida: apunta a una red privada')
  const r = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(60000) })
  if (!r.ok) throw new Error(`La URL respondió ${r.status}`)
  if (Number(r.headers.get('content-length')) > MAX_ADJUNTO) throw new Error('El archivo supera 50 MB')
  return Buffer.from(await r.arrayBuffer())
}

// Rutas del servidor → solo el nombre del archivo (el cliente no tiene acceso a ese disco).
const sinRutas = (x) => Array.isArray(x) ? x.map(sinRutas)
  : x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).map(([k, v]) => [k, k === 'archivo' && typeof v === 'string' ? basename(v.replace(/\\/g, '/')) : sinRutas(v)]))
  : x

// Los archivos de `dir` como contenido MCP: imagen, audio o recurso (blob).
function archivosComoContenido(dir) {
  const bloques = []
  let total = 0
  for (const nombre of readdirSync(dir)) {
    const ruta = join(dir, nombre)
    const mimeType = MIME[extname(nombre).slice(1).toLowerCase()] ?? 'application/octet-stream'
    if ((total += statSync(ruta).size) > MAX_RESPUESTA) { bloques.push({ type: 'text', text: `${nombre}: no se adjunta (la respuesta supera 20 MB)` }); continue }
    const data = readFileSync(ruta).toString('base64')
    bloques.push(mimeType.startsWith('image/') ? { type: 'image', data, mimeType }
      : mimeType.startsWith('audio/') ? { type: 'audio', data, mimeType }
      : { type: 'resource', resource: { uri: `file:///${encodeURIComponent(nombre)}`, mimeType, blob: data } })
  }
  return bloques
}

function crearServidor() {
  const server = new McpServer({ name: 'wa4ai', version: '1.0.0' })
  // `--` antes de los textos libres: un texto que empiece con "-" no se confunde con una opción.
  const tool = (name, description, inputSchema, armar, opts = {}) => server.registerTool(
    name,
    { description, inputSchema, annotations: opts.annotations },
    async (a) => resultado(await cli(armar(a), { ...opts, online: typeof opts.online === 'function' ? opts.online(a) : opts.online })),
  )
  const lectura = { readOnlyHint: true }
  const chat = z.string().describe('Nombre, número (con código de país) o JID del contacto o grupo')

  tool('status', '¿Hay una sesión de WhatsApp vinculada? Devuelve "Sesión iniciada: <número>@s.whatsapp.net" o "Sin sesión".', {}, () => ['status'], { online: false, annotations: lectura })

  server.registerTool('login', {
    description: 'Vincula WhatsApp: devuelve una imagen con el QR (vale 60 s). El usuario lo escanea desde WhatsApp > Dispositivos vinculados. Después usa status hasta ver "Sesión iniciada" y espera a que termine "Sincronizando historial...".',
  }, async () => {
    const ruta = join(tmpdir(), `wa4ai-qr-${randomUUID()}.png`)
    const r = await cli(['login', ruta], { online: false })
    if (r.code !== 0 || !existsSync(ruta)) return resultado(r)
    return { content: [{ type: 'image', data: readFileSync(ruta).toString('base64'), mimeType: 'image/png' }, { type: 'text', text: r.out.trim() }] }
  })

  tool('logout', 'Cierra la sesión y borra las credenciales y los mensajes guardados. Irreversible: pide confirmación al usuario antes.',
    { confirmar: z.literal(true).describe('Debe ser true, tras confirmarlo con el usuario') }, () => ['logout'], { annotations: { destructiveHint: true } })

  server.registerTool('sync', {
    description: 'Descarga el historial, contactos y grupos de WhatsApp. Tarda hasta 30 min: arranca en segundo plano y responde ya; mientras corre las demás herramientas rechazan la llamada.',
  }, async () => {
    const motivo = ocupado()
    if (motivo) return texto(motivo, true)
    syncEnCurso = true
    enCola(() => ejecutar(['sync'], 35 * 60000)).finally(() => { syncEnCurso = false })
    return texto('Sincronización iniciada en segundo plano')
  })

  server.registerTool('send', {
    description: 'Envía texto y/o adjuntos (imagen, video, audio, documento) a un contacto o grupo. Solo con petición explícita del usuario. Cada adjunto va como `base64` (contenido del archivo) o como `url` https pública; máx. 50 MB. Con adjuntos, `texto` es el pie de foto.',
    inputSchema: z.object({
      chat, texto: z.string().optional(),
      adjuntos: z.array(z.object({ nombre: z.string().describe('Nombre con extensión (decide el tipo: .jpg, .mp4, .pdf...)'), base64: z.string().optional(), url: z.string().optional() })).optional(),
      documento: z.boolean().optional().describe('Enviar las imágenes/videos/audios como documento'), una_vez: z.boolean().optional().describe('Ver una sola vez'),
    }).strict(), // un parámetro mal escrito (p. ej. `imagen`) falla en vez de enviar solo el texto
  }, async (a) => {
    if (!a.texto && !a.adjuntos?.length) return texto('Falta el texto o algún adjunto', true)
    return conCarpeta(async (dir) => {
      const rutas = []
      try {
        for (const [i, x] of (a.adjuntos ?? []).entries()) {
          if (!x.base64 === !x.url) throw new Error(`Adjunto "${x.nombre}": indica base64 o url (uno de los dos)`)
          const datos = x.base64 ? Buffer.from(x.base64, 'base64') : await descargarUrl(x.url)
          if (!datos.length || datos.length > MAX_ADJUNTO) throw new Error(`Adjunto "${x.nombre}": vacío o de más de 50 MB`)
          mkdirSync(join(dir, String(i)))
          // el nombre que ve quien recibe: solo el nombre, sin rutas ni caracteres raros
          const ruta = join(dir, String(i), basename(x.nombre.replace(/\\/g, '/')).replace(/[<>:"|?*\x00-\x1f]/g, '_') || 'archivo')
          writeFileSync(ruta, datos)
          rutas.push(ruta)
        }
      } catch (e) { return texto(e.message, true) }
      return resultado(await cli(['send', ...rutas.flatMap((r) => ['--archivo', r]), ...o('--documento', a.documento), ...o('--una-vez', a.una_vez), '--', a.chat, ...(a.texto ? [a.texto] : [])]))
    })
  })

  // Herramientas que leen mensajes: con `descargar` los adjuntos recibidos se devuelven como contenido de la respuesta.
  const conAdjuntos = (name, description, inputSchema, armar) => server.registerTool(name, {
    description,
    inputSchema: { ...inputSchema, descargar: z.boolean().optional().describe('Incluir en la respuesta los archivos recibidos (imágenes, audio, documentos; máx. 20 MB en total)') },
  }, async (a) => {
    if (!a.descargar) return resultado(await cli(armar(a, [])))
    return conCarpeta(async (dir) => {
      const r = await cli(armar(a, ['--descargar', dir]))
      if (r.code !== 0) return resultado(r)
      let salida = r.out
      try { salida = JSON.stringify(sinRutas(JSON.parse(r.out)), null, 2) } catch { /* no era JSON: se deja tal cual */ }
      return { content: [{ type: 'text', text: salida }, ...archivosComoContenido(dir)] }
    })
  })

  tool('contacts', 'Busca contactos guardados por nombre o número (sin conexión; con `sync` descarga la agenda de WhatsApp antes). Devuelve JSON con nombre, número, jid y lid.',
    { texto: z.string().optional().describe('Nombre o número a buscar; vacío = todos'), todos: z.boolean().optional().describe('Incluir también a quienes no tienes guardados'), sync: z.boolean().optional() },
    (a) => (a.sync ? ['contacts', 'sync'] : ['contacts', '--json', ...o('--todos', a.todos), ...(a.texto ? [a.texto] : [])]),
    { online: (a) => a.sync, annotations: lectura }) // solo `sync` conecta a WhatsApp

  tool('groups', 'Lista los grupos o los busca por nombre (JSON con id y nombre).', { texto: z.string().optional() },
    (a) => ['groups', '--json', ...(a.texto ? [a.texto] : [])], { annotations: lectura })

  tool('search', 'Busca por nombre en contactos y grupos a la vez y devuelve su número o id. Úsala para resolver "mándale a Sara".',
    { texto: z.string().min(1), todos: z.boolean().optional() }, (a) => ['search', '--json', ...o('--todos', a.todos), a.texto], { annotations: lectura })

  conAdjuntos('messages', 'Lee mensajes guardados de UN chat. Por defecto NO los marca como leídos.', {
    chat, n: z.number().int().min(0).optional().describe('Cuántos (20 por defecto, 0 = todos)'),
    no_leidos: z.boolean().optional(), mios: z.boolean().optional(), suyos: z.boolean().optional(), de: z.string().optional().describe('Solo en grupos: de quién'),
    fecha: z.string().optional().describe('AAAA-MM-DD'), desde: z.string().optional(), hasta: z.string().optional(), buscar: z.string().optional().describe('Texto contenido'),
    solo_adjuntos: z.boolean().optional(), historial: z.boolean().optional().describe('Pedir más historial a WhatsApp'),
    marcar_leidos: z.boolean().optional().describe('Avisar a WhatsApp de que los leíste (doble check azul)'),
  }, (a, extra) => ['messages', '--json', ...extra, ...o('-n', a.n), ...o('--no-leidos', a.no_leidos), ...o('--mios', a.mios), ...o('--suyos', a.suyos), ...o('--de', a.de),
    ...o('--fecha', a.fecha), ...o('--desde', a.desde), ...o('--hasta', a.hasta), ...o('--buscar', a.buscar), ...o('--solo-adjuntos', a.solo_adjuntos),
    ...o('--historial', a.historial), ...(a.marcar_leidos ? [] : ['--unread']), '--', a.chat])

  conAdjuntos('unread', 'Todos los mensajes sin leer, agrupados por chat (JSON). No los marca como leídos salvo marcar.',
    { marcar: z.boolean().optional(), sin_grupos: z.boolean().optional() }, (a, extra) => ['unread', '--json', ...extra, ...o('--marcar', a.marcar), ...o('--sin-grupos', a.sin_grupos)])

  conAdjuntos('prefix', 'Mensajes nuevos que el usuario envió empezando con un prefijo (p. ej. "IA:"): son órdenes para ti. Cada mensaje se entrega una sola vez.', {
    prefijo: z.string().min(1), esperar: z.number().min(0).max(50).optional().describe('Segundos a esperar si no hay nada'),
    ver: z.boolean().optional().describe('No marcar como entregados'), todos: z.boolean().optional().describe('Incluir los ya entregados'),
  }, (a, extra) => ['prefix', '--json', ...extra, ...o('--esperar', a.esperar), ...o('--ver', a.ver), ...o('--todos', a.todos), '--', a.prefijo])

  tool('chats', 'Chats recientes con su último mensaje y cuántos sin leer (sin conexión, JSON).', { n: z.number().int().min(0).optional().describe('20 por defecto') },
    (a) => ['chats', '--json', ...o('-n', a.n)], { online: false, annotations: lectura })

  tool('msg', 'Actúa sobre un mensaje guardado: responder, reaccionar, editar, borrar, fijar, destacar o reenviar. Indica el mensaje con `id` o con `cual`.', {
    accion: z.enum(['responder', 'reaccionar', 'editar', 'borrar', 'fijar', 'destacar', 'reenviar']), chat,
    texto: z.string().optional().describe('Texto de responder/editar, o el emoji de reaccionar'),
    id: z.string().optional(), cual: z.enum(['ultimo', 'ultimo-mio', 'ultimo-suyo']).optional(),
    quitar: z.boolean().optional(), para_mi: z.boolean().optional().describe('borrar solo de tu vista'), por: z.string().optional().describe('fijar: 24h | 7d | 30d'),
    a: z.string().optional().describe('reenviar: destino'),
  }, (a) => ['msg', ...(a.id ? ['--id', a.id] : a.cual ? [`--${a.cual}`] : []), ...o('--quitar', a.quitar), ...o('--para-mi', a.para_mi), ...o('--por', a.por), ...o('--a', a.a),
    '--', a.accion, a.chat, ...(a.texto ? [a.texto] : [])])

  tool('chat', 'Acción sobre un chat entero: archivar, silenciar, fijar, leido, no-leido o borrar.', {
    accion: z.enum(['archivar', 'silenciar', 'fijar', 'leido', 'no-leido', 'borrar']), chat,
    quitar: z.boolean().optional().describe('Deshacer (desarchivar, dejar de silenciar, desfijar)'), por: z.enum(['8h', '7d']).optional().describe('silenciar: por cuánto'),
    confirmar: z.boolean().optional().describe('Obligatorio para borrar'),
  }, (a) => ['chat', ...o('--quitar', a.quitar), ...o('--por', a.por), ...o('--confirmar', a.confirmar), '--', a.accion, a.chat], { annotations: { destructiveHint: true } })

  tool('group', 'Administra grupos: crear, info, nombre, descripcion, agregar, quitar, admin, quitar-admin, modo, agregan, enlace, unirse, solicitudes, efimeros, salir.', {
    accion: z.enum(['crear', 'info', 'nombre', 'descripcion', 'agregar', 'quitar', 'admin', 'quitar-admin', 'modo', 'agregan', 'enlace', 'unirse', 'solicitudes', 'efimeros', 'salir']),
    grupo: z.string().describe('Nombre/id del grupo; para crear, el nombre nuevo; para unirse, el código o enlace'),
    resto: z.array(z.string()).optional().describe('Según la acción: personas, texto o valor (modo: announcement|not_announcement|locked|unlocked; agregan: admins|todos; efimeros: off|24h|7d|90d)'),
    revocar: z.boolean().optional().describe('enlace: generar uno nuevo'), aprobar: z.string().optional(), rechazar: z.string().optional(),
    confirmar: z.boolean().optional().describe('Obligatorio para salir'),
  }, (a) => ['group', ...o('--revocar', a.revocar), ...o('--aprobar', a.aprobar), ...o('--rechazar', a.rechazar), ...o('--confirmar', a.confirmar), '--', a.accion, a.grupo, ...(a.resto ?? [])],
  { annotations: { destructiveHint: true } })

  return server
}

if (process.argv.includes('--stdio')) {
  await crearServidor().connect(new StdioServerTransport())
} else {
  const TOKEN = process.env.MCP_TOKEN ?? ''
  if (TOKEN.length < 24) { console.error('Define MCP_TOKEN (mínimo 24 caracteres): protege el acceso a tu WhatsApp'); process.exit(1) }
  const hash = (s) => createHash('sha256').update(s).digest()
  const esperado = hash(`Bearer ${TOKEN}`)
  const responder = (res, code, msg) => res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32000, message: msg }, id: null }))
  createServer(async (req, res) => {
    try {
      if (req.url !== '/mcp') return responder(res, 404, 'No encontrado')
      if (!timingSafeEqual(hash(req.headers.authorization ?? ''), esperado)) return responder(res, 401, 'No autorizado')
      if (req.method !== 'POST') return responder(res, 405, 'Solo POST (servidor sin estado)')
      const server = crearServidor()
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
      res.on('close', () => { transport.close(); server.close() })
      await server.connect(transport)
      await transport.handleRequest(req, res)
    } catch (e) {
      console.error(e)
      if (!res.headersSent) responder(res, 500, 'Error interno')
    }
  }).listen(Number(process.env.PORT ?? 3000), process.env.HOST ?? '127.0.0.1', () => console.error(`MCP en http://${process.env.HOST ?? '127.0.0.1'}:${process.env.PORT ?? 3000}/mcp`))
}
