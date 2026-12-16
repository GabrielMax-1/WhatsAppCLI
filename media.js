// Adjuntos: armar el contenido a enviar desde un archivo y descargar los que llegan en un mensaje.
import { existsSync, statSync, mkdirSync, writeFileSync } from 'node:fs'
import { extname, basename, join, resolve } from 'node:path'
import { downloadMediaMessage } from '@whiskeysockets/baileys'
import pino from 'pino'

// extensión -> mimetype, por tipo de mensaje. Lo que no esté aquí se envía como documento.
const MEDIA = {
  image: { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' },
  video: { mp4: 'video/mp4', mov: 'video/quicktime', '3gp': 'video/3gpp' },
  audio: { ogg: 'audio/ogg; codecs=opus', opus: 'audio/ogg; codecs=opus', mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', wav: 'audio/wav' },
}
const DOCUMENTOS = {
  pdf: 'application/pdf', txt: 'text/plain', csv: 'text/csv', zip: 'application/zip',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
}

// Contenido para sock.sendMessage. Lanza Error si el archivo no existe.
// documento: enviar como documento aunque sea imagen/video/audio. unaVez: ver una sola vez (imagen, video, audio).
export function contenidoDeArchivo(ruta, { caption, documento, unaVez } = {}) {
  const f = resolve(ruta)
  if (!existsSync(f) || !statSync(f).isFile()) throw new Error(`No existe el archivo: ${ruta}`)
  const ext = extname(f).slice(1).toLowerCase()
  const tipo = documento ? undefined : Object.keys(MEDIA).find((t) => MEDIA[t][ext])
  const archivo = { url: f } // Baileys lo lee en streaming, sin cargarlo entero en memoria
  if (!tipo) return { document: archivo, fileName: basename(f), mimetype: DOCUMENTOS[ext] ?? 'application/octet-stream', ...(caption && { caption }) }
  return {
    [tipo]: archivo,
    mimetype: MEDIA[tipo][ext],
    ...(tipo !== 'audio' && caption && { caption }),
    ...(tipo === 'audio' && /^(ogg|opus)$/.test(ext) && { ptt: true }), // ogg/opus se envía como nota de voz
    ...(unaVez && { viewOnce: true }),
  }
}

const CLAVE = { imagen: 'imageMessage', video: 'videoMessage', audio: 'audioMessage', documento: 'documentMessage', sticker: 'stickerMessage' }
const EXTENSION = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'video/mp4': 'mp4', 'audio/ogg': 'ogg', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'application/pdf': 'pdf' }

// Descarga el adjunto de un mensaje guardado (m.adjunto) en `carpeta` y devuelve la ruta del archivo.
// Necesita conexión: si el archivo ya no está en los servidores, Baileys le pide al teléfono que lo vuelva a subir.
export async function descargar(sock, m, carpeta) {
  const a = m.adjunto
  const bytes = (b64) => (b64 ? Buffer.from(b64, 'base64') : undefined)
  const msg = {
    key: { remoteJid: m.chat, id: m.id, fromMe: m.fromMe, participant: m.de },
    message: { [CLAVE[a.tipo]]: { url: a.url, directPath: a.directPath, mediaKey: bytes(a.mediaKey), fileEncSha256: bytes(a.fileEncSha256), fileSha256: bytes(a.fileSha256), fileLength: a.fileLength, mimetype: a.mimetype } },
  }
  const datos = await downloadMediaMessage(msg, 'buffer', {}, { logger: pino({ level: 'silent' }), reuploadRequest: sock.updateMediaMessage })
  // el nombre de archivo lo elige quien lo envió: se queda solo con el nombre, sin rutas ni caracteres raros
  const limpio = a.fileName && basename(a.fileName.replace(/\\/g, '/')).replace(/[<>:"|?*\x00-\x1f]/g, '_')
  const ext = EXTENSION[a.mimetype?.split(';')[0]] ?? a.mimetype?.split('/')[1]?.split(';')[0] ?? 'bin'
  const fecha = new Date(m.ts * 1000).toLocaleString('sv-SE').slice(0, 16).replace(/[-: ]/g, '')
  mkdirSync(carpeta, { recursive: true })
  const destino = join(resolve(carpeta), `${fecha}_${limpio ?? `${m.id}.${ext}`}`)
  writeFileSync(destino, datos)
  return destino
}
