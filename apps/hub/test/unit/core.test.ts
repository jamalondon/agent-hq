import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { base32Decode, base32Encode, hotp, totpAt, verifyTotp, generateTotpSecret, isValidBase32 } from '../../src/auth/totp.js';
import { RateLimiter } from '../../src/auth/rate-limiter.js';
import { clip, EventRejected, normalizeBridgeEvent } from '../../src/events/event-input.js';
import { contentDisposition, sanitizeFileName } from '../../src/files/filename.js';
import { loadConfig } from '../../src/config.js';
import { hashOwnerPassword, otpauthUri, validateOwnerInput } from '../../src/auth/owner-setup.js';
import { bearerMatches } from '../../src/auth/http-auth.js';

describe('TOTP (RFC 4226/6238 vectors)', () => {
  const rfcKey = Buffer.from('12345678901234567890');

  it('matches RFC 4226 HOTP test values', () => {
    const expected = ['755224', '287082', '359152', '969429', '338314', '254676', '287922', '162583', '399871', '520489'];
    expected.forEach((code, i) => assert.equal(hotp(rfcKey, i), code));
  });

  it('matches RFC 6238 SHA1 8-digit vectors', () => {
    assert.equal(hotp(rfcKey, Math.floor(59 / 30), 8), '94287082');
    assert.equal(hotp(rfcKey, Math.floor(1111111109 / 30), 8), '07081804');
    assert.equal(hotp(rfcKey, Math.floor(20000000000 / 30), 8), '65353130');
  });

  it('round-trips base32', () => {
    const secret = base32Encode(rfcKey);
    assert.equal(secret, 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
    assert.deepEqual(base32Decode(secret), rfcKey);
    assert.ok(isValidBase32(generateTotpSecret()));
  });

  it('verifies within ±1 step and returns the step', () => {
    const secret = generateTotpSecret();
    const t = 1_800_000_000_000;
    const step = Math.floor(t / 30_000);
    assert.equal(verifyTotp(secret, totpAt(secret, t), t), step);
    assert.equal(verifyTotp(secret, totpAt(secret, t - 30_000), t), step - 1);
    assert.equal(verifyTotp(secret, totpAt(secret, t - 90_000), t), null);
    assert.equal(verifyTotp(secret, '', t), null);
    assert.equal(verifyTotp(secret, '12345a', t), null);
  });
});

describe('RateLimiter', () => {
  it('allows `limit` hits per window then blocks until reset', () => {
    let now = 0;
    const rl = new RateLimiter(3, 1000, () => now);
    assert.deepEqual([rl.hit('a'), rl.hit('a'), rl.hit('a'), rl.hit('a')], [true, true, true, false]);
    assert.equal(rl.hit('b'), true);
    now = 1000;
    assert.equal(rl.hit('a'), true);
  });
});

describe('normalizeBridgeEvent', () => {
  it('drops title, summary and payload for kingdom-brands', () => {
    const e = normalizeBridgeEvent({
      type: 'started',
      agent: 'rilo',
      board: 'kingdom-brands',
      taskId: 't_1',
      title: 'Client secret project',
      summary: 'details',
      payload: { x: 1 },
    });
    assert.equal(e.title, null);
    assert.equal(e.summary, null);
    assert.deepEqual(e.payload, {});
    assert.equal(e.taskId, 't_1');
  });

  it('clips and flattens personal titles', () => {
    const e = normalizeBridgeEvent({ type: 'done', agent: 'milo', board: 'personal', title: `a\nb${'x'.repeat(300)}` });
    assert.equal(e.title?.length, 200);
    assert.ok(e.title?.startsWith('a b'));
  });

  it('rejects hub-only types, unknown agents and big payloads', () => {
    assert.throws(() => normalizeBridgeEvent({ type: 'chat.message', agent: 'milo' }), EventRejected);
    assert.throws(() => normalizeBridgeEvent({ type: 'done', agent: 'bob' }), EventRejected);
    assert.throws(() => normalizeBridgeEvent({ type: 'done', agent: 'milo', payload: { big: 'x'.repeat(5000) } }), EventRejected);
  });

  it('ignores future occurredAt', () => {
    const now = new Date('2026-12-04T12:00:00Z');
    const e = normalizeBridgeEvent({ type: 'done', agent: 'milo', occurredAt: '2030-01-01T00:00:00Z' }, now);
    assert.equal(e.createdAt?.toISOString(), now.toISOString());
  });

  it('clip handles null and blank', () => {
    assert.equal(clip(null, 5), null);
    assert.equal(clip('   ', 5), null);
  });

  it('agent.state keeps only validated enums and drops any task detail', () => {
    const e = normalizeBridgeEvent({
      type: 'agent.state',
      agent: 'shilo',
      state: 'walking',
      at: 'other-agent',
      withAgent: 'rilo',
      board: 'kingdom-brands',
      taskId: 't_secret',
      title: 'Secret client task',
      summary: 'details',
    } as never);
    assert.equal(e.type, 'agent.state');
    assert.equal(e.agent, 'shilo');
    assert.equal(e.targetAgent, 'rilo');
    assert.deepEqual(e.payload, { state: 'walking', at: 'other-agent' });
    assert.equal(e.board, null);
    assert.equal(e.taskId, null);
    assert.equal(e.title, null);
    assert.equal(e.summary, null);
    assert.ok(!JSON.stringify(e).includes('Secret'));
  });

  it('agent.state: `at` is optional; withAgent only (and required) with other-agent', () => {
    assert.deepEqual(normalizeBridgeEvent({ type: 'agent.state', agent: 'milo', state: 'working' }).payload, { state: 'working', at: null });
    assert.throws(() => normalizeBridgeEvent({ type: 'agent.state', agent: 'milo', state: 'talking', at: 'other-agent' }), EventRejected);
    assert.throws(
      () => normalizeBridgeEvent({ type: 'agent.state', agent: 'milo', state: 'talking', at: 'other-agent', withAgent: 'milo' }),
      EventRejected,
    );
    assert.throws(() => normalizeBridgeEvent({ type: 'agent.state', agent: 'milo', state: 'working', at: 'desk', withAgent: 'rilo' }), EventRejected);
    assert.throws(() => normalizeBridgeEvent({ type: 'agent.state', agent: 'milo', state: 'dancing' } as never), EventRejected);
  });

  it('agent.interaction maps from/to and rejects self-talk', () => {
    const e = normalizeBridgeEvent({ type: 'agent.interaction', from: 'rilo', to: 'shilo', kind: 'review', title: 'x' } as never);
    assert.equal(e.agent, 'rilo');
    assert.equal(e.targetAgent, 'shilo');
    assert.deepEqual(e.payload, { kind: 'review' });
    assert.equal(e.title, null);
    assert.throws(() => normalizeBridgeEvent({ type: 'agent.interaction', from: 'rilo', to: 'rilo', kind: 'chat' }), EventRejected);
    assert.throws(() => normalizeBridgeEvent({ type: 'agent.interaction', from: 'rilo', to: 'bob', kind: 'chat' } as never), EventRejected);
  });
});

describe('file names', () => {
  it('strips directories and control chars', () => {
    assert.equal(sanitizeFileName('../../etc/passwd'), 'passwd');
    assert.equal(sanitizeFileName('C:\\Users\\x\\a.txt'), 'a.txt');
    assert.equal(sanitizeFileName('.bashrc'), 'bashrc');
    assert.equal(sanitizeFileName('a\u0000b<>.txt'), 'a_b_.txt');
    assert.equal(sanitizeFileName(''), 'file');
    assert.equal(sanitizeFileName(`${'n'.repeat(300)}.pdf`).length, 255);
    assert.ok(sanitizeFileName(`${'n'.repeat(300)}.pdf`).endsWith('.pdf'));
  });

  it('builds a safe Content-Disposition', () => {
    assert.equal(contentDisposition('résumé "v2".pdf'), `attachment; filename="r_sum_ _v2_.pdf"; filename*=UTF-8''r%C3%A9sum%C3%A9%20%22v2%22.pdf`);
  });
});

describe('loadConfig', () => {
  const good = { DATABASE_URL: 'postgresql://x', BRIDGE_TOKEN: 'x'.repeat(32) };

  it('applies defaults; owner secrets are not config any more', () => {
    const c = loadConfig({ ...good, OWNER_PASSWORD_HASH: 'ignored' });
    assert.equal(c.PORT, 3000);
    assert.equal(c.COOKIE_SECURE, true);
    assert.equal('OWNER_PASSWORD_HASH' in c, false);
  });

  it('boots without BRIDGE_TOKEN (bridge simply refused)', () => {
    assert.equal(loadConfig({ DATABASE_URL: 'postgresql://x' }).BRIDGE_TOKEN, undefined);
  });

  it('rejects weak settings without echoing values', () => {
    assert.throws(
      () => loadConfig({ ...good, BRIDGE_TOKEN: 'short-secret' }),
      (err: Error) => err.message.includes('BRIDGE_TOKEN') && !err.message.includes('short-secret'),
    );
  });
});

describe('owner setup', () => {
  it('validates username and password', () => {
    assert.equal(validateOwnerInput('jamal', 'a long enough passphrase'), null);
    assert.match(validateOwnerInput('Jamal!', 'a long enough passphrase')!, /Username/);
    assert.match(validateOwnerInput('jamal', 'short')!, /at least 12/);
    assert.match(validateOwnerInput('jamal', 'x'.repeat(257))!, /at most/);
    assert.match(validateOwnerInput('jamal', 'my-jamal-password-1')!, /username/);
  });

  it('builds an otpauth URI authenticator apps accept', () => {
    const uri = new URL(otpauthUri('jamal', 'JBSWY3DPEHPK3PXP'));
    assert.equal(uri.protocol, 'otpauth:');
    assert.equal(uri.host, 'totp');
    assert.equal(decodeURIComponent(uri.pathname), '/Agent HQ:jamal');
    assert.equal(uri.searchParams.get('secret'), 'JBSWY3DPEHPK3PXP');
    assert.equal(uri.searchParams.get('issuer'), 'Agent HQ');
    assert.equal(uri.searchParams.get('digits'), '6');
  });

  it('hashes with argon2id', async () => {
    const hash = await hashOwnerPassword('a long enough passphrase');
    assert.ok(hash.startsWith('$argon2id$'));
    assert.ok(!hash.includes('passphrase'));
  });
});

describe('bearerMatches', () => {
  const req = (auth?: string) => ({ headers: auth ? { authorization: auth } : {} });
  it('never matches when no token is configured', () => {
    assert.equal(bearerMatches(req('Bearer '), undefined), false);
    assert.equal(bearerMatches(req('Bearer '), ''), false);
  });
  it('matches only the exact token', () => {
    assert.equal(bearerMatches(req(`Bearer ${'t'.repeat(32)}`), 't'.repeat(32)), true);
    assert.equal(bearerMatches(req(`Bearer ${'t'.repeat(31)}`), 't'.repeat(32)), false);
  });
});
