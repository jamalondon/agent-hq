/**
 * `npm run owner:setup`: create or reset the Agent HQ owner (Jamal runs this himself).
 *
 *   Local:    npm run build -w @agent-hq/hub && npm run owner:setup -w @agent-hq/hub
 *   Railway:  railway ssh --service hq   then   npm run owner:setup
 *
 * Asks for a username and password (typed, hidden, never echoed or logged), shows a QR code +
 * otpauth:// URI for an authenticator app, and only saves once a current 6-digit code from that
 * app checks out. Re-running it resets the password + TOTP and signs out every owner session.
 * Needs only DATABASE_URL (read from the environment or apps/hub/.env).
 */
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';
import { PrismaPg } from '@prisma/adapter-pg';
import QRCode from 'qrcode';
import { generateTotpSecret, verifyTotp } from '../auth/totp.js';
import { hashOwnerPassword, otpauthUri, saveOwner, validateOwnerInput } from '../auth/owner-setup.js';
import { PrismaClient } from '../generated/prisma/client.js';

const out = process.stdout;
let muted = false;
const echo = new Writable({
  write(chunk: Buffer, _enc, cb) {
    if (!muted) out.write(chunk);
    cb();
  },
});
const rl = createInterface({ input: process.stdin, output: echo, terminal: Boolean(process.stdin.isTTY) });
const lines = rl[Symbol.asyncIterator]();

async function ask(prompt: string, hidden = false): Promise<string> {
  out.write(prompt);
  muted = hidden;
  const next = await lines.next();
  muted = false;
  if (hidden && process.stdin.isTTY) out.write('\n');
  if (next.done) throw new Error('input closed');
  return String(next.value).trim();
}

async function main(): Promise<number> {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error('DATABASE_URL is not set (put it in apps/hub/.env or run inside the Railway service).');
    return 1;
  }
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
  try {
    const current = await prisma.user.findFirst({ where: { role: 'owner', disabled: false } });
    out.write('\nAgent HQ owner setup\n');
    out.write(current ? `An owner exists (${current.username}). Continuing RESETS its password + 2FA and signs out all sessions.\n\n` : 'No owner yet. Creating one.\n\n');

    const fallback = current?.username ?? 'jamal';
    const username = ((await ask(`Username [${fallback}]: `)) || fallback).toLowerCase();

    let password = '';
    for (;;) {
      password = await ask('Password (min 12 chars, hidden): ', true);
      const problem = validateOwnerInput(username, password);
      if (problem) {
        out.write(`${problem}\n`);
        continue;
      }
      if ((await ask('Repeat password: ', true)) === password) break;
      out.write('Passwords did not match, try again.\n');
    }

    const secret = generateTotpSecret();
    const uri = otpauthUri(username, secret);
    out.write('\nScan this with your authenticator app:\n\n');
    out.write(await QRCode.toString(uri, { type: 'terminal', small: true }));
    out.write(`\nOr enter the key manually: ${secret}\n`);
    out.write(`otpauth URI: ${uri}\n\n`);

    let step: number | null = null;
    for (let tries = 0; tries < 5 && step === null; tries++) {
      step = verifyTotp(secret, await ask('6-digit code from the app: '), Date.now());
      if (step === null) out.write('That code did not match. Check the phone clock and try the next code.\n');
    }
    if (step === null) {
      out.write('Giving up: nothing was saved. Run owner:setup again.\n');
      return 1;
    }

    const passwordHash = await hashOwnerPassword(password);
    password = '';
    const result = await saveOwner(prisma, { username, passwordHash, totpSecret: secret, usedTotpStep: step });
    out.write(`\nOwner "${username}" ${result.created ? 'created' : 'reset'}. All owner sessions were signed out.\n`);
    if (result.disabledOthers) out.write(`Disabled ${result.disabledOthers} other owner account(s).\n`);
    out.write('Sign in at /login with your password + a fresh code.\n');
    return 0;
  } finally {
    await prisma.$disconnect();
    rl.close();
  }
}

main().then(
  (code) => process.exit(code),
  (err: unknown) => {
    console.error(`owner:setup failed: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  },
);
