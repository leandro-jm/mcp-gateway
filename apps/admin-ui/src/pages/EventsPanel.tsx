import { useMutation } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { api } from '../api/client';
import type { EventSettings } from '../api/types';
import { TextSkeleton } from '../components/Skeleton';
import { useToast } from '../components/toast';
import { ErrorBox, Field } from '../components/ui';
import { useT } from '../i18n';
import { useInvalidate, useTenantQuery } from '../lib/hooks';

/** Settings → Events (ADR-032): turn the MCP events extension on and set its limits. */
export function EventsPanel() {
  const t = useT();
  const toast = useToast();
  const invalidate = useInvalidate();
  const settings = useTenantQuery<EventSettings>(['settings', 'events'], '/settings/events');
  const [form, setForm] = useState<EventSettings | null>(null);
  useEffect(() => {
    if (settings.data) setForm(settings.data);
  }, [settings.data]);
  const save = useMutation({
    mutationFn: (body: EventSettings) => api<EventSettings>('/settings/events', { method: 'PUT', body }),
    onSuccess: () => {
      toast('ok', t('settings.saved'));
      void invalidate('settings');
    },
  });
  if (!form) {
    if (settings.error) return <div className="content"><ErrorBox error={settings.error} /></div>;
    return (
      <div className="content" style={{ maxWidth: 760 }}>
        <div className="panel">
          <div className="panel-body">
            <TextSkeleton lines={5} />
          </div>
        </div>
      </div>
    );
  }
  const set = (patch: Partial<EventSettings>) => setForm({ ...form, ...patch });
  const int = (v: string, min: number) => Math.max(min, Math.trunc(Number(v)) || min);
  return (
    <div className="content" style={{ maxWidth: 760 }}>
      <div className="panel">
        <div className="panel-head">
          <span className="panel-title">{t('events.panel')}</span>
        </div>
        <div className="panel-body stack" data-testid="events-settings">
          <p className="hint" style={{ margin: 0 }}>{t('events.intro')}</p>
          <label className="check">
            <input type="checkbox" checked={form.enabled} onChange={(e) => set({ enabled: e.target.checked })} /> {t('events.enabled')}
          </label>
          <div className="grid-2">
            <Field label={t('events.pollInterval')} hint={t('events.pollIntervalHint')}>
              <input
                className="input mono"
                type="number"
                min={1}
                max={300}
                aria-label={t('events.pollInterval')}
                value={form.pollIntervalMs / 1000}
                onChange={(e) => set({ pollIntervalMs: int(e.target.value, 1) * 1000 })}
              />
            </Field>
            <Field label={t('events.pollsPerMinute')} hint={t('events.pollsPerMinuteHint')}>
              <input
                className="input mono"
                type="number"
                min={1}
                max={600}
                aria-label={t('events.pollsPerMinute')}
                value={form.pollsPerMinute}
                onChange={(e) => set({ pollsPerMinute: int(e.target.value, 1) })}
              />
            </Field>
          </div>
          <Field label={t('events.maxStreams')} hint={t('events.maxStreamsHint')}>
            <input
              className="input mono"
              type="number"
              min={1}
              max={50}
              style={{ width: 140 }}
              aria-label={t('events.maxStreams')}
              value={form.maxStreamsPerSubject}
              onChange={(e) => set({ maxStreamsPerSubject: int(e.target.value, 1) })}
            />
          </Field>
          <ErrorBox error={save.error} />
          <div className="row">
            <button className="btn primary" onClick={() => save.mutate(form)} disabled={save.isPending}>
              {t('common.save')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
