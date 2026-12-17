// Prueba del servidor MCP (solo herramientas de lectura sin conexión; no envía nada): node mcp.test.js
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import assert from 'node:assert/strict'

const c = new Client({ name: 'test', version: '1' })
await c.connect(new StdioClientTransport({ command: process.execPath, args: ['mcp.js', '--stdio'] }))
const { tools } = await c.listTools()
assert.equal(tools.length, 15)
const llamar = (name, args = {}) => c.callTool({ name, arguments: args })
const st = await llamar('status')
assert.match(st.content[0].text, /Sesión iniciada|Sin sesión/)
const ch = await llamar('chats', { n: 2 })
assert.ok(Array.isArray(JSON.parse(ch.content[0].text)))
assert.ok((await llamar('logout', { confirmar: false })).isError) // sin confirmar no llega al CLI
assert.ok((await llamar('send', { chat: 'x' })).isError)         // falta texto: rechazado por el esquema
// send con adjuntos: todo esto se rechaza antes de conectar a WhatsApp
const rechazo = async (adjuntos) => { const r = await llamar('send', { chat: 'x', adjuntos }); assert.ok(r.isError); return r.content[0].text }
assert.match(await rechazo([{ nombre: 'a.png' }]), /base64 o url/)
assert.match(await rechazo([{ nombre: 'a.png', url: 'http://example.com/a.png' }]), /https/)
assert.match(await rechazo([{ nombre: 'a.png', url: 'https://localhost/a.png' }]), /privada/)
assert.match(await rechazo([{ nombre: 'a.png', base64: '' }]), /base64 o url/)
const mal = await llamar('send', { chat: 'x', texto: 'hola', imagen: 'abc' }) // parámetro inventado: no debe enviarse solo el texto
assert.ok(mal.isError && /imagen|unrecognized/i.test(mal.content[0].text), mal.content[0].text)
await c.close()
console.log('ok')
