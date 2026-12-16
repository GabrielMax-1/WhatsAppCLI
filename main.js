#!/usr/bin/env node
// App principal: solo CLI. La sesión vive en session.js.
import { AUTH, CLI } from './rutas.js'
import { exists, connect, logout, close, reset } from './session.js'
import { qrPng } from './qr.js'
import { list, norm, syncGroups, syncContacts, importVcf } from './contacts.js'
import { consultar, contar, marcarLeidos, pedirHistorial, buscarMensaje } from './messages.js'
import { ejecutar, DURACIONES } from './actions.js'
import { ejecutarChat, SILENCIOS, ACCIONES as ACCIONES_CHAT } from './chats.js'
import { ejecutarGrupo, ACCIONES as ACCIONES_GRUPO, MODOS, EFIMEROS } from './groupadmin.js'
import { conPrefijo, marcarEntregados } from './prefix.js'
import { contenidoDeArchivo, descargar } from './media.js'
import { parseArgs } from 'node:util'
import { spawn } from 'node:child_process'
import { isSea } from 'node:sea'
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { setTimeout as sleep } from 'node:timers/promises'

const QR_SEGS = 60 // WhatsApp da 60 s al primer QR; los siguientes duran 20 s, por eso solo se usa el primero
const sinDispositivo = (id) => id.replace(/:\d+@/, '@')

const [cmd, ...args] = process.argv.slice(2)
const jid = (s) => (s.includes('@') ? s : `${s.replace(/\D/g, '')}@s.whatsapp.net`)
const die = (msg) => { console.error(msg); process.exit(1) }

// Un solo chat (contacto o grupo; solo contacto con tipo 'contacto') por nombre, número o JID.
// Si hay varios parecidos, falla mostrándolos para que se afine la búsqueda.
function resolverContacto(q, tipo) {
  if (q.includes('@') || /^\+?[\d\s-]{8,}$/.test(q)) { // JID o número: no se busca por nombre
    const id = jid(q)
    if (id.endsWith('@g.us')) {
      if (tipo === 'contacto') die(`"${q}" es un grupo; aquí se espera un contacto`)
      return list({ tipo: 'grupo' }).find((r) => r.id === id) ?? { tipo: 'grupo', nombre: '', id }
    }
    const pn = id.endsWith('@s.whatsapp.net')
    // si está en el directorio se toman los dos ids (teléfono y LID) del mismo contacto
    return list({ tipo: 'contacto', todos: true }).find((r) => r.jid === id || r.lid === id)
      ?? { tipo: 'contacto', nombre: '', numero: pn ? id.split('@')[0] : null, jid: pn ? id : undefined, lid: pn ? undefined : id }
  }
  const num = q.replace(/\D/g, '')
  // primero tu agenda y tus grupos; solo si ahí no está, también quienes no tienes guardados
  const guardados = list({ tipo, q })
  const rs = guardados.length ? guardados : list({ tipo, q, todos: true })
  const exacto = rs.filter((r) => (num.length >= 8 && r.numero === num) || norm(r.nombre) === norm(q))
  const elegidos = exacto.length === 1 ? exacto : rs
  if (elegidos.length === 1) return elegidos[0]
  if (!rs.length) die(`No encontré "${q}". Prueba: ${CLI} contacts sync`)
  die(`Varios coinciden con "${q}"; sé más específico o usa el número / id:\n${rs.slice(0, 8).map((r) => `  ${r.tipo}  ${r.nombre || '(sin nombre)'}  ${r.numero ?? r.id}`).join('\n')}`)
}

// Ids con los que un contacto aparece en los mensajes (teléfono y LID), o el id del grupo.
const idsDe = (c) => (c.tipo === 'grupo' ? [c.id] : [c.jid, c.lid].filter(Boolean))

// Nombre para mostrar de un chat o remitente: tu agenda, si no el nombre que se puso, si no su número.
function nombrador() {
  const dir = new Map(list({ todos: true }).flatMap((r) => [[r.jid, r], [r.lid, r], [r.id, r]]).filter(([k]) => k))
  return (id, alt, puesto) => {
    const r = dir.get(id) ?? dir.get(alt)
    return r?.nombre || puesto || r?.numero || [alt, id].find((x) => x?.endsWith('@s.whatsapp.net'))?.split('@')[0] || id || '?'
  }
}
const fecha = (m) => new Date(m.ts * 1000).toLocaleString('sv-SE').slice(0, 16)

