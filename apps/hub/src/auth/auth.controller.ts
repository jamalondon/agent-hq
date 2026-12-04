import { Body, Controller, Get, HttpCode, Inject, Post, Req, Res, UnauthorizedException, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { SESSION_COOKIE, type LoginResponse, type MeResponse } from '@agent-hq/shared';
import { APP_CONFIG, type AppConfig } from '../config.js';
import { AuthService } from './auth.service.js';
import { OwnerGuard, type AuthedRequest } from './guards.js';
import { readSessionToken } from './http-auth.js';

const loginSchema = z.object({
  username: z.string().min(1).max(64),
  password: z.string().min(1).max(256),
  totp: z.string().trim().min(1).max(10),
});

@Controller('api/auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  @Post('login')
  @HttpCode(200)
  async login(@Body() body: unknown, @Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<LoginResponse> {
    // Malformed bodies get the same 401 as wrong credentials: no hints about which field failed.
    const parsed = loginSchema.safeParse(body ?? {});
    if (!parsed.success) throw new UnauthorizedException('Invalid credentials');
    const { username, password, totp } = parsed.data;
    const { token, session } = await this.auth.login(username, password, totp, req.ip ?? 'unknown');
    res.cookie(SESSION_COOKIE, token, {
      httpOnly: true,
      secure: this.config.COOKIE_SECURE,
      sameSite: 'strict',
      path: '/',
      expires: session.expiresAt,
    });
    return { user: session.user };
  }

  @Post('logout')
  @HttpCode(204)
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<void> {
    await this.auth.logout(readSessionToken(req));
    res.clearCookie(SESSION_COOKIE, { httpOnly: true, secure: this.config.COOKIE_SECURE, sameSite: 'strict', path: '/' });
  }

  @Get('me')
  @UseGuards(OwnerGuard)
  me(@Req() req: AuthedRequest): MeResponse {
    if (!req.session) throw new UnauthorizedException();
    return { user: req.session.user };
  }
}
