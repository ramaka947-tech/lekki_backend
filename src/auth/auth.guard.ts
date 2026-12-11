import { CanActivate, ExecutionContext, ForbiddenException, Injectable, SetMetadata, UnauthorizedException, createParamDecorator } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { PrismaService } from '../prisma/prisma.service';

export interface AuthUser { sub: string; role: 'PARENT' | 'ADMIN' }

export const Public = () => SetMetadata('public', true);
export const AdminOnly = () => SetMetadata('admin', true);
export const CurrentUser = createParamDecorator((_: unknown, ctx: ExecutionContext): AuthUser => ctx.switchToHttp().getRequest().user);

/** Garde globale : toutes les routes demandent un jeton, sauf celles marquées @Public(). */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private jwt: JwtService, private reflector: Reflector, private prisma: PrismaService) {}

  async canActivate(ctx: ExecutionContext) {
    const targets = [ctx.getHandler(), ctx.getClass()];
    if (this.reflector.getAllAndOverride<boolean>('public', targets)) return true;
    const req = ctx.switchToHttp().getRequest();
    const [type, token] = (req.headers.authorization ?? '').split(' ');
    if (type !== 'Bearer' || !token) throw new UnauthorizedException();
    try {
      req.user = await this.jwt.verifyAsync<AuthUser>(token);
    } catch {
      throw new UnauthorizedException();
    }
    // Le rôle et le statut sont relus en base : une suspension ou un retrait des droits admin s'applique tout de suite.
    const account = await this.prisma.parent.findUnique({ where: { id: req.user.sub }, select: { role: true, status: true } });
    if (!account || account.status === 'suspended') throw new UnauthorizedException();
    req.user.role = account.role;
    if (this.reflector.getAllAndOverride<boolean>('admin', targets) && account.role !== 'ADMIN') {
      throw new ForbiddenException();
    }
    return true;
  }
}
