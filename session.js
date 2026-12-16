// Manejo de sesión: existe / iniciar / cerrar. Credenciales en ./auth
import { AUTH } from './rutas.js'
import makeWASocket, { useMultiFileAuthState, DisconnectReason, fetchLatestBaileysVersion, Browsers } from '@whiskeysockets/baileys'
import { track } from './contacts.js'
import { trackMessages } from './messages.js'
import qrcode from 'qrcode-terminal'
import pino from 'pino'
import { readFileSync, rmSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'

// libsignal escribe sus avisos internos con console.*; son ruido (mensajes viejos que no puede descifrar). Lo demás se deja pasar.
const RUIDO = /^(Closing session|Opening session|Removing old closed session|Failed to decrypt|Session error)/
for (const nivel of ['info', 'warn', 'error']) {
  const orig = console[nivel].bind(console)
  console[nivel] = (...a) => { if (!(typeof a[0] === 'string' && RUIDO.test(a[0]))) orig(...a) }
}

const DIR = AUTH
// Borra todas las credenciales y datos locales (también deja limpio un vínculo a medias o dañado).
export const reset = () => rmSync(DIR, { recursive: true, force: true })

// Devuelve el id de la cuenta vinculada o null (creds.json existe antes de escanear el QR, por eso se mira `me`).
export function exists() {
  try { return JSON.parse(readFileSync(`${DIR}/creds.json`, 'utf8')).me?.id ?? null } catch { return null }
}

// Las credenciales se escriben en serie y close() espera a que terminen: si el proceso muere a mitad de
// una escritura, creds.json queda vacío y se pierde la sesión.
let escribiendo = Promise.resolve()

// Cierra el socket sin dejar escrituras a medias; úsalo antes de terminar el programa.
export async function close(sock) {
  sock.ev.flush() // Baileys puede tener eventos retenidos (p. ej. contactos); que lleguen antes de cerrar
  sock.end()
  await escribiendo
  await sleep(500) // claves de cifrado que Baileys escribe por su cuenta
}

// Abre el socket; si no hay sesión llama a onQr(texto) con cada QR (por defecto lo dibuja en la terminal).
// Reconecta solo mientras no se haya abierto (tras escanear el QR WhatsApp fuerza un reinicio).
// Rechaza si la sesión fue cerrada desde el móvil.
export async function connect(onQr = (q) => qrcode.generate(q, { small: true })) {
  const { state, saveCreds } = await useMultiFileAuthState(DIR)
  const { version } = await fetchLatestBaileysVersion()
  let opened = false
  return new Promise((resolve, reject) => {
    // Solo al vincular: WhatsApp decide cuánto historial enviar según el dispositivo que se registra, y solo
    // lo envía esa vez. Con Desktop y syncFullHistory manda mucho más. En una sesión ya vinculada estas
    // opciones hacían que la conexión no se abriera, por eso no se aplican.
    const vincular = state.creds.me ? {} : { browser: Browsers.macOS('Desktop'), syncFullHistory: true }
    // shouldSyncHistoryMessage: Baileys 7 descarta por defecto los lotes FULL (el historial completo); se aceptan todos.
    const sock = makeWASocket({ version, auth: state, logger: pino({ level: 'silent' }), shouldSyncHistoryMessage: () => true, ...vincular })
    sock.ev.on('creds.update', () => { escribiendo = escribiendo.then(saveCreds).catch(() => {}) })
    track(sock)
    trackMessages(sock)
    sock.ev.on('connection.update', ({ connection, lastDisconnect, qr }) => {
      if (qr) Promise.resolve(onQr(qr)).catch(reject)
      if (connection === 'open') { opened = true; resolve(sock) }
      if (connection === 'close' && !opened) {
        if (lastDisconnect?.error?.output?.statusCode === DisconnectReason.loggedOut) {
          reset()
          reject(new Error('Sesión cerrada desde el teléfono; credenciales borradas'))
        } else connect(onQr).then(resolve, reject)
      }
    })
  })
}

// Desvincula el dispositivo en WhatsApp y borra las credenciales locales.
export async function logout() {
  // sin cuenta vinculada no hay nada que desvincular (y connect() mostraría un QR); solo se limpia
  if (!exists()) return reset()
  try { await (await connect()).logout() } finally { reset() }
}
