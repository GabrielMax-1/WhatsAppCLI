// Dónde viven la sesión y los datos. wa4ai.exe la fija junto al ejecutable (WA_AUTH); con node, ./auth.
export const AUTH = process.env.WA_AUTH || 'auth'
// Cómo se invoca este programa, para los mensajes de ayuda.
export const CLI = process.env.WA4AI_EXE ? 'wa4ai' : 'node main.js'