// Avisa a WhatsApp (doble check azul) y marca en local los mensajes recibidos sin leer de `ms`.
async function leer(sock, ms) {
  const sinLeer = ms.filter((m) => !m.fromMe && !m.leido)
  if (!sinLeer.length) return
  await sock.readMessages(sinLeer.map((m) => ({ remoteJid: m.chat, id: m.id, fromMe: false, participant: m.de })))
  marcarLeidos(sinLeer.map((m) => m.id))
}

// Baja los adjuntos de `ms`; devuelve id -> ruta. Un fallo en uno no corta los demás.
async function bajar(sock, ms, carpeta) {
  const archivos = new Map()
  for (const m of carpeta ? ms.filter((x) => x.adjunto) : []) {
    try { archivos.set(m.id, await descargar(sock, m, carpeta)) } catch (e) { console.error(`No se pudo descargar ${m.adjunto.tipo} de ${fecha(m)}: ${e.message}`) }
  }
  return archivos
}

// Imprime resultados: `tipo  nombre  número|id`, o JSON con --json. El resto de args es la búsqueda.
function mostrar(filtro, args) {
  const json = args.includes('--json')
  const q = args.filter((a) => a !== '--json' && a !== '--todos').join(' ')
  const rs = list({ ...filtro, q, todos: args.includes('--todos') })
  if (json) return console.log(JSON.stringify(rs, null, 2))
  for (const r of rs) console.log(`${r.tipo}\t${r.nombre || '(sin nombre)'}\t${r.numero ?? r.id}`)
  if (!rs.length) console.error(q ? 'Sin coincidencias' : 'Sin resultados')
}

const HELP = `Uso: ${CLI} <comando>
  status                    ¿hay sesión?
  login <ruta.png>          vincular dispositivo; guarda el QR (temporal) en esa ruta
  logout                    cerrar sesión y borrar credenciales
  sync                      descargar el historial de mensajes, contactos y grupos (puede tardar)
  send <chat> [texto] [--archivo ruta]  enviar mensaje y/o adjuntos (ver API.md)
  contacts [texto] [--todos] [--json]  listar contactos guardados o buscarlos (sin conexión)
  contacts sync             descargar la agenda y los grupos de WhatsApp
  contacts import <a.vcf>   añadir nombres desde un archivo vCard (opcional)
  groups [texto] [--json]   listar grupos o buscarlos por nombre
  search <texto> [--todos] [--json]    buscar en contactos y grupos
  messages <contacto|grupo|número|jid> [...] leer mensajes de un chat (ver API.md para las opciones)
  chats [-n 20] [--json]    chats recientes con su último mensaje y cuántos sin leer (sin conexión)
  unread [--marcar] [--json] todos los mensajes sin leer, agrupados por chat
  prefix <prefijo> [...]    tus mensajes nuevos que empiezan con <prefijo> (para una IA; ver API.md)
  msg <acción> <chat> [...]  responder, reaccionar, editar, borrar, fijar, destacar, reenviar (ver API.md)
  chat <acción> <chat> [...] archivar, silenciar, fijar, leido, no-leido, borrar un chat (ver API.md)
  group <acción> <grupo> [...] administrar grupos: crear, info, nombre, agregar, quitar, admin, enlace... (ver API.md)
  listen                    imprimir mensajes entrantes (Ctrl+C para salir)`

// Cada comando recibe un socket ya conectado (salvo status/login/logout).
const withSession = async (fn) => {
  if (!exists()) die(`No hay sesión. Ejecuta: ${CLI} login <ruta.png>`)
  const sock = await connect()
  await fn(sock)
}

// Envía uno o más contenidos (texto o adjunto) a un jid (persona o grupo), esperando la confirmación
// del servidor de cada uno antes de cerrar.
const enviar = (dest, contenidos) => withSession(async (sock) => {
  if (dest.endsWith('@s.whatsapp.net')) {
    const [r] = await sock.onWhatsApp(dest)
    if (!r?.exists) die('Ese número no está en WhatsApp')
    dest = r.lid ?? dest // con el JID de teléfono WhatsApp responde bad-request; el LID sí funciona
  }
  const acks = new Set() // sendMessage resuelve al escribir en el socket; si se cierra antes del ack, el mensaje puede perderse
  sock.ev.on('messages.update', (us) => us.forEach((u) => u.update.status >= 2 && acks.add(u.key.id)))
  for (const contenido of contenidos) {
    const { key } = await sock.sendMessage(dest, contenido, { mediaUploadTimeoutMs: 120000 })
    for (let i = 0; i < 300 && !acks.has(key.id); i++) await sleep(100)
    if (!acks.has(key.id)) die('Sin confirmación del servidor; el mensaje puede no haberse enviado')
  }
  console.log(contenidos.length > 1 ? `Enviados: ${contenidos.length}` : 'Enviado')
  await close(sock)
})

