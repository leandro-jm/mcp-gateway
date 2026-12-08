import { defineMessages } from '../messages';

/** MCP events extension (ADR-032): event type descriptors and `events/*` errors. */
export const events = defineMessages('events', {
  en: {
    'events.approvalTitle': 'Approval updated',
    'events.approvalDescription':
      'Fires when an approval request you made is approved, rejected or expires. Without approvalId it covers all of your requests. After an approval, call the tool again with exactly the same arguments.',
    'events.approvalIdArg': 'Only this approval request (the approvalId returned with APPROVAL_REQUIRED).',
    'events.unknownEvent': 'Unknown event type: {name}.',
    'events.approvalNotFound': 'Approval request not found.',
    'events.invalidParams': 'Invalid params for {method}: {field}.',
    'events.invalidCursor': 'This cursor is not valid here. Start again with cursor null.',
    'events.headerMismatch': 'The Mcp-Name header is missing or does not match params.name.',
    'events.tooManyPolls': 'Too many polls for this user. Wait {seconds} s and follow nextPollMs.',
    'events.tooManyStreams': 'Too many open event streams for this user (limit {max}).',
    'events.serverBusy': 'This server has too many open event streams. Reconnect later.',
    'events.accessRevoked': 'Access to this event stream was revoked.',
    'events.disabled': 'Events were turned off for this tenant.',
  },
  'pt-BR': {
    'events.approvalTitle': 'Aprovação atualizada',
    'events.approvalDescription':
      'Ocorre quando um pedido de aprovação seu é aprovado, rejeitado ou expira. Sem approvalId, cobre todos os seus pedidos. Depois de uma aprovação, chame a tool de novo com exatamente os mesmos argumentos.',
    'events.approvalIdArg': 'Só este pedido de aprovação (o approvalId devolvido com APPROVAL_REQUIRED).',
    'events.unknownEvent': 'Tipo de evento desconhecido: {name}.',
    'events.approvalNotFound': 'Pedido de aprovação não encontrado.',
    'events.invalidParams': 'Parâmetros inválidos em {method}: {field}.',
    'events.invalidCursor': 'Este cursor não é válido aqui. Comece de novo com cursor null.',
    'events.headerMismatch': 'O header Mcp-Name está ausente ou não corresponde a params.name.',
    'events.tooManyPolls': 'Polls demais para este usuário. Aguarde {seconds} s e siga o nextPollMs.',
    'events.tooManyStreams': 'Streams de eventos abertos demais para este usuário (limite {max}).',
    'events.serverBusy': 'Este servidor tem streams de eventos abertos demais. Reconecte mais tarde.',
    'events.accessRevoked': 'O acesso a este stream de eventos foi revogado.',
    'events.disabled': 'Os eventos foram desligados para este tenant.',
  },
  es: {
    'events.approvalTitle': 'Aprobación actualizada',
    'events.approvalDescription':
      'Ocurre cuando una solicitud de aprobación suya se aprueba, se rechaza o expira. Sin approvalId, cubre todas sus solicitudes. Después de una aprobación, llame a la herramienta de nuevo con exactamente los mismos argumentos.',
    'events.approvalIdArg': 'Solo esta solicitud de aprobación (el approvalId devuelto con APPROVAL_REQUIRED).',
    'events.unknownEvent': 'Tipo de evento desconocido: {name}.',
    'events.approvalNotFound': 'Solicitud de aprobación no encontrada.',
    'events.invalidParams': 'Parámetros inválidos en {method}: {field}.',
    'events.invalidCursor': 'Este cursor no es válido aquí. Empiece de nuevo con cursor null.',
    'events.headerMismatch': 'El header Mcp-Name falta o no coincide con params.name.',
    'events.tooManyPolls': 'Demasiados polls para este usuario. Espere {seconds} s y siga nextPollMs.',
    'events.tooManyStreams': 'Demasiados streams de eventos abiertos para este usuario (límite {max}).',
    'events.serverBusy': 'Este servidor tiene demasiados streams de eventos abiertos. Reconecte más tarde.',
    'events.accessRevoked': 'Se revocó el acceso a este stream de eventos.',
    'events.disabled': 'Los eventos se desactivaron para este tenant.',
  },
});
