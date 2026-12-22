import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type KeyLike } from 'jose';
import { beforeAll, describe, expect, it } from 'vitest';
import { canTrace, makeAuthenticator } from '../src/auth';
import { cfg } from '../src/config';

const tid = '11111111-1111-1111-1111-111111111111';
let privateKey: KeyLike;
let authenticate: ReturnType<typeof makeAuthenticator>;

beforeAll(async () => {
  const pair = await generateKeyPair('RS256');
  privateKey = pair.privateKey;
  const jwk = { ...(await exportJWK(pair.publicKey)), kid: 'k1', alg: 'RS256' };
  authenticate = makeAuthenticator(createLocalJWKSet({ keys: [jwk] }));
});

const token = (claims: Record<string, unknown>, iss = `https://login.microsoftonline.com/${tid}/v2.0`) =>
  new SignJWT({ tid, ver: '2.0', roles: ['Hub.Reader'], preferred_username: 'l3@contoso.com', ...claims })
    .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
    .setIssuer(iss)
    .setAudience('test-client')
    .setExpirationTime('5m')
    .sign(privateKey);

describe('authenticate', () => {
  it('requires both operator roles and explicit tenant enablement for delivery', async () => {
    const user = await authenticate(`Bearer ${await token({ roles: ['Hub.Reader', 'Hub.TraceReader'] })}`);
    expect(canTrace(user)).toBe(false);
    cfg.GRAPH_INSIGHTS[tid] = ['I15'];
    try {
      expect(canTrace(user)).toBe(false);
      cfg.GRAPH_INSIGHTS[tid] = ['defenderDelivery'];
      expect(canTrace(user)).toBe(false);
      cfg.GRAPH_INSIGHTS[tid] = ['I15', 'defenderDelivery'];
      expect(canTrace(user)).toBe(true);
      expect(canTrace({ ...user, tid: 'other' })).toBe(false);
      expect(canTrace(await authenticate(`Bearer ${await token({})}`))).toBe(false);
      await expect(authenticate(`Bearer ${await token({ roles: ['Hub.TraceReader'] })}`)).rejects.toMatchObject({ status: 403 });
      await expect(authenticate(`Bearer ${await token({ roles: 'Hub.Reader,Hub.TraceReader' })}`)).rejects.toMatchObject({ status: 403 });
    } finally {
      delete cfg.GRAPH_INSIGHTS[tid];
    }
  });

  it('accepts a valid token and returns the tenant', async () => {
    expect(await authenticate(`Bearer ${await token({})}`)).toEqual({ tid, name: 'l3@contoso.com', hasRole: true });
  });

  it('accepts a valid v1.0 token with the STS issuer', async () => {
    const issuer = `https://sts.windows.net/${tid}/`;
    expect(await authenticate(`Bearer ${await token({ ver: '1.0' }, issuer)}`)).toEqual({
      tid, name: 'l3@contoso.com', hasRole: true,
    });
  });

  it('rejects a v1.0 token with the v2.0 issuer', async () => {
    const bad = await token({ ver: '1.0' });
    await expect(authenticate(`Bearer ${bad}`)).rejects.toMatchObject({ status: 401 });
  });

  it('rejects an unsupported token version', async () => {
    const bad = await token({ ver: '3.0' });
    await expect(authenticate(`Bearer ${bad}`)).rejects.toMatchObject({ status: 401 });
  });

  it('rejects a missing header', async () => {
    await expect(authenticate()).rejects.toMatchObject({ status: 401 });
  });

  it('rejects an issuer that does not match the token tenant', async () => {
    const bad = await token({}, 'https://login.microsoftonline.com/other-tenant/v2.0');
    await expect(authenticate(`Bearer ${bad}`)).rejects.toMatchObject({ status: 401 });
  });

  it('rejects a user without the Hub.Reader role on data routes', async () => {
    await expect(authenticate(`Bearer ${await token({ roles: [] })}`)).rejects.toMatchObject({ status: 403 });
  });

  it('allows a signed-in user without Hub.Reader to reach onboarding only', async () => {
    expect(await authenticate(`Bearer ${await token({ roles: [] })}`, false)).toEqual({
      tid, name: 'l3@contoso.com', hasRole: false,
    });
  });
});
