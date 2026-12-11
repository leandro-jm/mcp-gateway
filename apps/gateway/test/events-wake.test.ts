import { scopeHash } from '@mcp-gateway/events';
import { describe, expect, it } from 'vitest';
import { parseWakeMessage, wakeMessage } from '../src/mcp/events/wake';

const TENANT = '7d1c3a9e-2f4b-4c8d-9e1a-5b6c7d8e9f00';

describe('events wake-up message (ADR-032 §5)', () => {
  it('names the tenant and the hashed subject, never the subject itself', () => {
    const message = wakeMessage(TENANT, 'maria@example.com');
    expect(message).not.toContain('maria');
    expect(parseWakeMessage(message)).toEqual({ tenantId: TENANT, subject: scopeHash({ tenantId: TENANT, sub: 'maria@example.com' }) });
  });

  it('a bare tenant id wakes the whole tenant', () => {
    expect(wakeMessage(TENANT)).toBe(TENANT);
    expect(parseWakeMessage(TENANT)).toEqual({ tenantId: TENANT });
  });

  it('the same subject hashes differently in another tenant', () => {
    const other = '00000000-0000-4000-8000-000000000001';
    expect(parseWakeMessage(wakeMessage(TENANT, 'ana')).subject).not.toBe(parseWakeMessage(wakeMessage(other, 'ana')).subject);
  });
});
