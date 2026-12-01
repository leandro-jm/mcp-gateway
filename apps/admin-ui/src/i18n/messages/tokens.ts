import { defineMessages } from '@mcp-gateway/i18n';

/** "Tokens" page (the signed-in user's API tokens). */
export const tokens = defineMessages('tokens', {
  en: {
    'tokens.title': 'Tokens',
    'tokens.subtitle': 'API tokens of {user}. Use them in {header} in MCP clients.',
    'tokens.tabMine': 'My tokens',
    // help popovers
    'tokens.help': "Your API tokens, used by MCP clients as a Bearer token. A token acts as you: it carries your roles and groups, so policies treat it like you. The value is shown only once, when the token is created; the gateway keeps only its hash.\n\nConnected apps lists the apps you approved through OAuth sign-in (Claude, ChatGPT, IDEs). You can disconnect them at any time.",
  },
  'pt-BR': {
    'tokens.title': 'Tokens',
    'tokens.subtitle': 'Tokens de API de {user}. Use em {header} nos clientes MCP.',
    'tokens.tabMine': 'Meus tokens',
    // help popovers
    'tokens.help': "Seus tokens de API, usados por clientes MCP como token Bearer. Um token age como você: carrega seus papéis e grupos, então as políticas o tratam como você. O valor aparece só uma vez, na criação do token; o gateway guarda apenas o hash.\n\nAplicativos conectados lista os apps que você aprovou pelo login OAuth (Claude, ChatGPT, IDEs). Você pode desconectá-los a qualquer momento.",
  },
  es: {
    'tokens.title': 'Tokens',
    'tokens.subtitle': 'Tokens de API de {user}. Úselos en {header} en los clientes MCP.',
    'tokens.tabMine': 'Mis tokens',
    // help popovers
    'tokens.help': "Tus tokens de API, usados por los clientes MCP como token Bearer. Un token actúa como tú: lleva tus roles y grupos, así que las políticas lo tratan como a ti. El valor se muestra solo una vez, al crear el token; el gateway guarda solo su hash.\n\nAplicaciones conectadas lista las apps que aprobaste con el inicio de sesión OAuth (Claude, ChatGPT, IDEs). Puedes desconectarlas en cualquier momento.",
  },
});
