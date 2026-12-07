import { createHash, randomBytes } from 'node:crypto';
import {
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  type OnModuleInit,
  UnauthorizedException,
} from '@nestjs/common';
import * as argon2 from 'argon2';
import type { PublicUser, UserRole } from '@agent-hq/shared';
import { APP_CONFIG, type AppConfig } from '../config.js';
import type { User } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma.service.js';
import { OwnerBroadcaster } from '../realtime/owner-broadcaster.js';
import { RateLimiter } from './rate-limiter.js';
import { verifyTotp } from './totp.js';

export interface SessionInfo {
  sessionId: string;
  expiresAt: Date;
  user: PublicUser;
}

const INVALID = 'Invalid credentials';

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function toPublicUser(u: Pick<User, 'id' | 'username' | 'role'>): PublicUser {
  return { id: u.id, username: u.username, role: u.role as UserRole };
}

@Injectable()
export class AuthService implements OnModuleInit {
  private readonly logger = new Logger(AuthService.name);
  private readonly ipLimiter: RateLimiter;
  /** Verified against when the username is unknown so response time doesn't reveal valid usernames. */
  private dummyHash = '';
  /** Overridable in tests (TOTP steps are 30 s and each step is single-use). */
  clock: () => number = Date.now;

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly prisma: PrismaService,
    private readonly owners: OwnerBroadcaster,
  ) {
    this.ipLimiter = new RateLimiter(config.LOGIN_RATE_LIMIT_PER_MIN, 60_000);
  }

  async onModuleInit(): Promise<void> {
    this.dummyHash = await argon2.hash(randomBytes(16).toString('hex'));
    const owner = await this.prisma.user.findFirst({ where: { role: 'owner', disabled: false, totpSecret: { not: null } } });
    if (owner) this.logger.log('Owner account ready');
    else this.logger.warn('No owner account yet: run `npm run owner:setup` (see DEPLOY.md). Logins are refused until then.');
  }

  async login(username: string, password: string, totp: string, ip: string): Promise<{ token: string; session: SessionInfo }> {
    if (!this.ipLimiter.hit(ip)) {
      throw new HttpException('Too many login attempts, try again in a minute', HttpStatus.TOO_MANY_REQUESTS);
    }
    const now = new Date(this.clock());
    const user = await this.prisma.user.findUnique({ where: { username } });
    const passwordOk = await argon2.verify(user?.passwordHash ?? this.dummyHash, password).catch(() => false);

    // v1: only the owner can sign in (Family/Friends guests arrive in v2).
    if (!user || user.disabled || user.role !== 'owner') throw new UnauthorizedException(INVALID);
    if (user.lockedUntil && user.lockedUntil > now) throw new UnauthorizedException(INVALID);

    const step = user.totpSecret ? verifyTotp(user.totpSecret, totp, now.getTime()) : null;
    if (!passwordOk || step === null) {
      await this.recordFailure(user);
      throw new UnauthorizedException(INVALID);
    }

    // Atomically consume the TOTP step: a code (or an older one) can never be used twice.
    const consumed = await this.prisma.user.updateMany({
      where: { id: user.id, lastTotpStep: { lt: step } },
      data: { lastTotpStep: step, failedLogins: 0, lockedUntil: null },
    });
    if (consumed.count !== 1) {
      await this.recordFailure(user);
      throw new UnauthorizedException(INVALID);
    }

    await this.prisma.session.deleteMany({ where: { expiresAt: { lt: now } } });
    const token = randomBytes(32).toString('base64url');
    const expiresAt = new Date(now.getTime() + this.config.SESSION_TTL_HOURS * 3_600_000);
    const session = await this.prisma.session.create({
      data: { tokenHash: hashToken(token), userId: user.id, expiresAt },
    });
    return { token, session: { sessionId: session.id, expiresAt, user: toPublicUser(user) } };
  }

  private async recordFailure(user: User): Promise<void> {
    const failed = user.failedLogins + 1;
    if (failed >= this.config.LOGIN_LOCKOUT_THRESHOLD) {
      this.logger.warn('Owner account locked after repeated failed logins');
      await this.prisma.user.update({
        where: { id: user.id },
        data: { failedLogins: 0, lockedUntil: new Date(this.clock() + this.config.LOGIN_LOCKOUT_MINUTES * 60_000) },
      });
    } else {
      await this.prisma.user.update({ where: { id: user.id }, data: { failedLogins: { increment: 1 } } });
    }
  }

  async validateSession(token: string | undefined): Promise<SessionInfo | null> {
    if (!token || token.length > 200) return null;
    const session = await this.prisma.session.findUnique({
      where: { tokenHash: hashToken(token) },
      include: { user: true },
    });
    if (!session || session.expiresAt.getTime() <= this.clock() || session.user.disabled) return null;
    return { sessionId: session.id, expiresAt: session.expiresAt, user: toPublicUser(session.user) };
  }

  async logout(token: string | undefined): Promise<void> {
    const info = await this.validateSession(token);
    if (!info) return;
    await this.prisma.session.deleteMany({ where: { id: info.sessionId } });
    this.owners.closeSession(info.sessionId);
  }
}
