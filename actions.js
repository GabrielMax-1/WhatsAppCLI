// Acciones sobre un mensaje ya guardado: responder, reaccionar, editar, borrar, fijar, destacar y reenviar.
// `m` es el mensaje tal como lo guarda messages.js ({ id, chat, fromMe, de, ts, text }).

const SEGUNDOS = { '24h': 86400, '7d': 604800, '30d': 2592000 } // duraciones que WhatsApp permite al fijar
export const DURACIONES = Object.keys(SEGUNDOS)

// Ejecuta la acción y devuelve la clave del mensaje enviado (para esperar su confirmación), o undefined si no envía ninguno.
// opciones: texto, quitar, paraMi, por, destino (jid al que reenviar).
export async function ejecutar(sock, accion, m, { texto, quitar, paraMi, por = '24h', destino } = {}) {
  const key = { remoteJid: m.chat, id: m.id, fromMe: m.fromMe, participant: m.de }
  // solo se conserva el texto del mensaje, no el original: sirve para la cita y el reenvío de texto
  const original = { key, message: { conversation: m.text } }
  const enviar = async (jid, contenido, opciones) => (await sock.sendMessage(jid, contenido, opciones))?.key

  switch (accion) {
    case 'responder': return enviar(m.chat, { text: texto }, { quoted: original })
    case 'reaccionar': return enviar(m.chat, { react: { text: quitar ? '' : texto, key } })
    case 'editar': return enviar(m.chat, { text: texto, edit: key })
    case 'borrar':
      if (!paraMi) return enviar(m.chat, { delete: key })
      await sock.chatModify({ clear: { messages: [{ id: m.id, fromMe: m.fromMe, timestamp: String(m.ts) }] } }, m.chat)
      return undefined
    case 'fijar': return enviar(m.chat, { pin: { type: quitar ? 0 : 1, time: SEGUNDOS[por], key } })
    case 'destacar':
      await sock.chatModify({ star: { messages: [{ id: m.id, fromMe: m.fromMe }], star: !quitar } }, m.chat)
      return undefined
    case 'reenviar': return enviar(destino, { forward: original })
    default: throw new Error(`Acción desconocida: ${accion}`)
  }
}
