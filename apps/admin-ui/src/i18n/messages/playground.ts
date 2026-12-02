import { defineMessages } from '@mcp-gateway/i18n';

/** Playground page: calls a tool as a simulated subject and compares final × raw. */
export const playground = defineMessages('playground', {
  en: {
    'playground.title': 'Playground',
    'playground.subtitle': 'Call a tool as a simulated subject and see exactly what the agent receives.',
    'playground.tabCall': 'Call',
    'playground.request': 'Request',
    'playground.claimsHint': 'E.g. {example} for policy conditions',
    'playground.claims': 'Claims',
    'playground.invalidClaims': 'invalid claims: {error}',
    'playground.artifact': 'artifact',
    'playground.finalLabel': 'Final — what the agent receives',
    'playground.rawLabel': 'Raw — upstream',
    'playground.rawLabelRestricted': 'Raw — upstream (gateway-admin only)',
    'playground.rawUnavailable': 'Available to gateway-admin only.',
    'playground.diffTitle': 'Differences (raw → final)',
    'playground.diffLegend': 'red: removed/masked · green: as it came out',
    // help popovers
    'playground.help': "Call a tool as a simulated subject (user, roles, groups and claims) and see exactly what the agent would receive: the policy decision, the PII redacted, the projection applied and the differences between the raw upstream response and the final one.\n\nUse it to check a tool and its policies before connecting a real agent. The call goes to the real upstream API.\n\nWith \"Simulate a client with MCP Apps\" on, you also get templates (curl, Node backend, React, web component) that make the same call from your own MCP Apps host.",
  },
  'pt-BR': {
    'playground.title': 'Playground',
    'playground.subtitle': 'Chame uma tool como um sujeito simulado e veja exatamente o que o agente recebe.',
    'playground.tabCall': 'Chamada',
    'playground.request': 'Requisição',
    'playground.claimsHint': 'Ex.: {example} para condições de política',
    'playground.claims': 'Claims',
    'playground.invalidClaims': 'claims inválidas: {error}',
    'playground.artifact': 'artefato',
    'playground.finalLabel': 'Final — o que o agente recebe',
    'playground.rawLabel': 'Bruta — upstream',
    'playground.rawLabelRestricted': 'Bruta — upstream (só gateway-admin)',
    'playground.rawUnavailable': 'Disponível apenas para gateway-admin.',
    'playground.diffTitle': 'Diferenças (bruta → final)',
    'playground.diffLegend': 'vermelho: removido/mascarado · verde: como saiu',
    // help popovers
    'playground.help': "Chame uma tool como um sujeito simulado (usuário, papéis, grupos e claims) e veja exatamente o que o agente receberia: a decisão da política, a PII redigida, a projeção aplicada e as diferenças entre a resposta bruta da API e a final.\n\nUse para conferir uma tool e suas políticas antes de conectar um agente real. A chamada vai para a API de origem de verdade.\n\nCom \"Simular cliente com MCP Apps\" marcado, aparecem também templates (curl, backend Node, React, web component) que fazem a mesma chamada a partir do seu próprio host MCP Apps.",
  },
  es: {
    'playground.title': 'Playground',
    'playground.subtitle': 'Llame a una tool como un sujeto simulado y vea exactamente lo que recibe el agente.',
    'playground.tabCall': 'Llamada',
    'playground.request': 'Solicitud',
    'playground.claimsHint': 'Ej.: {example} para condiciones de policy',
    'playground.claims': 'Claims',
    'playground.invalidClaims': 'claims no válidas: {error}',
    'playground.artifact': 'artefacto',
    'playground.finalLabel': 'Final — lo que recibe el agente',
    'playground.rawLabel': 'Sin procesar — upstream',
    'playground.rawLabelRestricted': 'Sin procesar — upstream (solo gateway-admin)',
    'playground.rawUnavailable': 'Disponible solo para gateway-admin.',
    'playground.diffTitle': 'Diferencias (sin procesar → final)',
    'playground.diffLegend': 'rojo: eliminado/enmascarado · verde: cómo salió',
    // help popovers
    'playground.help': "Llama a una tool como un sujeto simulado (usuario, roles, grupos y claims) y ve exactamente lo que recibiría el agente: la decisión de la política, la PII redactada, la proyección aplicada y las diferencias entre la respuesta bruta de la API y la final.\n\nÚsalo para verificar una tool y sus políticas antes de conectar un agente real. La llamada va a la API de origen real.\n\nCon \"Simular cliente con MCP Apps\" activado, también aparecen plantillas (curl, backend Node, React, web component) que hacen la misma llamada desde su propio host MCP Apps.",
  },
});
