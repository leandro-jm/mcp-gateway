import { useMutation } from '@tanstack/react-query';
import { Check, Inbox, ListChecks, Send, X } from 'lucide-react';
import { useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { api } from '../api/client';
import { useSession } from '../api/session';
import type { ApprovalRequest, Page } from '../api/types';
import { Pagination } from '../components/Pagination';
import { Skeleton, SkeletonRows } from '../components/Skeleton';
import { EffectBadge } from '../components/ToolDrawer';
import { useToast } from '../components/toast';
import { Badge, Drawer, ErrorBox, Field, fmtDate, JsonView, LivePill, PageHeader, RefreshControls, Tabs } from '../components/ui';
import { useT, type UiMessageKey } from '../i18n';
import { useAutoRefresh, useInvalidate, useTenantQuery } from '../lib/hooks';
import { usePagination } from '../lib/pagination';

type Scope = 'decidable' | 'mine' | 'all';
type Status = ApprovalRequest['status'];

const STATUSES: Status[] = ['pending', 'approved', 'rejected', 'expired', 'consumed'];
const STATUS_BADGE: Record<Status, string> = { pending: 'warn', approved: 'ok', rejected: 'deny', expired: 'tag', consumed: 'tag' };
const statusLabel = (s: Status) => `approvals.status.${s}` as UiMessageKey;

function StatusBadge({ status }: { status: Status }) {
  const t = useT();
  return <Badge kind={STATUS_BADGE[status]}>{t(statusLabel(status))}</Badge>;
}

function useApproverLabel() {
  const t = useT();
  return (a: ApprovalRequest['approver']) => (a.kind === 'role' ? t('approvals.approverRole', { role: a.role ?? '' }) : t('approvals.approverSelf'));
}

/** Human approval queue (F21.6, ADR-031): `/approvals` lists, `/approvals/:id` opens one request (the link the agent receives). */
export function ApprovalsPage() {
  const t = useT();
  const { me } = useSession();
  const { id } = useParams();
  const navigate = useNavigate();
  const [scope, setScope] = useState<Scope>('decidable');
  const [status, setStatus] = useState<Status | ''>('pending');
  const [interval, setIntervalMs] = useAutoRefresh(15000);
  const approver = useApproverLabel();
  const qs = new URLSearchParams({ scope, limit: '200', ...(status ? { status } : {}) });
  const list = useTenantQuery<Page<ApprovalRequest>>(['approvals', qs.toString()], `/approvals?${qs}`, { refetchMs: interval });
  const items = list.data?.items ?? [];
  const { rows, pager } = usePagination(items, { reset: [scope, status] });
  const tabs = [
    { id: 'decidable' as const, label: t('approvals.tabDecide'), icon: <Inbox size={20} /> },
    { id: 'mine' as const, label: t('approvals.tabMine'), icon: <Send size={20} /> },
    ...(me.isAdmin ? [{ id: 'all' as const, label: t('approvals.tabAll'), icon: <ListChecks size={20} /> }] : []),
  ];

  return (
    <>
      <PageHeader
        title={t('approvals.title')}
        help={t('approvals.help')}
        subtitle={t('approvals.subtitle')}
        right={<LivePill value={items.filter((a) => a.status === 'pending' && a.canDecide).length} label={t('approvals.pending')} />}
      />
      <Tabs<Scope> tabs={tabs} value={scope} onChange={setScope} />
      <div className="content">
        <div className="toolbar">
          <select className="select" style={{ width: 180 }} value={status} onChange={(e) => setStatus(e.target.value as Status | '')} aria-label={t('approvals.statusFilter')}>
            <option value="">{t('approvals.allStatuses')}</option>
            {STATUSES.map((s) => (
              <option key={s} value={s}>
                {t(statusLabel(s))}
              </option>
            ))}
          </select>
          <span className="count-label">{list.isLoading ? <Skeleton width={72} /> : t('approvals.count', { count: items.length })}</span>
          <span className="spacer" />
          <RefreshControls onRefresh={() => void list.refetch()} interval={interval} setInterval={setIntervalMs} />
        </div>
        {list.error ? <ErrorBox error={list.error} /> : null}
        <table className="table" aria-busy={list.isLoading}>
          <thead>
            <tr>
              <th>{t('common.when')}</th>
              <th>{t('common.status')}</th>
              <th>{t('common.tool')}</th>
              <th>{t('approvals.colRequester')}</th>
              <th>{t('approvals.colApprover')}</th>
              <th>{t('approvals.colExpires')}</th>
            </tr>
          </thead>
          <tbody>
            {list.isLoading && <SkeletonRows cols={6} />}
            {rows.map((a) => (
              <tr key={a.id} className="clickable" onClick={() => navigate(`/approvals/${a.id}`)}>
                <td className="muted nowrap">{fmtDate(a.createdAt)}</td>
                <td>
                  <StatusBadge status={a.status} />
                </td>
                <td>
                  <span className="mono">{a.tool.name}</span> <EffectBadge effect={a.tool.effect} />
                </td>
                <td className="mono">{a.requester}</td>
                <td>{approver(a.approver)}</td>
                <td className="muted nowrap">{fmtDate(a.expiresAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <Pagination {...pager} />
        {!list.isLoading && items.length === 0 && <p className="muted">{t('approvals.empty')}</p>}
      </div>
      {id && <ApprovalDrawer id={id} onClose={() => navigate('/approvals')} />}
    </>
  );
}

function ApprovalDrawer({ id, onClose }: { id: string; onClose(): void }) {
  const t = useT();
  const { me } = useSession();
  const toast = useToast();
  const invalidate = useInvalidate();
  const approver = useApproverLabel();
  const [note, setNote] = useState('');
  const req = useTenantQuery<ApprovalRequest>(['approvals', 'one', id], `/approvals/${id}`);
  const decide = useMutation({
    mutationFn: (action: 'approve' | 'reject') =>
      api<ApprovalRequest>(`/approvals/${id}/${action}`, { method: 'POST', body: note.trim() ? { note: note.trim() } : {} }),
    onSuccess: (_r, action) => {
      void invalidate('approvals');
      toast('ok', t(action === 'approve' ? 'approvals.approved' : 'approvals.rejectedToast'));
    },
    onError: (e) => toast('error', (e as Error).message),
  });
  const a = req.data;

  const blocked = (r: ApprovalRequest) =>
    r.approver.kind === 'role' && r.requester === me.sub ? t('approvals.ownRoleRequest', { role: r.approver.role ?? '' }) : t('approvals.cannotDecide', { approver: approver(r.approver) });

  return (
    <Drawer
      title={t('approvals.detailTitle')}
      subtitle={a ? <StatusBadge status={a.status} /> : undefined}
      help={t('approvals.help')}
      onClose={onClose}
    >
      <div className="drawer-body">
        {req.isLoading && <Skeleton width={240} />}
        {req.error ? <ErrorBox error={req.error} /> : null}
        {a && (
          <>
            <dl className="kv">
              <dt>{t('common.tool')}</dt>
              <dd>
                <span className="mono">{a.tool.name}</span> <span className="dim">v{a.tool.version}</span> <EffectBadge effect={a.tool.effect} />
              </dd>
              <dt>{t('approvals.colRequester')}</dt>
              <dd className="mono">{a.requester}</dd>
              <dt>{t('approvals.client')}</dt>
              <dd className="mono">{a.clientId ?? '—'}</dd>
              <dt>{t('approvals.colApprover')}</dt>
              <dd>{approver(a.approver)}</dd>
              <dt>{t('approvals.rule')}</dt>
              <dd className="mono dim">{a.ruleId}</dd>
              <dt>{t('approvals.created')}</dt>
              <dd>{fmtDate(a.createdAt)}</dd>
              <dt>{t('approvals.colExpires')}</dt>
              <dd>{fmtDate(a.expiresAt)}</dd>
            </dl>
            {a.decidedBy && <p className="muted">{t('approvals.decided', { user: a.decidedBy, when: fmtDate(a.decidedAt) })}</p>}
            {a.note && <p className="muted">“{a.note}”</p>}
            {a.consumedAt && a.status === 'consumed' && <p className="muted">{t('approvals.used', { when: fmtDate(a.consumedAt) })}</p>}

            <Field label={t('approvals.arguments')} hint={t('approvals.argumentsHint')}>
              {a.args !== undefined ? <JsonView value={a.args} maxHeight={360} /> : <p className="muted">{t('approvals.argumentsGone')}</p>}
              {a.argsTruncated && <p className="muted">{t('approvals.argumentsTruncated')}</p>}
            </Field>

            {a.status === 'pending' &&
              (a.canDecide ? (
                <>
                  <Field label={t('approvals.note')}>
                    <input
                      className="input"
                      value={note}
                      maxLength={500}
                      placeholder={t('approvals.notePlaceholder')}
                      onChange={(e) => setNote(e.target.value)}
                      aria-label={t('approvals.note')}
                    />
                  </Field>
                  <div className="row" style={{ gap: 8, marginTop: 12 }}>
                    <button className="btn primary" disabled={decide.isPending} onClick={() => decide.mutate('approve')}>
                      <Check size={16} /> {t('approvals.approve')}
                    </button>
                    <button className="btn danger" disabled={decide.isPending} onClick={() => decide.mutate('reject')}>
                      <X size={16} /> {t('approvals.reject')}
                    </button>
                  </div>
                </>
              ) : (
                <p className="muted">{blocked(a)}</p>
              ))}
          </>
        )}
      </div>
    </Drawer>
  );
}
