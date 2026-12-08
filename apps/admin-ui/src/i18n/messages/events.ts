import { defineMessages } from '@mcp-gateway/i18n';

/** Settings → Events: the MCP events extension of the tenant (ADR-032). */
export const events = defineMessages('events', {
  en: {
    'events.tab': 'Events',
    'events.panel': 'MCP events',
    'events.help':
      "MCP events let an agent learn that something happened without calling a tool in a loop. Today the gateway publishes one event, gateway_approval_updated: the agent finds out when an approval it asked for was approved, rejected or expired.\n\nOnly clients on the 2026-07-28 spec that support the events extension use it, by poll or by stream. Each user only ever receives events about their own requests.",
    'events.intro': 'Off by default. When on, the gateway advertises the events extension to 2026-07-28 clients and serves poll and stream.',
    'events.enabled': 'Publish MCP events for this tenant',
    'events.pollInterval': 'Recommended poll interval (seconds)',
    'events.pollIntervalHint': 'Sent as nextPollMs. Between 1 and 300.',
    'events.pollsPerMinute': 'Polls per user per minute',
    'events.pollsPerMinuteHint': 'Separate from the tool rate limits.',
    'events.maxStreams': 'Open streams per user',
    'events.maxStreamsHint': 'Each replica also caps its total (EVENTS_MAX_STREAMS_PER_REPLICA).',
  },
  'pt-BR': {
    'events.tab': 'Eventos',
    'events.panel': 'Eventos MCP',
    'events.help':
      'Os eventos MCP deixam um agente saber que algo aconteceu sem chamar uma tool em loop. Hoje o gateway publica um evento, gateway_approval_updated: o agente fica sabendo quando uma aprovação que pediu foi aprovada, rejeitada ou expirou.\n\nSó clientes da spec 2026-07-28 que suportam a extensão de eventos usam isso, por poll ou por stream. Cada usuário só recebe eventos dos próprios pedidos.',
    'events.intro': 'Desligado por padrão. Ligado, o gateway anuncia a extensão de eventos a clientes 2026-07-28 e atende poll e stream.',
    'events.enabled': 'Publicar eventos MCP neste tenant',
    'events.pollInterval': 'Intervalo de poll recomendado (segundos)',
    'events.pollIntervalHint': 'Enviado como nextPollMs. Entre 1 e 300.',
    'events.pollsPerMinute': 'Polls por usuário por minuto',
    'events.pollsPerMinuteHint': 'Separado dos limites de chamadas de tools.',
    'events.maxStreams': 'Streams abertos por usuário',
    'events.maxStreamsHint': 'Cada réplica também limita o total (EVENTS_MAX_STREAMS_PER_REPLICA).',
  },
  es: {
    'events.tab': 'Eventos',
    'events.panel': 'Eventos MCP',
    'events.help':
      'Los eventos MCP permiten que un agente sepa que algo ocurrió sin llamar a una herramienta en bucle. Hoy el gateway publica un evento, gateway_approval_updated: el agente se entera cuando una aprobación que pidió fue aprobada, rechazada o expiró.\n\nSolo los clientes de la spec 2026-07-28 que admiten la extensión de eventos lo usan, por poll o por stream. Cada usuario solo recibe eventos de sus propias solicitudes.',
    'events.intro': 'Desactivado por defecto. Activado, el gateway anuncia la extensión de eventos a clientes 2026-07-28 y atiende poll y stream.',
    'events.enabled': 'Publicar eventos MCP en este tenant',
    'events.pollInterval': 'Intervalo de poll recomendado (segundos)',
    'events.pollIntervalHint': 'Se envía como nextPollMs. Entre 1 y 300.',
    'events.pollsPerMinute': 'Polls por usuario por minuto',
    'events.pollsPerMinuteHint': 'Separado de los límites de llamadas de herramientas.',
    'events.maxStreams': 'Streams abiertos por usuario',
    'events.maxStreamsHint': 'Cada réplica también limita el total (EVENTS_MAX_STREAMS_PER_REPLICA).',
  },
});
