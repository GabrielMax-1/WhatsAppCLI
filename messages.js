// Mensajes (chats 1 a 1 y grupos): almacén local (auth/mensajes.jsonl) + consulta.
// WhatsApp no deja listar el historial a pedido: los mensajes llegan como eventos, así que se guardan al llegar.
// El archivo solo crece: una línea por mensaje, y {id, leido:true} cuando se marca uno como leído.
import { AUTH } from './rutas.js'
import { appendFileSync, readFileSync } from 'node:fs'
import { normalizeMessageContent, getContentType, proto, jidNormalizedUser } from '@whiskeysockets/baileys'
import { norm } from './contacts.js'

const FILE = `${AUTH}/mensajes.jsonl`
const ETIQUETAS = { imageMessage: 'imagen', videoMessage: 'video', audioMessage: 'audio', documentMessage: 'documento', stickerMessage: 'sticker', contactMessage: 'contacto', locationMessage: 'ubicación', pollCreationMessage: 'encuesta' }

function cargar() {
  const todos = new Map()
  let txt = ''
  try { txt = readFileSync(FILE, 'utf8') } catch { /* aún no hay mensajes */ }
  for (const l of txt.split('\n')) {
    try { const r = JSON.parse(l); todos.set(r.id, { ...todos.get(r.id), ...r }) } catch { /* línea vacía o cortada */ }
  }
  return todos
}

// Texto del mensaje, o null si no es un mensaje visible (reacciones, avisos del sistema...).
function texto(msg) {
  const c = normalizeMessageContent(msg.message)
  if (!c) return null
  const t = c.conversation ?? c.extendedTextMessage?.text
  if (t) return t
  const tipo = getContentType(c)
  const pie = c[tipo]?.caption || c[tipo]?.fileName
  return ETIQUETAS[tipo] ? `[${ETIQUETAS[tipo]}]${pie ? ` ${pie}` : ''}` : null
}

// Lo mínimo para volver a descargar un adjunto más tarde (imagen, video, audio, documento, sticker).
const ADJUNTOS = { imageMessage: 'imagen', videoMessage: 'video', audioMessage: 'audio', documentMessage: 'documento', stickerMessage: 'sticker' }
function adjunto(msg) {
  const c = normalizeMessageContent(msg.message)
  const tipo = c && getContentType(c)
  const x = c?.[tipo]
  if (!ADJUNTOS[tipo] || !x.mediaKey || !x.directPath) return undefined
  const b64 = (v) => (v ? Buffer.from(v).toString('base64') : undefined)
  return {
    tipo: ADJUNTOS[tipo], mimetype: x.mimetype, fileName: x.fileName, url: x.url, directPath: x.directPath,
    mediaKey: b64(x.mediaKey), fileEncSha256: b64(x.fileEncSha256), fileSha256: b64(x.fileSha256),
    fileLength: Number(x.fileLength?.toNumber?.() ?? x.fileLength),
  }
}

// Guarda los mensajes que lleguen por el socket (solo chats 1 a 1) y expone sock.alDia: se cumple cuando
// WhatsApp termina de entregar lo recibido mientras el programa estaba cerrado.
export function trackMessages(sock) {
  const vistos = new Set(cargar().keys())
  const guardar = (msgs, entrante) => {
    const lineas = []
    for (const m of msgs ?? []) {
      const chat = m.key.remoteJid
      if (!chat || !/@(s\.whatsapp\.net|lid|g\.us)$/.test(chat) || vistos.has(m.key.id)) continue
      const text = texto(m)
      if (text == null) continue
      vistos.add(m.key.id)
      const ts = Number(m.messageTimestamp?.toNumber?.() ?? m.messageTimestamp)
      // lo recibido queda sin leer; el historial se da por leído (salvo lo que el teléfono marca como no leído, abajo)
      // en grupos se guarda también quién lo envió (LID y/o teléfono) y el nombre que se puso
      const grupo = chat.endsWith('@g.us') && !m.key.fromMe ? { de: m.key.participant, deAlt: m.key.participantAlt, nombre: m.pushName } : {}
      lineas.push(JSON.stringify({ id: m.key.id, chat, alt: m.key.remoteJidAlt, fromMe: !!m.key.fromMe, ts, text, leido: !!m.key.fromMe || !entrante, adjunto: adjunto(m), ...grupo }))
    }
    if (lineas.length) try { appendFileSync(FILE, lineas.join('\n') + '\n') } catch { /* sin auth/ aún */ }
  }
  // todo lo que llega por aquí es nuevo, también lo recibido con el programa cerrado (Baileys lo marca 'append', no 'notify')
  sock.ev.on('messages.upsert', ({ messages }) => guardar(messages, true))
  sock.ev.on('messaging-history.set', ({ messages, chats }) => {
    guardar(messages, false)
    // el historial trae cuántos sin leer tiene cada chat: esos últimos mensajes recibidos vuelven a "no leído"
    const pendientes = (chats ?? []).filter((c) => c.unreadCount > 0)
    if (!pendientes.length) return
    const todos = [...cargar().values()].filter((m) => m.chat && !m.fromMe)
    const ids = pendientes.flatMap((c) => todos.filter((m) => m.chat === c.id || m.alt === c.id).sort((a, b) => a.ts - b.ts).slice(-c.unreadCount).map((m) => m.id))
    if (ids.length) try { appendFileSync(FILE, ids.map((id) => JSON.stringify({ id, leido: false })).join('\n') + '\n') } catch { /* sin auth/ aún */ }
  })
  // lo que leas en el teléfono u otro dispositivo deja de contar como no leído (status 4 = leído)
  sock.ev.on('messages.update', (us) => marcarLeidos(us.filter((u) => !u.key.fromMe && u.update.status >= 4).map((u) => u.key.id)))
  sock.ev.on('chats.update', (cs) => {
    const leidos = new Set(cs.filter((c) => c.unreadCount === 0).map((c) => c.id))
    if (leidos.size) marcarLeidos([...cargar().values()].filter((m) => !m.leido && (leidos.has(m.chat) || leidos.has(m.alt))).map((m) => m.id))
  })
  sock.alDia = new Promise((ok) => {
    setTimeout(ok, 10000).unref() // por si el aviso ya pasó
    sock.ev.on('connection.update', (u) => u.receivedPendingNotifications && ok())
  })
}

