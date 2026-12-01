import { defineMessages } from '@mcp-gateway/i18n';

/** Drift inbox page. */
export const drift = defineMessages('drift', {
  en: {
    'drift.title': 'Drift inbox',
    'drift.subtitle': 'Changes detected in the specs: new operations, compatible changes, breaking changes and removals.',
    'drift.breaking': 'Breaking',
    'drift.tabInbox': 'Inbox',
    'drift.acknowledged': 'Event acknowledged',
    'drift.pendingOnly': 'pending only',
    'drift.kindFilter': 'Drift kind',
    'drift.allKinds': 'all kinds',
    'drift.count': '{count, plural, one {# event} other {# events}}',
    'drift.colKind': 'Kind',
    'drift.acknowledgedBy': 'ok · {user}',
    'drift.acknowledge': 'Acknowledge',
    'drift.empty': 'Nothing pending. 🎯',
    // help popovers
    'drift.help': "When a crawl finds that the spec of a source changed, the change lands here: new operations, compatible changes, breaking changes and removals. Breaking changes and removals can affect tools that agents already use.\n\nReview each event, adjust the affected tools and policies, then acknowledge it to clear the inbox. Each acknowledgment records who made it.",
  },
  'pt-BR': {
    'drift.title': 'Drift inbox',
    'drift.subtitle': 'Mudanças detectadas nas specs: novas operações, mudanças compatíveis, breaking e remoções.',
    'drift.breaking': 'Breaking',
    'drift.tabInbox': 'Inbox',
    'drift.acknowledged': 'Evento reconhecido',
    'drift.pendingOnly': 'só pendentes',
    'drift.kindFilter': 'Tipo de drift',
    'drift.allKinds': 'todos os tipos',
    'drift.count': '{count, plural, one {# evento} other {# eventos}}',
    'drift.colKind': 'Tipo',
    'drift.acknowledgedBy': 'ok · {user}',
    'drift.acknowledge': 'Reconhecer',
    'drift.empty': 'Nada pendente. 🎯',
    // help popovers
    'drift.help': "Quando um crawl encontra mudança na spec de uma fonte, a mudança chega aqui: operações novas, mudanças compatíveis, mudanças que quebram e remoções. Mudanças que quebram e remoções podem afetar tools que os agentes já usam.\n\nRevise cada evento, ajuste as tools e políticas afetadas e depois reconheça-o para limpar a caixa. Cada reconhecimento registra quem o fez.",
  },
  es: {
    'drift.title': 'Bandeja de drift',
    'drift.subtitle': 'Cambios detectados en las specs: nuevas operaciones, cambios compatibles, breaking y eliminaciones.',
    'drift.breaking': 'Breaking',
    'drift.tabInbox': 'Bandeja',
    'drift.acknowledged': 'Evento reconocido',
    'drift.pendingOnly': 'solo pendientes',
    'drift.kindFilter': 'Tipo de drift',
    'drift.allKinds': 'todos los tipos',
    'drift.count': '{count, plural, one {# evento} other {# eventos}}',
    'drift.colKind': 'Tipo',
    'drift.acknowledgedBy': 'ok · {user}',
    'drift.acknowledge': 'Reconocer',
    'drift.empty': 'Nada pendiente. 🎯',
    // help popovers
    'drift.help': "Cuando un crawl encuentra que la spec de una fuente cambió, el cambio llega aquí: operaciones nuevas, cambios compatibles, cambios que rompen y eliminaciones. Los cambios que rompen y las eliminaciones pueden afectar tools que los agentes ya usan.\n\nRevisa cada evento, ajusta las tools y políticas afectadas y luego reconócelo para limpiar la bandeja. Cada reconocimiento registra quién lo hizo.",
  },
});
