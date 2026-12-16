// Genera el QR de vinculación como PNG en la ruta indicada (se sobrescribe cada vez que WhatsApp renueva el QR).
import QRCode from 'qrcode'
import { mkdirSync, rmSync } from 'node:fs'
import { dirname, resolve } from 'node:path'

// Devuelve { save(texto), remove() } ligado a una ruta de archivo.
export function qrPng(ruta) {
  const file = resolve(ruta)
  return {
    file,
    save: (texto) => {
      mkdirSync(dirname(file), { recursive: true })
      return QRCode.toFile(file, texto, { width: 400, margin: 2 })
    },
    remove: () => rmSync(file, { force: true }),
  }
}
