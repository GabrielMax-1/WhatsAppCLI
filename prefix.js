// Mensajes tuyos que empiezan con un prefijo (p. ej. "ia:"), para que una IA los recoja como órdenes.
// Recuerda cuáles ya entregó por prefijo en auth/prefijos.json, así cada llamada devuelve solo los nuevos.
import { AUTH } from './rutas.js'
import { readFileSync, writeFileSync } from 'node:fs'
import { consultar } from './messages.js'
import { norm } from './contacts.js'

const FILE = `${AUTH}/prefijos.json`
const leer = () => { try { return JSON.parse(readFileSync(FILE, 'utf8')) } catch { return {} } }

// Quita el prefijo (sin distinguir mayúsculas ni acentos) del texto, o devuelve null si no lo lleva.
// En adjuntos el texto guardado es "[imagen] pie de foto": se mira el pie.
export function sinPrefijo(m, prefijo) {
  const t = (m.adjunto ? m.text.replace(/^\[[^\]]+\]\s*/, '') : m.text).trimStart()
  return norm(t.slice(0, prefijo.length)) === norm(prefijo) ? t.slice(prefijo.length).trim() : null
}

// todos: incluye los ya entregados.
export function conPrefijo(prefijo, { todos } = {}) {
  const vistos = new Set(leer()[norm(prefijo)] ?? [])
  return consultar({ n: 0, quien: 'mios' })
    .filter((m) => (todos || !vistos.has(m.id)) && sinPrefijo(m, prefijo) !== null)
    .map((m) => ({ ...m, orden: sinPrefijo(m, prefijo) }))
}

export function marcarEntregados(prefijo, ids) {
  if (!ids.length) return
  const db = leer()
  db[norm(prefijo)] = [...new Set([...(db[norm(prefijo)] ?? []), ...ids])]
  writeFileSync(FILE, JSON.stringify(db))
}

