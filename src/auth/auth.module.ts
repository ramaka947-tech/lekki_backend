import { BadRequestException, Body, ConflictException, Controller, Get, Injectable, Module, Post, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { IsEmail, IsOptional, IsString, Length, Matches, MinLength } from 'class-validator';
import * as bcrypt from 'bcryptjs';
import { PrismaService } from '../prisma/prisma.service';
import { CurrentUser, Public, type AuthUser } from './auth.guard';

class CredentialsDto {
  @IsEmail() email: string;
  @IsString() @MinLength(8) password: string;
}
class RegisterDto extends CredentialsDto {
  @IsOptional() @IsString() @Length(1, 40) firstName?: string;
  @IsOptional() @IsString() @Length(1, 40) lastName?: string;
  @IsOptional() @Matches(/^[+0-9 ]{7,20}$/, { message: 'Numéro de téléphone invalide.' }) phone?: string;
}

@Injectable()
export class AuthService {
  constructor(private prisma: PrismaService, private jwt: JwtService) {}

  async register({ email, password, firstName, lastName, phone }: RegisterDto) {
    const exists = await this.prisma.parent.findUnique({ where: { email: email.toLowerCase() } });
    if (exists) throw new ConflictException('Un compte existe déjà avec cet email.');
    const rules = await this.prisma.appRules.upsert({ where: { id: 1 }, create: { id: 1 }, update: {} });
    const trialEnd = new Date(Date.now() + rules.trialDays * 86400000);
    const parent = await this.prisma.parent.create({
      data: {
        email: email.toLowerCase(),
        passwordHash: await bcrypt.hash(password, 10),
        firstName: firstName?.trim() || null,
        lastName: lastName?.trim() || null,
        phone: phone?.replace(/\s+/g, ' ').trim() || null,
        lastLoginAt: new Date(),
        // Essai complet offert, durée fixée dans l'admin
        ...(rules.trialDays > 0 ? { subscription: { create: { plan: 'trial', status: 'trial', expiresAt: trialEnd } } } : {}),
      },
    });
    return this.token(parent.id, parent.role);
  }

  async login({ email, password }: CredentialsDto) {
    const parent = await this.prisma.parent.findUnique({ where: { email: email.toLowerCase() } });
    if (!parent || !(await bcrypt.compare(password, parent.passwordHash))) {
      throw new UnauthorizedException('Email ou mot de passe incorrect.');
    }
    if (parent.status === 'suspended') throw new UnauthorizedException('Ce compte est suspendu. Contactez Lekki.');
    await this.prisma.parent.update({ where: { id: parent.id }, data: { lastLoginAt: new Date() } });
    return this.token(parent.id, parent.role);
  }

  private async token(sub: string, role: 'PARENT' | 'ADMIN') {
    return { accessToken: await this.jwt.signAsync({ sub, role }), role };
  }
}

@Controller('auth')
class AuthController {
  constructor(private auth: AuthService, private prisma: PrismaService) {}

  @Public() @Post('register')
  register(@Body() dto: RegisterDto) { return this.auth.register(dto); }

  @Public() @Post('login')
  login(@Body() dto: CredentialsDto) { return this.auth.login(dto); }

  @Get('me')
  async me(@CurrentUser() user: AuthUser) {
    const p = await this.prisma.parent.findUnique({ where: { id: user.sub }, select: { id: true, email: true, role: true } });
    if (!p) throw new BadRequestException();
    return p;
  }
}

@Module({ controllers: [AuthController], providers: [AuthService] })
export class AuthModule {}
