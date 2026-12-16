// Directorio local de contactos y grupos (auth/directorio.json) + búsqueda aproximada.
// WhatsApp no ofrece "listar contactos": llegan como eventos, así que se van guardando aquí.
// Vive dentro de auth/, por lo que logout lo borra junto con las credenciales.
import { AUTH } from './rutas.js'
import { readFileSync, writeFileSync } from 'node:fs'

const FILE = `${AUTH}/directorio.json`
const PN = '@s.whatsapp.net'
const db = (() => { try { return JSON.parse(readFileSync(FILE, 'utf8')) } catch { return {} } })()
const save = () => { try { writeFileSync(FILE, JSON.stringify(db)) } catch { /* sin auth/ aún */ } }
const defined = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v))

// Une datos de un contacto sin pisar con vacíos; si antes solo se conocía su LID y ahora llega el teléfono, fusiona.
function merge(c) {
  const jid = c.jid || (c.id?.endsWith(PN) ? c.id : undefined)
  const lid = c.lid || (c.id?.endsWith('@lid') ? c.id : undefined)
  const key = jid ?? lid
  if (!key) return
  const old = { ...(lid && db[lid]), ...db[key] }
  if (lid && key !== lid) delete db[lid]
  db[key] = { ...old, ...defined({ jid, lid, name: c.name, notify: c.notify ?? c.verifiedName }), tipo: 'contacto' }
}

// Engancha el almacenamiento a los eventos de un socket.
export function track(sock) {
  const upsert = (cs) => { cs?.forEach(merge); save() }
  sock.ev.on('contacts.upsert', upsert)
  sock.ev.on('contacts.update', upsert)
  sock.ev.on('messaging-history.set', ({ contacts }) => upsert(contacts))
  sock.ev.on('messages.upsert', ({ messages }) => upsert(messages
    .filter((m) => m.pushName && !m.key.fromMe)
    .map((m) => {
      // el chat llega con LID y, a veces, con el teléfono en la clave "alt": juntarlos evita duplicar al contacto
      const ids = [m.key.participant ?? m.key.remoteJid, m.key.participantAlt ?? m.key.remoteJidAlt]
      return { id: ids[0], jid: ids.find((i) => i?.endsWith(PN)), lid: ids.find((i) => i?.endsWith('@lid')), notify: m.pushName }
    })
    .filter((c) => !c.id?.endsWith('@g.us'))))
}

// Reemplaza los grupos guardados por los actuales. Sus miembros se guardan como contactos: así se
// conoce el número de quien solo tiene identificador interno (@lid), aunque no su nombre.
export async function syncGroups(sock) {
  for (const k of Object.keys(db)) if (db[k].tipo === 'grupo') delete db[k]
  for (const g of Object.values(await sock.groupFetchAllParticipating())) {
    db[g.id] = { id: g.id, name: g.subject, tipo: 'grupo' }
    g.participants.forEach((p) => merge({ id: p.id, jid: p.jid || p.phoneNumber, lid: p.lid })) // Baileys 7 usa phoneNumber, el 6 jid
  }
  save()
}

// Descarga la agenda completa: WhatsApp la guarda cifrada en la colección de estado "critical_unblock_low".
// Baileys solo pide la copia completa si no tiene versión guardada, así que se borra antes; y deja los
// eventos retenidos en su búfer, por eso el flush.
export async function syncContacts(sock) {
  await sock.authState.keys.set({ 'app-state-sync-version': { critical_unblock_low: null } })
  await sock.resyncAppState(['critical_unblock_low'], true)
  sock.ev.flush()
  save()
}

// Importa contactos de un archivo vCard (.vcf, exportable desde el teléfono o Google Contactos).
// Números sin "+" ni "00" de 10 dígitos reciben `prefijo` (código de país); el resto se toma tal cual.
// shortcut: no lee vCard 2.1 con nombres quoted-printable; si hace falta, exportar como vCard 3.0.
export function importVcf(texto, prefijo = '') {
  let n = 0
  for (const bloque of texto.replace(/\r?\n[ \t]/g, '').split(/BEGIN:VCARD/i).slice(1)) {
    const nombre = /^FN[^:\r\n]*:(.+)$/im.exec(bloque)?.[1].trim()
    if (!nombre) continue
    for (const [, tel] of bloque.matchAll(/^TEL[^:\r\n]*:(.+)$/gim)) {
      let d = tel.replace(/[^\d+]/g, '')
      d = d.startsWith('+') ? d.slice(1) : d.startsWith('00') ? d.slice(2) : d.length === 10 ? prefijo + d : d
      if (d.length < 8) continue
      merge({ id: `${d}${PN}`, name: nombre })
      n++
    }
  }
  save()
  return n
}

export const norm = (s = '') => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()

// tipo: 'contacto' | 'grupo' | undefined (ambos). q: búsqueda; sin q devuelve todo ordenado por nombre.
// Cada palabra de q debe aparecer en nombre, nombre público, número o id; mejor puntaje = más cerca del inicio.
export function list({ tipo, q, todos } = {}) {
  const items = Object.entries(db)
    .filter(([, e]) => (!tipo || e.tipo === tipo) && (todos || e.tipo === 'grupo' || e.name)) // por defecto solo contactos guardados en tu agenda
    .map(([key, e]) => ({
      tipo: e.tipo,
      nombre: e.name ?? e.notify ?? '',
      publico: e.name && e.notify !== e.name ? (e.notify ?? '') : '',
      numero: e.jid?.replace(PN, '') ?? null,
      jid: e.jid,
      lid: e.lid,
      id: e.tipo === 'grupo' ? e.id : (e.jid ?? e.lid ?? key),
    }))
  const words = norm(q).split(/\s+/).filter(Boolean)
  const porNombre = (a, b) => !a.nombre - !b.nombre || norm(a.nombre).localeCompare(norm(b.nombre)) // sin nombre al final
  if (!words.length) return items.sort(porNombre)
  return items
    .map((it) => {
      const hay = [norm(it.nombre), norm(it.publico), it.numero ?? '', norm(it.id)]
      let score = 0
      for (const w of words) {
        const best = Math.max(...hay.map((h) => (h === w ? 100 : h.startsWith(w) ? 80 : h.split(/\s+/).some((p) => p.startsWith(w)) ? 60 : h.includes(w) ? 40 : 0)))
        if (!best) return null
        score += best
      }
      return { it, score }
    })
    .filter(Boolean)
    .sort((a, b) => b.score - a.score || porNombre(a.it, b.it))
    .map((x) => x.it)
}
