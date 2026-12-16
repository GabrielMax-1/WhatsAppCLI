// Administración de grupos (la mayoría de acciones exigen ser admin del grupo).
export const ACCIONES = ['crear', 'info', 'nombre', 'descripcion', 'agregar', 'quitar', 'admin', 'quitar-admin', 'modo', 'agregan', 'enlace', 'unirse', 'solicitudes', 'efimeros', 'salir']
export const MODOS = { 'solo-admins-escriben': 'announcement', 'todos-escriben': 'not_announcement', 'solo-admins-ajustes': 'locked', 'todos-ajustes': 'unlocked' }
export const EFIMEROS = { off: 0, '24h': 86400, '7d': 604800, '90d': 7776000 }

// id con el que el grupo conoce a esa persona (teléfono o LID), para quitar/promover/aprobar
const enGrupo = (meta, c) => {
  const ids = [c.jid, c.lid].filter(Boolean)
  return meta.participants.find((p) => [p.id, p.phoneNumber, p.lid, p.jid].some((x) => x && ids.includes(x)))?.id
}

// personas: contactos resueltos ({jid, lid, nombre, numero}). Devuelve las líneas a imprimir.
export async function ejecutarGrupo(sock, accion, gid, { texto, personas = [], valor, revocar } = {}) {
  const meta = gid && !['crear', 'unirse'].includes(accion) ? await sock.groupMetadata(gid) : undefined
  const etiqueta = (c) => c.nombre || c.numero || c.lid
  const cambiar = async (act) => {
    const ids = personas.map((c) => (act === 'add' ? c.jid ?? c.lid : enGrupo(meta, c)))
    const fuera = personas.filter((_, i) => !ids[i])
    if (fuera.length) throw new Error(`No están en el grupo: ${fuera.map(etiqueta).join(', ')}`)
    const rs = await sock.groupParticipantsUpdate(gid, ids, act)
    return rs.map((r, i) => `${etiqueta(personas[i] ?? {})}: ${String(r.status) === '200' ? 'ok' : `error ${r.status}`}`)
  }
  switch (accion) {
    case 'crear': {
      const g = await sock.groupCreate(texto, personas.map((c) => c.jid ?? c.lid))
      return [`Grupo creado: ${g.id ?? g.gid}`]
    }
    case 'info': return [
      `${meta.subject}  (${meta.id})`, meta.desc ? `Descripción: ${meta.desc}` : null,
      `Escriben: ${meta.announce ? 'solo admins' : 'todos'} · Ajustes: ${meta.restrict ? 'solo admins' : 'todos'} · Agregan: ${meta.memberAddMode ? 'todos' : 'solo admins'} · Aprobación: ${meta.joinApprovalMode ? 'sí' : 'no'}`,
      `Miembros (${meta.participants.length}):`,
      ...meta.participants.map((p) => `  ${p.admin ? `[${p.admin}] ` : ''}${p.phoneNumber ?? p.id}`),
    ].filter(Boolean)
    case 'nombre': await sock.groupUpdateSubject(gid, texto); return []
    case 'descripcion': await sock.groupUpdateDescription(gid, texto); return []
    case 'agregar': return cambiar('add')
    case 'quitar': return cambiar('remove')
    case 'admin': return cambiar('promote')
    case 'quitar-admin': return cambiar('demote')
    case 'modo': await sock.groupSettingUpdate(gid, MODOS[valor]); return []
    case 'agregan': await sock.groupMemberAddMode(gid, valor === 'todos' ? 'all_member_add' : 'admin_add'); return []
    case 'enlace': {
      const code = revocar ? await sock.groupRevokeInvite(gid) : await sock.groupInviteCode(gid)
      return [`https://chat.whatsapp.com/${code}`]
    }
    case 'unirse': return [`Unido: ${await sock.groupAcceptInvite(texto)}`]
    case 'solicitudes': {
      if (!personas.length) {
        const rs = await sock.groupRequestParticipantsList(gid)
        return rs.length ? rs.map((r) => r.phone_number ?? r.jid) : ['Sin solicitudes']
      }
      const ids = personas.map((c) => c.jid ?? c.lid)
      await sock.groupRequestParticipantsUpdate(gid, ids, valor)
      return []
    }
    case 'efimeros': await sock.groupToggleEphemeral(gid, EFIMEROS[valor]); return []
    case 'salir': await sock.groupLeave(gid); return []
    default: throw new Error(`Acción desconocida: ${accion}`)
  }
}
