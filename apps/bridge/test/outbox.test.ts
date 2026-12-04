import assert from 'node:assert/strict';
import { existsSync, linkSync, mkdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import type { AgentId, FileMeta } from '@agent-hq/shared';
import { OutboxWatcher } from '../src/files.js';
import { tmp } from './helpers.js';

interface Call {
  agent: AgentId;
  name: string;
  text: string;
}

/** Fake HubRest.upload: records what would be sent; fails while `fail` is true. */
function fakeRest() {
  const calls: Call[] = [];
  const rest = {
    fail: false,
    calls,
    async upload(agent: AgentId, data: Blob, name: string): Promise<FileMeta> {
      calls.push({ agent, name, text: await data.text() });
      if (rest.fail) throw new Error('HTTP 500 boom');
      return { id: `f${calls.length}`, size: data.size } as FileMeta;
    },
  };
  return rest;
}

function setup(agents: AgentId[] = ['hilo']) {
  const hqDir = tmp('hq-outbox-');
  const rest = fakeRest();
  const w = new OutboxWatcher({ rest, hqDir, agents });
  return { hqDir, rest, w };
}

describe('outbox hardening', () => {
  it('never uploads symlinks, hard links, or a symlinked agent folder; plain files still go', async () => {
    const { hqDir, rest, w } = setup(['hilo', 'shilo']);
    await w.ensureDirs();
    const secretDir = tmp('hq-secret-');
    const secret = join(secretDir, '.env');
    writeFileSync(secret, 'API_KEY=topsecret');
    const out = join(hqDir, 'Outbox', 'hilo');
    symlinkSync(secret, join(out, 'env-link.txt'));
    symlinkSync(secretDir, join(out, 'dir-link')); // symlink to a folder
    linkSync(secret, join(out, 'hard.txt')); // hard link to a file outside the Outbox
    writeFileSync(join(out, 'ok.txt'), 'fine');
    // shilo's whole folder replaced by a symlink to somewhere else
    const elsewhere = tmp('hq-elsewhere-');
    writeFileSync(join(elsewhere, 'loot.txt'), 'should not leave');
    const shiloDir = join(hqDir, 'Outbox', 'shilo');
    // ensureDirs made it; swap it for a symlink
    rmSync(shiloDir, { recursive: true });
    symlinkSync(elsewhere, shiloDir);

    for (let i = 0; i < 3; i++) await w.scan();

    assert.deepEqual(rest.calls, [{ agent: 'hilo', name: 'ok.txt', text: 'fine' }]);
    assert.ok(!rest.calls.some((c) => c.text.includes('topsecret') || c.text.includes('should not leave')));
    // refused entries are left alone, not moved to .sent
    assert.ok(existsSync(join(out, 'env-link.txt')));
    assert.ok(existsSync(join(out, 'hard.txt')));
    assert.ok(existsSync(join(elsewhere, 'loot.txt')));
  });

  it('a file swapped for a symlink between scans is not uploaded', async () => {
    const { hqDir, rest, w } = setup();
    await w.ensureDirs();
    const secret = join(tmp('hq-secret-'), 'secret');
    writeFileSync(secret, 'topsecret');
    const p = join(hqDir, 'Outbox', 'hilo', 'a.txt');
    writeFileSync(p, 'x');
    await w.scan(); // first sighting
    rmSync(p);
    symlinkSync(secret, p);
    await w.scan();
    await w.scan();
    assert.equal(rest.calls.length, 0);
  });

  it('failure cap parks a file after 5 failures, and resets when the file changes', async () => {
    const { hqDir, rest, w } = setup();
    await w.ensureDirs();
    const p = join(hqDir, 'Outbox', 'hilo', 'report.txt');
    writeFileSync(p, 'v1');
    rest.fail = true;
    await w.scan(); // first sighting, no upload
    for (let i = 0; i < 5; i++) await w.scan();
    assert.equal(rest.calls.length, 5);
    for (let i = 0; i < 3; i++) await w.scan();
    assert.equal(rest.calls.length, 5, 'parked after 5 failures');

    // Same path, new content and mtime: gets fresh tries.
    writeFileSync(p, 'version two');
    const t = new Date(Date.now() + 5_000);
    utimesSync(p, t, t);
    rest.fail = false;
    await w.scan(); // new signature: wait one scan for it to settle
    assert.equal(rest.calls.length, 5);
    assert.equal(await w.scan(), 1);
    assert.deepEqual(rest.calls.at(-1), { agent: 'hilo', name: 'report.txt', text: 'version two' });
    assert.ok(!existsSync(p), 'moved to .sent after upload');
  });

  it('subfolders are still ignored without upload attempts', async () => {
    const { hqDir, rest, w } = setup();
    await w.ensureDirs();
    mkdirSync(join(hqDir, 'Outbox', 'hilo', 'sub'));
    writeFileSync(join(hqDir, 'Outbox', 'hilo', 'sub', 'inner.txt'), 'x');
    for (let i = 0; i < 3; i++) await w.scan();
    assert.equal(rest.calls.length, 0);
  });
});