const commands = {
  status() {
    console.log(exists() ? `Sesión iniciada: ${sinDispositivo(exists())}` : 'Sin sesión')
    try { if (Date.now() - statSync(`${AUTH}/sincronizando`).mtimeMs < 30000) console.log('Sincronizando historial...') } catch { /* sin marca */ }
  },

  // Genera el QR en un proceso aparte (sigue vivo esperando el escaneo) y termina enseguida.
  async login(ruta) {
    if (!ruta) die('Uso: login <ruta.png>  (dónde guardar el QR temporal)')
    if (exists()) return commands.status()
    const qr = qrPng(ruta)
    qr.remove() // evita confundir un QR viejo con el nuevo
    reset() // descarta restos de un vínculo anterior a medias o dañado
    spawn(process.execPath, [...(isSea() ? [] : [fileURLToPath(import.meta.url)]), '_login', ruta], { detached: true, stdio: 'ignore', windowsHide: true }).unref()
    for (let i = 0; i < 150 && !existsSync(qr.file); i++) await sleep(100)
    if (!existsSync(qr.file)) die('No se pudo generar el QR')
    console.log(`Escanea el QR: ${qr.file}`)
    console.log(`Vigencia: ${QR_SEGS} seg`)
  },

  // Interno (lo lanza login): espera el escaneo hasta QR_SEGS y borra el PNG al terminar.
  async _login(ruta) {
    const qr = qrPng(ruta)
    let primero = true
    const limite = setTimeout(() => { qr.remove(); process.exit(1) }, QR_SEGS * 1000)
    try {
      const sock = await connect((q) => primero && ((primero = false), qr.save(q)))
      clearTimeout(limite) // ya vinculado: el límite era solo para el escaneo
      // Al vincular, WhatsApp envía el historial en lotes durante varios minutos (solo esa vez; track() lo guarda).
      // `status` muestra "Sincronizando" mientras exista esta marca, que se renueva cada 5 s.
      const marca = `${AUTH}/sincronizando`
      const latido = setInterval(() => writeFileSync(marca, ''), 5000)
      writeFileSync(marca, '')
      let ultimo = Date.now()
      sock.ev.on('messaging-history.set', () => { ultimo = Date.now() })
      try {
        await sleep(10000) // el teléfono comparte las claves para leer la agenda pocos segundos después de vincular
        await Promise.allSettled([syncContacts(sock), syncGroups(sock)]) // si falla, `contacts sync` lo reintenta
        const inicio = Date.now()
        while (Date.now() - ultimo < 30000 && Date.now() - inicio < 600000) await sleep(2000) // hasta 30 s sin lotes nuevos o 10 min
      } finally {
        clearInterval(latido)
        rmSync(marca, { force: true })
        await close(sock)
      }
    } finally {
      clearTimeout(limite)
      qr.remove()
    }
  },

  // Tras vincular, el teléfono envía el historial completo en lotes y solo mientras el programa está conectado.
  // sync se queda conectado hasta que dejan de llegar (2 min sin lotes, máx. 30 min). También refresca contactos y grupos.
  sync: () => withSession(async (sock) => {
    const antes = contar()
    let ultimo = Date.now()
    sock.ev.on('messaging-history.set', () => { ultimo = Date.now() })
    await Promise.allSettled([syncContacts(sock), syncGroups(sock)])
    const inicio = Date.now()
    while (Date.now() - ultimo < 120000 && Date.now() - inicio < 1800000) await sleep(2000)
    await close(sock)
    console.log(`Mensajes guardados: ${contar()} (${contar() - antes} nuevos)`)
  }),

  async logout() {
    await logout()
    console.log('Sesión cerrada')
  },

  // send <chat> [texto] [--archivo ruta]...: con archivo, el texto va como pie de foto del primero.
  send(...a) {
    let r
    try {
      r = parseArgs({ args: a, allowPositionals: true, options: { archivo: { type: 'string', short: 'a', multiple: true }, documento: { type: 'boolean' }, 'una-vez': { type: 'boolean' } } })
    } catch (e) { die(`${e.message}\nSi el texto empieza con "-", ponlo después de --`) }
    const { values: o, positionals: [to, ...palabras] } = r
    const texto = palabras.join(' ')
    const archivos = o.archivo ?? []
    if (!to || (!texto && !archivos.length)) die('Uso: send <contacto|grupo|número|jid> [texto] [--archivo ruta]... [--documento] [--una-vez]   (el nombre entre comillas si tiene espacios)')
    if (o['una-vez'] && o.documento) die('--una-vez no se puede usar con --documento')
    const c = resolverContacto(to)
    let contenidos
    try {
      contenidos = archivos.length
        ? archivos.map((f, i) => contenidoDeArchivo(f, { caption: i === 0 ? texto : undefined, documento: o.documento, unaVez: o['una-vez'] }))
        : [{ text: texto }]
    } catch (e) { die(e.message) }
    if (texto && contenidos[0].audio) contenidos.unshift({ text: texto }) // los audios no llevan pie de foto
    return enviar(c.tipo === 'grupo' ? c.id : c.jid ?? c.lid, contenidos)
  },

  // Sin conexión: lee el directorio local. `contacts sync` lo descarga de WhatsApp;
  // `contacts import <archivo.vcf>` añade nombres desde un archivo de la agenda.
  contacts(...a) {
    if (a[0] === 'sync') return withSession(async (sock) => {
      await syncContacts(sock)
      await syncGroups(sock)
      console.log(`Contactos: ${list({ tipo: 'contacto' }).filter((c) => c.nombre).length} con nombre`)
      await close(sock)
    })
    if (a[0] !== 'import') return mostrar({ tipo: 'contacto' }, a)
    if (!a[1]) die('Uso: contacts import <archivo.vcf>')
    if (!exists()) die(`No hay sesión. Ejecuta: ${CLI} login <ruta.png>`)
    const prefijo = exists().split(/[:@]/)[0].slice(0, -10) // código de país de tu propio número
    console.log(`Importados: ${importVcf(readFileSync(a[1], 'utf8'), prefijo)} números`)
  },

  // Con conexión: refresca la lista de grupos antes de mostrarla.
  groups: (...a) => withSession(async (sock) => {
    await syncGroups(sock)
    mostrar({ tipo: 'grupo' }, a)
    await close(sock)
  }),

  search: (...a) => withSession(async (sock) => {
    if (!a.filter((x) => x !== '--json' && x !== '--todos').length) die('Uso: search <texto> [--todos] [--json]')
    await syncContacts(sock)
    await syncGroups(sock)
    mostrar({}, a)
    await close(sock)
  }),

  // group <acción> <grupo> [...]: administración de grupos (ver API.md).
  group(...a) {
    const { values: o, positionals: [accion, objetivo, ...resto] } = parseArgs({
      args: a, allowPositionals: true,
      options: { revocar: { type: 'boolean' }, aprobar: { type: 'string' }, rechazar: { type: 'string' }, confirmar: { type: 'boolean' } },
    })
    if (!ACCIONES_GRUPO.includes(accion) || !objetivo) die(`Uso: group <${ACCIONES_GRUPO.join('|')}> <grupo> [...]`)
    const gente = (xs) => xs.map((x) => resolverContacto(x, 'contacto'))
    const op = { personas: [] }
    let gid
    if (accion === 'crear') { op.texto = objetivo; op.personas = gente(resto) } // crear <nombre> [personas...]
    else if (accion === 'unirse') op.texto = objetivo.replace(/^.*chat\.whatsapp\.com\//, '') // unirse <código|enlace>
    else {
      const g = resolverContacto(objetivo, 'grupo')
      if (g.tipo !== 'grupo') die(`"${objetivo}" no es un grupo`)
      gid = g.id
      if (['nombre', 'descripcion'].includes(accion)) { op.texto = resto.join(' '); if (!op.texto) die(`${accion} necesita el texto`) }
      if (['agregar', 'quitar', 'admin', 'quitar-admin'].includes(accion)) { if (!resto.length) die(`${accion} necesita al menos una persona`); op.personas = gente(resto) }
      if (accion === 'modo') { op.valor = resto[0]; if (!MODOS[op.valor]) die(`modo: ${Object.keys(MODOS).join(' | ')}`) }
      if (accion === 'agregan') { op.valor = resto[0]; if (!['admins', 'todos'].includes(op.valor)) die('agregan: admins | todos') }
      if (accion === 'efimeros') { op.valor = resto[0]; if (!(op.valor in EFIMEROS)) die(`efimeros: ${Object.keys(EFIMEROS).join(' | ')}`) }
      if (accion === 'enlace') op.revocar = o.revocar
      if (accion === 'solicitudes' && (o.aprobar || o.rechazar)) {
        if (o.aprobar && o.rechazar) die('--aprobar y --rechazar no se combinan')
        op.personas = gente([o.aprobar ?? o.rechazar]); op.valor = o.aprobar ? 'approve' : 'reject'
      }
      if (accion === 'salir' && !o.confirmar) die('salir te saca del grupo; repite con --confirmar')
    }
    if (accion === 'crear' && !op.texto) die('crear necesita el nombre del grupo')
    if (accion === 'unirse' && !op.texto) die('unirse necesita el código o enlace')
    return withSession(async (sock) => {
      let lineas
      try { lineas = await ejecutarGrupo(sock, accion, gid, op) } catch (e) { await close(sock); die(`Error: ${e.message}`) }
      lineas.forEach((l) => console.log(l))
      if (!lineas.length) console.log('Hecho')
      if (['crear', 'nombre', 'salir', 'unirse', 'agregar', 'quitar'].includes(accion)) await syncGroups(sock).catch(() => {}) // mantiene el directorio al día
      await sleep(1000)
      await close(sock)
    })
  },

  // chat <acción> <chat>: archivar, silenciar, fijar, leido, no-leido, borrar un chat entero (ver API.md).
  chat(...a) {
    const { values: o, positionals: [accion, ...q] } = parseArgs({
      args: a, allowPositionals: true,
      options: { quitar: { type: 'boolean' }, por: { type: 'string' }, confirmar: { type: 'boolean' } },
    })
    const chat = q.join(' ')
    if (!ACCIONES_CHAT.includes(accion) || !chat) die(`Uso: chat <${ACCIONES_CHAT.join('|')}> <chat> [--quitar] [--por ${SILENCIOS.join('|')}]`)
    if (o.por && !SILENCIOS.includes(o.por)) die(`--por debe ser uno de: ${SILENCIOS.join(', ')}`)
    if (accion === 'borrar' && !o.confirmar) die('borrar quita el chat de tu lista; repite con --confirmar')
    const c = resolverContacto(chat)
    const ultimo = buscarMensaje(idsDe(c), {})
    if (!ultimo) die('No hay mensajes guardados de ese chat (WhatsApp los necesita para aplicar el cambio); prueba messages <chat> --historial')
    return withSession(async (sock) => {
      await ejecutarChat(sock, accion, ultimo.chat, ultimo, { quitar: o.quitar, por: o.por })
      console.log('Hecho')
      await sleep(1500) // deja salir la actualización antes de cerrar
      await close(sock)
    })
  },

  // msg <acción> <chat> [texto|emoji] <selector>: actúa sobre un mensaje guardado (ver API.md).
  msg(...a) {
    let r
    try {
      r = parseArgs({
        args: a,
        allowPositionals: true,
        options: {
          id: { type: 'string' }, ultimo: { type: 'boolean' }, 'ultimo-mio': { type: 'boolean' }, 'ultimo-suyo': { type: 'boolean' },
          quitar: { type: 'boolean' }, 'para-mi': { type: 'boolean' }, por: { type: 'string' }, a: { type: 'string' },
        },
      })
    } catch (e) { die(`${e.message}\nSi el texto empieza con "-", ponlo después de --`) }
    const { values: o, positionals: [accion, chat, ...resto] } = r
    const texto = resto.join(' ')
    const ACCIONES = ['responder', 'reaccionar', 'editar', 'borrar', 'fijar', 'destacar', 'reenviar']
    if (!ACCIONES.includes(accion) || !chat) die(`Uso: msg <${ACCIONES.join('|')}> <chat> [texto|emoji] (--id <id> | --ultimo | --ultimo-mio | --ultimo-suyo)`)
    const selectores = [o.id, o.ultimo, o['ultimo-mio'], o['ultimo-suyo']].filter(Boolean)
    if (selectores.length !== 1) die('Indica el mensaje con exactamente uno de: --id <id> | --ultimo | --ultimo-mio | --ultimo-suyo (los ids salen con: messages <chat> --ids)')
    if (['responder', 'editar'].includes(accion) && !texto) die(`${accion} necesita el texto`)
    if (accion === 'reaccionar' && !texto && !o.quitar) die('reaccionar necesita un emoji (o --quitar)')
    if (accion === 'reenviar' && !o.a) die('reenviar necesita --a <destino>')
    if (o.por && !DURACIONES.includes(o.por)) die(`--por debe ser uno de: ${DURACIONES.join(', ')}`)

    const c = resolverContacto(chat)
    let m
    try { m = buscarMensaje(idsDe(c), { id: o.id, quien: o['ultimo-mio'] ? 'mios' : o['ultimo-suyo'] ? 'suyos' : undefined }) } catch (e) { die(e.message) }
    if (!m) die('No encontré ese mensaje entre los guardados de ese chat')
    const grupo = m.chat.endsWith('@g.us')
    if (['editar', 'borrar'].includes(accion) && !o['para-mi'] && !m.fromMe && !grupo) die(`Solo puedes ${accion} mensajes tuyos (con "borrar --para-mi" lo quitas solo de tu vista)`)
    if (accion === 'editar' && !m.fromMe) die('Solo puedes editar mensajes tuyos')
    if (accion === 'reenviar' && m.adjunto) die('Por ahora solo se pueden reenviar mensajes de texto')
    const destino = accion === 'reenviar' ? resolverContacto(o.a) : undefined

    return withSession(async (sock) => {
      const key = await ejecutar(sock, accion, m, { texto, quitar: o.quitar, paraMi: o['para-mi'], por: o.por, destino: destino && (destino.tipo === 'grupo' ? destino.id : destino.jid ?? destino.lid) })
      if (key) { // el servidor confirma lo enviado; sin esto, cerrar enseguida puede perder la acción
        let ok = false
        sock.ev.on('messages.update', (us) => us.forEach((u) => u.key.id === key.id && u.update.status >= 2 && (ok = true)))
        for (let i = 0; i < 80 && !ok; i++) await sleep(100)
        if (!ok) { console.error('Sin confirmación del servidor; puede que no se haya aplicado'); process.exitCode = 1 }
      }
      console.log('Hecho')
      await close(sock)
    })
  },

  // Lee los mensajes guardados de UN chat (contacto o grupo) y, salvo --unread, marca como leídos los que muestra.
  messages(...a) {
    const { values: o, positionals } = parseArgs({
      args: a,
      allowPositionals: true,
      options: {
        n: { type: 'string', short: 'n' }, mios: { type: 'boolean' }, suyos: { type: 'boolean' }, de: { type: 'string' },
        'no-leidos': { type: 'boolean' }, unread: { type: 'boolean' }, desde: { type: 'string' }, hasta: { type: 'string' },
        fecha: { type: 'string' }, buscar: { type: 'string' }, historial: { type: 'boolean' }, json: { type: 'boolean' },
        descargar: { type: 'string' }, ids: { type: 'boolean' }, 'solo-adjuntos': { type: 'boolean' },
      },
    })
    const quien = positionals.join(' ')
    if (!quien) die('Uso: messages <contacto|grupo> [-n 20] [--no-leidos] [--mios|--suyos|--de persona] [--fecha|--desde|--hasta AAAA-MM-DD] [--buscar texto] [--solo-adjuntos] [--descargar carpeta] [--unread] [--historial] [--ids] [--json]')
    if ([o.mios, o.suyos, o.de].filter(Boolean).length > 1) die('--mios, --suyos y --de no se pueden combinar')
    const dia = (s, fin) => {
      const t = new Date(`${s}T00:00:00`).getTime() / 1000
      if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(t)) die(`Fecha inválida: ${s} (usa AAAA-MM-DD)`)
      return fin ? t + 86399 : t
    }
    const n = o.n == null ? 20 : Number(o.n)
    if (!Number.isInteger(n) || n < 0) die('-n debe ser un número entero (0 = todos)')
    const filtro = {
      n, q: o.buscar, noLeidos: o['no-leidos'], soloAdjuntos: o['solo-adjuntos'], quien: o.mios ? 'mios' : o.suyos ? 'suyos' : undefined,
      desde: o.fecha ? dia(o.fecha) : o.desde ? dia(o.desde) : undefined,
      hasta: o.fecha ? dia(o.fecha, true) : o.hasta ? dia(o.hasta, true) : undefined,
    }
    const c = resolverContacto(quien)
    const grupo = c.tipo === 'grupo'
    filtro.chats = idsDe(c)
    if (o.de) {
      if (!grupo) die('--de es para grupos; en un chat con una persona usa --mios o --suyos')
      filtro.de = idsDe(resolverContacto(o.de, 'contacto'))
    }
    const nombre = nombrador()
    return withSession(async (sock) => {
      await sock.alDia // mensajes recibidos mientras el programa estaba cerrado
      await sleep(1000)
      if (o.historial && (await pedirHistorial(sock, filtro.chats, n || 1000)) === null) console.error('Sin mensajes guardados de este chat desde los cuales pedir historial')
      await sleep(1000)
      const ms = consultar(filtro)
      const de = (m) => (m.fromMe ? 'yo' : grupo ? nombre(m.de, m.deAlt, m.nombre) : c.nombre || c.numero)
      const archivos = await bajar(sock, ms, o.descargar) // --descargar: los adjuntos que se muestran
      if (o.json) console.log(JSON.stringify(ms.map((m) => ({ id: m.id, fecha: fecha(m), de: de(m), texto: m.text, leido: m.leido, adjunto: m.adjunto?.tipo, archivo: archivos.get(m.id) })), null, 2))
      else {
        for (const m of ms) console.log(`${o.ids ? `[${m.id.slice(0, 8)}] ` : ''}${fecha(m)}  ${de(m)}: ${m.text.replace(/\n/g, '\n                   ')}${archivos.has(m.id) ? `\n                   -> ${archivos.get(m.id)}` : ''}`)
        if (!ms.length) console.error('Sin mensajes')
      }
      if (!o.unread) await leer(sock, ms)
      await close(sock)
    })
  },

  // Todos los mensajes sin leer, agrupados por chat. No los marca como leídos salvo --marcar.
  unread(...a) {
    const { values: o } = parseArgs({ args: a, options: { json: { type: 'boolean' }, marcar: { type: 'boolean' }, 'sin-grupos': { type: 'boolean' }, descargar: { type: 'string' } } })
    const nombre = nombrador()
    return withSession(async (sock) => {
      await sock.alDia // lo recibido mientras estaba cerrado, y lo que ya leíste en el teléfono
      await sleep(1500)
      const ms = consultar({ n: 0, noLeidos: true }).filter((m) => !(o['sin-grupos'] && m.chat.endsWith('@g.us')))
      const archivos = await bajar(sock, ms, o.descargar)
      const chats = new Map()
      for (const m of ms) {
        if (!chats.has(m.chat)) {
          const grupo = m.chat.endsWith('@g.us')
          chats.set(m.chat, { chat: m.chat, tipo: grupo ? 'grupo' : 'contacto', nombre: nombre(m.chat, m.alt, grupo ? undefined : m.nombre), mensajes: [] })
        }
        const c = chats.get(m.chat)
        c.mensajes.push({ id: m.id, fecha: fecha(m), de: c.tipo === 'grupo' ? nombre(m.de, m.deAlt, m.nombre) : c.nombre, texto: m.text, adjunto: m.adjunto?.tipo, archivo: archivos.get(m.id) })
      }
      const lista = [...chats.values()].sort((x, y) => (x.mensajes.at(-1).fecha < y.mensajes.at(-1).fecha ? 1 : -1)) // el más reciente primero
      if (o.json) console.log(JSON.stringify(lista, null, 2))
      else {
        for (const c of lista) {
          console.log(`${c.nombre}${c.tipo === 'grupo' ? ' (grupo)' : ''} — ${c.mensajes.length} sin leer`)
          for (const m of c.mensajes) console.log(`  ${m.fecha}  ${c.tipo === 'grupo' ? `${m.de}: ` : ''}${m.texto.replace(/\n/g, '\n    ')}${m.archivo ? `\n    -> ${m.archivo}` : ''}`)
        }
        if (!lista.length) console.error('No hay mensajes sin leer')
      }
      if (o.marcar) await leer(sock, ms)
      await close(sock)
    })
  },

  // prefix <prefijo>: mensajes que TÚ enviaste (a cualquier chat) que empiezan con el prefijo y aún no se entregaron.
  prefix(...a) {
    const { values: o, positionals } = parseArgs({
      args: a, allowPositionals: true,
      options: { json: { type: 'boolean' }, todos: { type: 'boolean' }, ver: { type: 'boolean' }, esperar: { type: 'string' }, descargar: { type: 'string' } },
    })
    const prefijo = positionals.join(' ')
    if (!prefijo) die('Uso: prefix <prefijo> [--esperar segundos] [--ver] [--todos] [--descargar carpeta] [--json]')
    const espera = o.esperar == null ? 0 : Number(o.esperar)
    if (!Number.isFinite(espera) || espera < 0) die('--esperar debe ser un número de segundos')
    const nombre = nombrador()
    return withSession(async (sock) => {
      await sock.alDia
      await sleep(1500)
      let ms = conPrefijo(prefijo, { todos: o.todos })
      for (const fin = Date.now() + espera * 1000; !ms.length && Date.now() < fin; ms = conPrefijo(prefijo, { todos: o.todos })) await sleep(1000)
      const archivos = await bajar(sock, ms, o.descargar)
      const salida = ms.map((m) => ({ id: m.id, fecha: fecha(m), chat: m.chat, en: nombre(m.chat, m.alt), texto: m.orden, adjunto: m.adjunto?.tipo, archivo: archivos.get(m.id) }))
      if (o.json) console.log(JSON.stringify(salida, null, 2))
      else {
        for (const m of salida) console.log(`${m.fecha}  [${m.en}] ${m.texto.replace(/\n/g, '\n    ')}${m.archivo ? `\n    -> ${m.archivo}` : ''}`)
        if (!salida.length) console.error('Nada nuevo')
      }
      if (!o.ver && !o.todos) marcarEntregados(prefijo, ms.map((m) => m.id))
      await close(sock)
    })
  },

  // chats: los chats con mensajes guardados, del más reciente al más viejo, con su último mensaje (sin conexión).
  chats(...a) {
    const { values: o } = parseArgs({ args: a, options: { json: { type: 'boolean' }, n: { type: 'string', short: 'n' } } })
    const n = o.n == null ? 20 : Number(o.n)
    if (!Number.isInteger(n) || n < 0) die('-n debe ser un número entero (0 = todos)')
    const nombre = nombrador()
    const chats = new Map()
    for (const m of consultar({ n: 0 })) { // ya viene ordenado por fecha: el último gana
      const c = chats.get(m.chat) ?? { chat: m.chat, tipo: m.chat.endsWith('@g.us') ? 'grupo' : 'contacto', sinLeer: 0 }
      if (!m.leido) c.sinLeer++
      c.ultimo = m
      c.alt = m.alt ?? c.alt // el número, si algún mensaje lo trae (chats por LID)
      chats.set(m.chat, c)
    }
    const lista = [...chats.values()].sort((x, y) => y.ultimo.ts - x.ultimo.ts).slice(0, n || undefined).map((c) => ({
      chat: c.chat, tipo: c.tipo, nombre: nombre(c.chat, c.alt), sinLeer: c.sinLeer,
      fecha: fecha(c.ultimo), ultimo: `${c.ultimo.fromMe ? 'yo: ' : ''}${c.ultimo.text}`,
    }))
    if (o.json) return console.log(JSON.stringify(lista, null, 2))
    for (const c of lista) console.log(`${c.fecha}  ${c.nombre}${c.tipo === 'grupo' ? ' (grupo)' : ''}${c.sinLeer ? ` [${c.sinLeer}]` : ''}: ${c.ultimo.split('\n')[0].slice(0, 80)}`)
    if (!lista.length) console.error('Sin chats guardados')
  },

  listen: () => withSession((sock) => {
    sock.ev.on('messages.upsert', ({ messages }) => {
      for (const m of messages) {
        const text = m.message?.conversation ?? m.message?.extendedTextMessage?.text
        if (text && !m.key.fromMe) console.log(`[${m.pushName ?? ''} ${m.key.remoteJid}] ${text}`)
      }
    })
    sock.ev.on('connection.update', ({ connection }) => connection === 'close' && die('Conexión perdida'))
    console.log('Escuchando...')
    return new Promise(() => {}) // mantiene el proceso vivo
  }),
}

if (!commands[cmd]) { console.log(HELP); process.exit(cmd ? 1 : 0) }
try {
  await commands[cmd](...args)
  if (cmd !== 'listen') process.exit(0)
} catch (e) {
  die(`Error: ${e.message}`)
}
