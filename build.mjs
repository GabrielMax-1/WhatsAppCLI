// Compila wa4ai:  npm run build        → wa4ai.exe        (Windows x64, Node Single Executable Application)
//                 npm run build:linux  → wa4ai-linux-x64  (Linux x86_64: un solo archivo autoextraíble)
// En ambos casos esbuild junta main.js y sus dependencias en build/app.mjs, que viaja junto al WASM de
// baileys-core (que se lee del disco, junto a su módulo). Al arrancar se extraen a una caché una vez por versión.
import { build } from 'esbuild'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { gunzipSync, gzipSync } from 'node:zlib'
import { NtExecutable, NtExecutableResource } from 'resedit'

const destino = process.argv[2] ?? 'win'
if (!['win', 'linux'].includes(destino)) throw new Error('Uso: node build.mjs [win|linux]')
const NODE = process.version // el Node que se empaqueta es el mismo con el que se compila
const OUT = 'build'
rmSync(OUT, { recursive: true, force: true })
mkdirSync(`${OUT}/wasm`, { recursive: true })

await build({
  entryPoints: ['main.js'],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  outfile: `${OUT}/app.mjs`,
  // dependencias opcionales de Baileys (miniaturas, vistas previas, audio): no se usan; si faltan, Baileys sigue sin ellas
  external: ['sharp', 'jimp', 'link-preview-js', 'audio-decode', 'better-sqlite3'],
  // las dependencias CommonJS empaquetadas llaman a require()
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  logLevel: 'warning',
})
const archivos = { 'app.mjs': `${OUT}/app.mjs` }
for (const v of ['simd', 'nosimd']) {
  copyFileSync(`node_modules/baileys-core/dist/wasm/${v}.wasm`, `${OUT}/wasm/${v}.wasm`)
  archivos[`wasm/${v}.wasm`] = `${OUT}/wasm/${v}.wasm`
}
const hash = createHash('sha256').update(destino).update(NODE)
for (const f of Object.values(archivos)) hash.update(readFileSync(f))
const version = hash.digest('hex').slice(0, 12)

if (destino === 'win') await windows()
else await linux()

async function windows() {
  const EXE = 'wa4ai.exe'
  writeFileSync(`${OUT}/entry.cjs`, `// Arranque de wa4ai.exe (generado por build.mjs)
const sea = require('node:sea'), fs = require('node:fs'), path = require('node:path'), os = require('node:os')
const { pathToFileURL } = require('node:url')
const dir = path.join(process.env.LOCALAPPDATA || os.tmpdir(), 'wa4ai', ${JSON.stringify(version)})
if (!fs.existsSync(path.join(dir, 'listo'))) {
  for (const k of ${JSON.stringify(Object.keys(archivos))}) {
    fs.mkdirSync(path.dirname(path.join(dir, k)), { recursive: true })
    fs.writeFileSync(path.join(dir, k), Buffer.from(sea.getAsset(k)))
  }
  fs.writeFileSync(path.join(dir, 'listo'), '')
}
process.env.WA_AUTH ||= path.join(path.dirname(process.execPath), 'auth') // la sesión vive junto al exe
process.env.WA4AI_EXE = '1'
import(pathToFileURL(path.join(dir, 'app.mjs')).href).catch((e) => { console.error('Error: ' + e.message); process.exit(1) })
`)
  writeFileSync(`${OUT}/sea-config.json`, JSON.stringify({ main: `${OUT}/entry.cjs`, output: `${OUT}/sea.blob`, disableExperimentalSEAWarning: true, assets: archivos }))
  execFileSync(process.execPath, ['--experimental-sea-config', `${OUT}/sea-config.json`], { stdio: 'inherit' })

  // Inyección: lo mismo que hace postject en Windows (que con el node.exe de Node 24 aborta): el blob va como
  // recurso RCDATA "NODE_SEA_BLOB" y se activa el fusible que le dice a Node que arranque en modo SEA.
  if (process.platform !== 'win32') throw new Error('wa4ai.exe se compila desde Windows (usa el node.exe que lo ejecuta)')
  const exe = NtExecutable.from(readFileSync(process.execPath), { ignoreCert: true }) // la firma de node.exe deja de valer al modificarlo
  const res = NtExecutableResource.from(exe)
  const blob = readFileSync(`${OUT}/sea.blob`)
  res.entries.push({ type: 10, id: 'NODE_SEA_BLOB', lang: 0, codepage: 0, bin: blob.buffer.slice(blob.byteOffset, blob.byteOffset + blob.length) })
  res.outputResource(exe)
  const out = Buffer.from(exe.generate())
  const fuse = Buffer.from('NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2:0')
  const at = out.indexOf(fuse)
  if (at < 0 || out.indexOf(fuse, at + 1) >= 0) throw new Error('No encontré el fusible de SEA en node.exe (¿versión de Node sin soporte?)')
  out[at + fuse.length - 1] = '1'.charCodeAt(0)
  writeFileSync(EXE, out)
  console.log(`Listo: ${EXE} (versión ${version})`)
}

