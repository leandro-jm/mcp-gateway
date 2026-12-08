import { startFakeUpstream, type FakeUpstream } from '@mcp-gateway/testkit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Harness } from '../harness';

/**
 * ADR-003 T17: a `client_id` URL is chosen by anyone who opens /oauth/authorize. Even when the
 * deployment lets upstreams live on the private network (NETWORK_ALLOW_PRIVATE=true, docs/deploy.md),
 * the client metadata fetch must not reach it: CIMD documents are public by definition.
 */
describe('security: CIMD fetch never reaches the private network', () => {
  let h: Harness;
  let internal: FakeUpstream;

  beforeAll(async () => {
    h = await startHarness({ env: { NETWORK_ALLOW_PRIVATE: 'true' } }); // no fetcher override: the real one
    internal = await startFakeUpstream();
  });
  afterAll(async () => {
    await h?.teardown();
    await internal?.close();
  });

  it('refuses a client_id on a private address with NETWORK_ALLOW_PRIVATE=true (security review 2026-12)', async () => {
    const before = internal.requests.length;
    await expect(h.services.clientMetadataFetcher(`${internal.url}/openapi.json`)).rejects.toThrow(/private/);
    expect(internal.requests.length).toBe(before);
  });
});
