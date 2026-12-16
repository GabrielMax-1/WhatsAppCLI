// Genera el QR de vinculación como PNG en la ruta indicada (se sobrescribe cada vez que WhatsApp renueva el QR).
import QRCode from 'qrcode'
import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'

// Devuelve { save(texto), remove() } ligado a una ruta de archivo.
export function qrPng(ruta) {
  const file = resolve(ruta)
  return {
    file,
    save: async (texto) => {
      mkdirSync(dirname(file), { recursive: true })
      // se escribe aparte y se renombra: quien espera el archivo nunca lo ve a medias (vacío)
      writeFileSync(`${file}.tmp`, await QRCode.toBuffer(texto, { width: 400, margin: 2 }))
      renameSync(`${file}.tmp`, file)
    },
    remove: () => rmSync(file, { force: true }),
  }
}
