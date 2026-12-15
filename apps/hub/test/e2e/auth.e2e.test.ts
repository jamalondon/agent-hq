import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { totpAt } from '../../src/auth/totp.js';
import { cookieFrom, freshTotp, login, OWNER, openOwner, startHub, type Harness } from './harness.js';

describe('auth e2e', () => {
  let h: Harness;
  before(async () => {
    h = await startHub({ LOGIN_RATE_LIMIT_PER_MIN: '30' });
  });
  after(() => h.close());

  const post = (body: unknown, headers: Record<string, string> = {}) =>
    fetch(`${h.base}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });

  it('blocks /api/hq without a session', async () => {
    for (const path of ['/api/hq/agents', '/api/hq/events', '/api/hq/chat', '/api/hq/files', '/api/auth/me']) {
      assert.equal((await fetch(`${h.base}${path}`)).status, 401, path);
    }
  });

  it('rejects the right password without TOTP', async () => {
    const res = await post({ username: OWNER.username, password: OWNER.password });
    assert.equal(res.status, 401);
    assert.equal(res.headers.getSetCookie().length, 0);
    assert.equal(((await res.json()) as { message: string }).message, 'Invalid credentials');
  });

  it('rejects a wrong TOTP and a wrong password with the same message', async () => {
    const wrongTotp = await post({ ...OWNER, totp: '000000' });
    const wrongPw = await post({ ...OWNER, password: 'nope', totp: freshTotp(h) });
    const unknownUser = await post({ username: 'mallory', password: 'x', totp: freshTotp(h) });
    for (const r of [wrongTotp, wrongPw, unknownUser]) {
      assert.equal(r.status, 401);
      assert.equal(((await r.json()) as { message: string }).message, 'Invalid credentials');
    }
  });

  it('logs in with password + TOTP and sets a hardened cookie', async () => {
    const res = await post({ ...OWNER, totp: freshTotp(h) });
    assert.equal(res.status, 200);
    const body = (await res.json()) as { user: { username: string; role: string } };
    assert.equal(body.user.username, OWNER.username);
    assert.equal(body.user.role, 'owner');
    const raw = res.headers.getSetCookie()[0]!;
    assert.match(raw, /^hq_session=[\w-]{40,};/);
    assert.match(raw, /HttpOnly/);
    assert.match(raw, /Secure/);
    assert.match(raw, /SameSite=Strict/);
    assert.match(raw, /Path=\//);

    const cookie = cookieFrom(res);
    const me = await fetch(`${h.base}/api/auth/me`, { headers: { cookie } });
    assert.equal(me.status, 200);
    const agents = await fetch(`${h.base}/api/hq/agents`, { headers: { cookie } });
    assert.equal(agents.status, 200);
    const a = (await agents.json()) as { bridgeConnected: boolean; agents: { agent: string; presence: string }[] };
    assert.equal(a.bridgeConnected, false);
    assert.deepEqual(a.agents.map((x) => x.agent), ['milo', 'shilo', 'rilo', 'hilo', 'lilo']);
  });

  it('stores only a hash of the session token', async () => {
    const cookie = await login(h);
    const token = cookie.split('=')[1]!;
    const rows = await h.prisma.session.findMany();
    assert.ok(rows.length > 0);
    assert.ok(rows.every((r) => r.tokenHash !== token && r.tokenHash.length === 64));
  });

  it('refuses to reuse a TOTP code (replay)', async () => {
    h.now.t += 30_000;
    const code = totpAt(h.totpSecret, h.now.t);
    assert.equal((await post({ ...OWNER, totp: code })).status, 200);
    assert.equal((await post({ ...OWNER, totp: code })).status, 401);
  });

  it('rejects cross-origin state-changing requests', async () => {
    const res = await post({ ...OWNER, totp: freshTotp(h) }, { origin: 'https://evil.example' });
    assert.equal(res.status, 403);
  });

  it('logout kills the session and its websockets', async () => {
    const cookie = await login(h);
    const sock = await openOwner(h, cookie);
    await sock.next((m) => m.type === 'hello');
    const out = await fetch(`${h.base}/api/auth/logout`, { method: 'POST', headers: { cookie } });
    assert.equal(out.status, 204);
    assert.match(out.headers.getSetCookie()[0] ?? '', /hq_session=;/);
    assert.equal((await fetch(`${h.base}/api/auth/me`, { headers: { cookie } })).status, 401);
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(sock.closeCode, 4401);
  });

  it('refuses owner websocket without a session or from a foreign origin', async () => {
    await assert.rejects(openOwner(h, 'hq_session=bogus'), /HTTP 401/);
    const cookie = await login(h);
    await assert.rejects(openOwner(h, cookie, { Origin: 'https://evil.example' }), /HTTP 403/);
  });
});

describe('login rate limit e2e', () => {
  let h: Harness;
  before(async () => {
    h = await startHub({ LOGIN_RATE_LIMIT_PER_MIN: '3' });
  });
  after(() => h.close());

  it('returns 429 after the per-IP limit, even with valid credentials', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 4; i++) {
      const res = await fetch(`${h.base}/api/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...OWNER, totp: freshTotp(h) }),
      });
      statuses.push(res.status);
    }
    assert.deepEqual(statuses, [200, 200, 200, 429]);
  });
});

describe('account lockout e2e', () => {
  let h: Harness;
  before(async () => {
    h = await startHub({ LOGIN_RATE_LIMIT_PER_MIN: '100', LOGIN_LOCKOUT_THRESHOLD: '3' });
  });
  after(() => h.close());

  it('locks the owner after repeated failures, then unlocks after the window', async () => {
    for (let i = 0; i < 3; i++) {
      await fetch(`${h.base}/api/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...OWNER, totp: '000000' }),
      });
    }
    const locked = await fetch(`${h.base}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...OWNER, totp: freshTotp(h) }),
    });
    assert.equal(locked.status, 401);
    h.now.t += 16 * 60_000;
    await login(h);
  });
});
