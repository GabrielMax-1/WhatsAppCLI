// Acciones sobre un chat completo (no sobre un mensaje): archivar, silenciar, fijar, marcar leído/no leído, borrar.
const MUTE = { '8h': 8 * 3600 * 1000, '7d': 7 * 86400 * 1000 }
export const SILENCIOS = Object.keys(MUTE)
export const ACCIONES = ['archivar', 'silenciar', 'fijar', 'leido', 'no-leido', 'borrar']

// `ultimo` es el último mensaje guardado del chat (WhatsApp lo usa para sincronizar el estado).
// opciones: quitar (desarchivar / dejar de silenciar / desfijar), por ('8h'|'7d').
export async function ejecutarChat(sock, accion, jid, ultimo, { quitar, por = '8h' } = {}) {
  const key = { remoteJid: jid, id: ultimo.id, fromMe: ultimo.fromMe, participant: ultimo.de }
  const last = { key, messageTimestamp: ultimo.ts }
  const mod = {
    archivar: { archive: !quitar, lastMessages: [last] },
    silenciar: { mute: quitar ? null : MUTE[por] },
    fijar: { pin: !quitar },
    leido: { markRead: true, lastMessages: [last] },
    'no-leido': { markRead: false, lastMessages: [last] },
    borrar: { delete: true, lastMessages: [last] },
  }[accion]
  if (!mod) throw new Error(`Acción desconocida: ${accion}`)
  await sock.chatModify(mod, jid)
}
