import {
  type CanActivate,
  type ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request } from 'express';
import { APP_CONFIG, type AppConfig } from '../config.js';
import { AuthService, type SessionInfo } from './auth.service.js';
import { bearerMatches, readSessionToken } from './http-auth.js';

export type AuthedRequest = Request & { session?: SessionInfo };

/** Every /api/hq route: a valid session whose user is the owner. */
@Injectable()
export class OwnerGuard implements CanActivate {
  constructor(private readonly auth: AuthService) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<AuthedRequest>();
    const session = await this.auth.validateSession(readSessionToken(req));
    if (!session) throw new UnauthorizedException();
    if (session.user.role !== 'owner') throw new ForbiddenException();
    req.session = session;
    return true;
  }
}

/** /api/bridge routes: `Authorization: Bearer <BRIDGE_TOKEN>`. */
@Injectable()
export class BridgeGuard implements CanActivate {
  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  canActivate(ctx: ExecutionContext): boolean {
    const req = ctx.switchToHttp().getRequest<Request>();
    if (!bearerMatches(req, this.config.BRIDGE_TOKEN)) throw new UnauthorizedException();
    return true;
  }
}