// Linux: un script sh con un .tar.gz pegado al final (node oficial + app.mjs + wasm). La primera vez lo extrae
// a ~/.cache/wa4ai/<versión>/ y desde entonces solo ejecuta. No hace falta parchear el binario ELF.
async function linux() {
  const SALIDA = 'wa4ai-linux-x64'
  const node = await nodeLinux()
  const tar = gzipSync(empaquetar([
    ['node', node, 0o755],
    ...Object.entries(archivos).map(([k, f]) => [k, readFileSync(f), 0o644]),
  ]), { level: 9 })
  const lanzador = `#!/bin/sh
# wa4ai para Linux x86_64 (generado por build.mjs): lanzador + Node ${NODE} + programa, en un solo archivo.
set -e
D="\${XDG_CACHE_HOME:-$HOME/.cache}/wa4ai/${version}"
SELF=$(readlink -f "$0")
if [ ! -f "$D/listo" ]; then
  mkdir -p "$D"
  tail -n +$(awk '/^__WA4AI_DATOS__$/ { print NR + 1; exit }' "$SELF") "$SELF" | tar -xzf - -C "$D"
  touch "$D/listo"
fi
export WA_AUTH="\${WA_AUTH:-$(dirname "$SELF")/auth}"   # la sesión vive junto a este archivo
export WA4AI_EXE=1
exec "$D/node" "$D/app.mjs" "$@"
__WA4AI_DATOS__
`
  writeFileSync(SALIDA, Buffer.concat([Buffer.from(lanzador), tar]), { mode: 0o755 })
  // copia con el permiso de ejecución ya puesto, para pasarla a Linux sin chmod (Windows no guarda ese bit)
  writeFileSync(`${SALIDA}.tar.gz`, gzipSync(empaquetar([[SALIDA, readFileSync(SALIDA), 0o755]]), { level: 1 }))
  console.log(`Listo: ${SALIDA} y ${SALIDA}.tar.gz (versión ${version}, Node ${NODE})`)
}

// El binario oficial de Node para linux-x64 (misma versión), verificado con SHASUMS256; queda en build-cache/.
async function nodeLinux() {
  const cache = `build-cache/node-${NODE}-linux-x64`
  if (existsSync(cache)) return readFileSync(cache)
  const base = `https://nodejs.org/dist/${NODE}`
  const nombre = `node-${NODE}-linux-x64.tar.gz`
  console.log(`Descargando ${base}/${nombre}...`)
  const tgz = Buffer.from(await (await fetch(`${base}/${nombre}`)).arrayBuffer())
  const sumas = await (await fetch(`${base}/SHASUMS256.txt`)).text()
  const esperado = sumas.split('\n').find((l) => l.endsWith(`  ${nombre}`))?.split(' ')[0]
  if (!esperado || createHash('sha256').update(tgz).digest('hex') !== esperado) throw new Error(`El checksum de ${nombre} no coincide`)
  const bin = desempaquetar(gunzipSync(tgz)).get(`node-${NODE}-linux-x64/bin/node`)
  if (!bin) throw new Error('No encontré bin/node en el tar de Node')
  mkdirSync('build-cache', { recursive: true })
  writeFileSync(cache, bin)
  return bin
}

// tar (ustar) mínimo: solo archivos regulares, nombres de menos de 100 caracteres.
function empaquetar(entradas) {
  const bloques = []
  for (const [nombre, datos, modo] of entradas) {
    const h = Buffer.alloc(512)
    const campo = (texto, inicio, largo) => h.write(texto, inicio, largo, 'ascii')
    const octal = (n, inicio, largo) => campo(n.toString(8).padStart(largo - 1, '0') + '\0', inicio, largo)
    campo(nombre, 0, 100)
    octal(modo, 100, 8); octal(0, 108, 8); octal(0, 116, 8)
    octal(datos.length, 124, 12); octal(Math.floor(Date.now() / 1000), 136, 12)
    campo('        ', 148, 8); campo('0', 156, 1); campo('ustar\0' + '00', 257, 8)
    campo(h.reduce((s, b) => s + b, 0).toString(8).padStart(6, '0') + '\0 ', 148, 8)
    bloques.push(h, datos, Buffer.alloc((512 - (datos.length % 512)) % 512))
  }
  bloques.push(Buffer.alloc(1024))
  return Buffer.concat(bloques)
}

function desempaquetar(tar) {
  const out = new Map()
  for (let i = 0; i + 512 <= tar.length;) {
    const h = tar.subarray(i, i + 512)
    if (!h[0]) break
    const texto = (a, b) => h.subarray(a, b).toString('ascii').replace(/\0.*$/s, '')
    const largo = parseInt(texto(124, 136).trim() || '0', 8)
    const prefijo = texto(345, 500)
    if (texto(156, 157) === '0' || texto(156, 157) === '') out.set((prefijo ? `${prefijo}/` : '') + texto(0, 100), tar.subarray(i + 512, i + 512 + largo))
    i += 512 + Math.ceil(largo / 512) * 512
  }
  return out
}
