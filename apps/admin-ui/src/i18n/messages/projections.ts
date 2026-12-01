import { defineMessages } from '@mcp-gateway/i18n';

/** Projections page (per-tool projection overview). */
export const projections = defineMessages('projections', {
  en: {
    'projections.title': 'Projections',
    'projections.subtitle': 'Reduce the context: choose the fields the agent receives. Edit and preview them in the tool details.',
    'projections.tabTools': 'Tools',
    'projections.colProjection': 'Projection',
    'projections.colInclude': 'Include',
    'projections.colLimits': 'Limits',
    'projections.maxItems': '{count, plural, one {# item} other {# items}}',
    // help popovers
    'projections.help': "Projections trim tool responses to the fields the agent actually needs, saving context and tokens: include only some fields and cap how many items lists return.\n\nThis page lists the projection of each tool. To edit one and preview how many bytes it saves, open the tool and go to its Projection tab.",
  },
  'pt-BR': {
    'projections.title': 'Projections',
    'projections.subtitle': 'Reduza o contexto: escolha os campos que o agente recebe. Edite e pré-visualize no detalhe da tool.',
    'projections.tabTools': 'Tools',
    'projections.colProjection': 'Projeção',
    'projections.colInclude': 'Include',
    'projections.colLimits': 'Limites',
    'projections.maxItems': '{count, plural, one {# item} other {# itens}}',
    // help popovers
    'projections.help': "Projeções reduzem as respostas das tools aos campos de que o agente realmente precisa, economizando contexto e tokens: inclua só alguns campos e limite quantos itens as listas retornam.\n\nEsta página lista a projeção de cada tool. Para editar uma e ver quantos bytes ela economiza, abra a tool e vá à aba Projeção.",
  },
  es: {
    'projections.title': 'Proyecciones',
    'projections.subtitle': 'Reduzca el contexto: elija los campos que recibe el agente. Edítelos y previsualícelos en el detalle de la tool.',
    'projections.tabTools': 'Tools',
    'projections.colProjection': 'Proyección',
    'projections.colInclude': 'Include',
    'projections.colLimits': 'Límites',
    'projections.maxItems': '{count, plural, one {# elemento} other {# elementos}}',
    // help popovers
    'projections.help': "Las proyecciones recortan las respuestas de las tools a los campos que el agente realmente necesita, ahorrando contexto y tokens: incluye solo algunos campos y limita cuántos elementos devuelven las listas.\n\nEsta página lista la proyección de cada tool. Para editar una y ver cuántos bytes ahorra, abre la tool y ve a su pestaña Proyección.",
  },
});