export const contar = () => [...cargar().values()].filter((m) => m.chat).length

// Pide al teléfono hasta `cuantos` mensajes anteriores al más viejo guardado de esos chats, de a 50 (el máximo
// por pedido). Necesita un mensaje guardado como punto de partida y el teléfono con internet.
// Devuelve cuántos llegaron, o null si no había punto de partida.
export async function pedirHistorial(sock, chats, cuantos = 200) {
  const ids = new Set(chats)
  let total = 0
  let avisar = () => {}
  sock.ev.on('messaging-history.set', (h) => h.syncType === 6 && avisar(h.messages?.length ?? 0)) // 6 = ON_DEMAND
  while (total < cuantos) {
    const viejo = [...cargar().values()].filter((m) => m.chat && (ids.has(m.chat) || ids.has(m.alt))).sort((a, b) => a.ts - b.ts)[0]
    if (!viejo) return null
    const llegaron = new Promise((ok) => {
      avisar = ok
      setTimeout(() => ok(0), 15000).unref()
    })
    await pedirAlTelefono(sock, viejo, Math.min(50, cuantos - total))
    const n = await llegaron
    if (!n) break // no hay más (o el teléfono no respondió)
    total += n
    await new Promise((r) => setTimeout(r, 300)) // que trackMessages termine de escribirlos
  }
  return total
}

// Equivale a sock.fetchMessageHistory, pero con privacy_sensitive: sin ese atributo, WhatsApp ignora el pedido
// en silencio (Baileys 7.2.3 no lo envía; ver WhiskeySockets/Baileys PR #2853).
function pedirAlTelefono(sock, ancla, cuantos) {
  return sock.relayMessage(jidNormalizedUser(sock.authState.creds.me.id), {
    protocolMessage: {
      type: proto.Message.ProtocolMessage.Type.PEER_DATA_OPERATION_REQUEST_MESSAGE,
      peerDataOperationRequestMessage: {
        peerDataOperationRequestType: proto.Message.PeerDataOperationRequestType.HISTORY_SYNC_ON_DEMAND,
        historySyncOnDemandRequest: { chatJid: ancla.chat, oldestMsgFromMe: ancla.fromMe, oldestMsgId: ancla.id, oldestMsgTimestampMs: ancla.ts * 1000, onDemandMsgCount: cuantos },
      },
    },
  }, {
    additionalAttributes: { category: 'peer', push_priority: 'high_force', privacy_sensitive: '1' },
    additionalNodes: [{ tag: 'meta', attrs: { appdata: 'default' } }],
  })
}

// chats: ids del chat (jid y/o lid del contacto, o id del grupo); sin chats, todos. quien: 'mios' | 'suyos' | undefined.
// de: ids (jid y/o lid) de quien envió, para grupos. desde/hasta: segundos epoch.
// q: texto a buscar (cada palabra debe aparecer; ignora mayúsculas y acentos). n: últimos N (0 = todos).
export function consultar({ chats, n = 20, quien, de, desde, hasta, q, noLeidos, soloAdjuntos }) {
  const ids = chats && new Set(chats)
  const autores = de && new Set(de)
  const words = norm(q).split(/\s+/).filter(Boolean)
  const r = [...cargar().values()]
    .filter((m) => m.chat && (!ids || ids.has(m.chat) || ids.has(m.alt)))
    .filter((m) => (quien === 'mios' ? m.fromMe : quien === 'suyos' ? !m.fromMe : true))
    .filter((m) => !autores || autores.has(m.de) || autores.has(m.deAlt))
    .filter((m) => !noLeidos || !m.leido)
    .filter((m) => !soloAdjuntos || m.adjunto)
    .filter((m) => (desde == null || m.ts >= desde) && (hasta == null || m.ts <= hasta))
    .filter((m) => words.every((w) => norm(m.text).includes(w)))
    .sort((a, b) => a.ts - b.ts)
  return n ? r.slice(-n) : r
}

// Un mensaje de esos chats: por id (o su comienzo) o el último (quien: 'mios' | 'suyos' | undefined). Lanza Error si el id es ambiguo.
export function buscarMensaje(chats, { id, quien }) {
  const ms = consultar({ chats, n: 0, quien })
  if (!id) return ms.at(-1)
  const coinciden = ms.filter((m) => m.id.toLowerCase().startsWith(id.toLowerCase()))
  if (coinciden.length > 1) throw new Error(`El id "${id}" coincide con ${coinciden.length} mensajes; usa más caracteres`)
  return coinciden[0]
}

export function marcarLeidos(ids) {
  if (ids.length) appendFileSync(FILE, ids.map((id) => JSON.stringify({ id, leido: true })).join('\n') + '\n')
}
