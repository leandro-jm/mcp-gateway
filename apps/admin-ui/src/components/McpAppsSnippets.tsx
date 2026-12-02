import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import { useT } from '../i18n';
import { mcpAppsSnippets } from '../lib/mcpAppsSnippets';
import { rich } from '../lib/rich';
import { CodeBlock, Tabs } from './ui';

type Tab = 'curl' | 'backend' | 'react' | 'element';

const HINT = {
  curl: 'views.hostHintCurl',
  backend: 'views.hostHintBackend',
  react: 'views.hostHintReact',
  element: 'views.hostHintElement',
} as const;

/** Templates for making the Playground call from a real MCP Apps host (ADR-022). */
export function McpAppsSnippets({ publicUrl, tool, args, argsInvalid }: { publicUrl: string; tool: string; args: Record<string, unknown>; argsInvalid?: boolean }) {
  const t = useT();
  const [tab, setTab] = useState<Tab>('curl');
  const sn = useMemo(() => mcpAppsSnippets({ publicUrl, tool, args }), [publicUrl, tool, args]);
  return (
    <div className="panel" data-testid="playground-host-snippets">
      <div className="panel-head">
        <span className="panel-title">{t('views.hostSnippets')}</span>
        <span className="hint">{t('views.hostSnippetsIntro')}</span>
      </div>
      <Tabs<Tab>
        tabs={[
          { id: 'curl', label: t('views.hostTabCurl') },
          { id: 'backend', label: t('views.hostTabBackend') },
          { id: 'react', label: t('views.hostTabReact') },
          { id: 'element', label: t('views.hostTabElement') },
        ]}
        value={tab}
        onChange={setTab}
      />
      <div className="panel-body stack">
        <p className="hint">{rich(t, HINT[tab], { endpoint: <span className="mono">{sn.endpoint}</span> })}</p>
        {argsInvalid && <p className="hint">{t('views.hostSnippetsInvalidArgs')}</p>}
        <CodeBlock code={sn[tab]} />
        <div className="hint">
          {rich(t, 'views.hostSnippetsToken', { link: <Link to="/tokens">{t('shell.navTokens')}</Link>, env: <span className="mono">MCP_GATEWAY_TOKEN</span> })}
        </div>
        <div className="hint">{t('views.hostSnippetsActiveView')}</div>
      </div>
    </div>
  );
}
