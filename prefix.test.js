// Prueba de sinPrefijo: node prefix.test.js
import { strict as assert } from 'node:assert'
import { sinPrefijo } from './prefix.js'
assert.equal(sinPrefijo({ text: 'IA: haz algo' }, 'ia:'), 'haz algo')
assert.equal(sinPrefijo({ text: '  ía:x' }, 'ia:'), 'x')
assert.equal(sinPrefijo({ text: 'hola ia: no' }, 'ia:'), null)
assert.equal(sinPrefijo({ text: '[imagen] ia: mira', adjunto: {} }, 'ia:'), 'mira')
assert.equal(sinPrefijo({ text: '[imagen]', adjunto: {} }, 'ia:'), null)
console.log('ok')
