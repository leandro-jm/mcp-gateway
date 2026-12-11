import { randomUUID } from 'node:crypto';
import { approvalRequests, APPROVAL_EVENT_KIND, type ApprovalOccurrence } from '@mcp-gateway/db';
import { startFakeUpstream, type FakeUpstream } from '@mcp-gateway/testkit';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Harness } from './harness';
import { seedRhTenant, type SeededTenant } from './seed';

const MIN_ID = '00000000-0000-0000-0000-000000000000';

describe('approval occurrences for MCP events (F22.3, ADR-032)', () => {
  let h: Harness;
  let up: FakeUpstream;
  let seeded: SeededTenant;
  let otherTenant: string;

  const repo = () => h.services.repos.approvals;
  const events = () => h.services.repos.approvalEvents;

  async function request(tenantId: string, sub: string, expiresInMs: number): Promise<string> {
    const r = await repo().create(tenantId, {
      requesterSub: sub,
      toolId: randomUUID(),
      toolVersion: 1,
      toolName: 'rh_marcacao_delete',
      toolEffect: 'destructive',
      argsHash: randomUUID(),
      clientId: null,
      ruleId: 'rule-1',
      approverKind: 'self',
      approverRole: null,
      argsPreview: null,
      callId: randomUUID(),
      expiresAt: new Date(Date.now() + expiresInMs),
    });
    return r.id;
  }

  const since = (sub: string, after: Date, opts: { upTo?: Date; tenantId?: string; approvalId?: string; afterId?: string; afterKind?: number } = {}) =>
    events().since(opts.tenantId ?? seeded.tenantId, {
      requesterSub: sub,
      after: { at: after, id: opts.afterId ?? MIN_ID, kind: opts.afterKind ?? -1 },
      upTo: opts.upTo ?? new Date(Date.now() + 60_000),
      limit: 100,
      ...(opts.approvalId ? { approvalId: opts.approvalId } : {}),
    });
  const summary = (o: ApprovalOccurrence[]) => o.map((e) => `${e.approvalId}:${e.status}`);

  beforeAll(async () => {
    h = await startHarness();
    up = await startFakeUpstream();
    seeded = await seedRhTenant(h, up);
    otherTenant = (await seedRhTenant(h, up, { slug: 'globex' })).tenantId;
  });
  afterAll(async () => {
    await h?.teardown();
    await up?.close();
  });

  it('a decision is one occurrence at decided_at; a consumed approval never expires', async () => {
    const start = new Date(Date.now() - 1000);
    const approved = await request(seeded.tenantId, 'ev-1', 600_000);
    const rejected = await request(seeded.tenantId, 'ev-1', 600_000);
    const decidedAt = new Date();
    await repo().decide(seeded.tenantId, approved, { status: 'approved', decidedBy: 'ev-1', note: 'free text' }, decidedAt);
    await repo().decide(seeded.tenantId, rejected, { status: 'rejected', decidedBy: 'ev-1', note: null }, decidedAt);
    const occ = await since('ev-1', start);
    expect(summary(occ).sort()).toEqual([`${approved}:approved`, `${rejected}:rejected`].sort());
    expect(occ[0]!.at.getTime()).toBe(decidedAt.getTime());
    expect(occ.every((o) => o.kind === APPROVAL_EVENT_KIND.decided)).toBe(true);

    // an approval left unused expires; a consumed one never does and stays reported as approved
    expect(summary(await since('ev-1', start, { upTo: new Date(Date.now() + 3_600_000) }))).toContain(`${approved}:expired`);
    await h.services.db.update(approvalRequests).set({ status: 'consumed', consumedAt: new Date() }).where(eq(approvalRequests.id, approved));
    const later = await since('ev-1', start, { upTo: new Date(Date.now() + 2 * 3_600_000) });
    expect(summary(later).sort()).toEqual([`${approved}:approved`, `${rejected}:rejected`].sort());
  });

  it('an expiry is visible at expires_at, before the maintenance job, and only once', async () => {
    const start = new Date(Date.now() - 1000);
    const pending = await request(seeded.tenantId, 'ev-2', 60_000);
    const unused = await request(seeded.tenantId, 'ev-2', 60_000);
    await repo().decide(seeded.tenantId, unused, { status: 'approved', decidedBy: 'ev-2', note: null });

    // not yet expired at the read horizon
    expect(summary(await since('ev-2', start, { upTo: new Date() }))).toEqual([`${unused}:approved`]);

    const horizon = new Date(Date.now() + 120_000);
    const before = await since('ev-2', start, { upTo: horizon });
    expect(summary(before)).toEqual(expect.arrayContaining([`${pending}:expired`, `${unused}:approved`, `${unused}:expired`]));
    expect(before).toHaveLength(3);

    // the maintenance job marks them later: same occurrences, same instants
    await h.services.repos.approvalMaintenance.expire(new Date(Date.now() + 120_000));
    const after = await since('ev-2', start, { upTo: horizon });
    expect(after.map((o) => [o.approvalId, o.status, o.at.getTime()])).toEqual(before.map((o) => [o.approvalId, o.status, o.at.getTime()]));
  });

  it('reads strictly after the position and in (at, id, kind) order', async () => {
    const start = new Date(Date.now() - 1000);
    const a = await request(seeded.tenantId, 'ev-3', 600_000);
    const b = await request(seeded.tenantId, 'ev-3', 600_000);
    const at = new Date();
    await repo().decide(seeded.tenantId, a, { status: 'approved', decidedBy: 'ev-3', note: null }, at);
    await repo().decide(seeded.tenantId, b, { status: 'approved', decidedBy: 'ev-3', note: null }, at);
    const all = await since('ev-3', start);
    expect(all).toHaveLength(2);
    expect(all[0]!.approvalId < all[1]!.approvalId).toBe(true);
    const rest = await since('ev-3', all[0]!.at, { afterId: all[0]!.approvalId, afterKind: all[0]!.kind });
    expect(summary(rest)).toEqual([`${all[1]!.approvalId}:approved`]);
    // a horizon before the decisions hides them (late commits are read on a later poll)
    expect(await since('ev-3', start, { upTo: new Date(at.getTime() - 1) })).toEqual([]);
  });

  it('filters by approvalId and never shows another subject or tenant', async () => {
    const start = new Date(Date.now() - 1000);
    const mine = await request(seeded.tenantId, 'ev-4', 600_000);
    const other = await request(seeded.tenantId, 'ev-4', 600_000);
    const theirs = await request(seeded.tenantId, 'someone-else', 600_000);
    const elsewhere = await request(otherTenant, 'ev-4', 600_000);
    for (const [tenant, id] of [[seeded.tenantId, mine], [seeded.tenantId, other], [seeded.tenantId, theirs], [otherTenant, elsewhere]] as const) {
      await repo().decide(tenant, id, { status: 'approved', decidedBy: 'x', note: null });
    }
    expect(summary(await since('ev-4', start)).sort()).toEqual([`${mine}:approved`, `${other}:approved`].sort());
    expect(summary(await since('ev-4', start, { approvalId: mine }))).toEqual([`${mine}:approved`]);
    expect(await since('ev-4', start, { approvalId: theirs })).toEqual([]);
    expect(summary(await since('ev-4', start, { tenantId: otherTenant }))).toEqual([`${elsewhere}:approved`]);
  });
});
