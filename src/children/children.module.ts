import { Body, Controller, Delete, Get, Injectable, Module, NotFoundException, Param, Patch, Post, UnauthorizedException } from '@nestjs/common';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsIn, IsInt, IsOptional, IsString, Length, Max, Min, ValidateIf } from 'class-validator';
import * as bcrypt from 'bcryptjs';
import type { Child } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CurrentUser, type AuthUser } from '../auth/auth.guard';

const AVATARS = ['frog', 'owl', 'fox', 'turtle'];
const LANGS = ['fr', 'en'];
/** Stickers utilisables dans le code secret */
const CODE_STICKERS = ['cat', 'fish', 'apple', 'star', 'ball', 'heart'];

/** Ce que l'appli reçoit : jamais le code haché. */
const toPublic = ({ codeHash, ...c }: Child) => ({ ...c, hasCode: !!codeHash });
const hashCode = (code: string[]) => bcrypt.hash(code.join('-'), 10);
/** Essais ratés récents par profil (anti « devinette » entre frères et sœurs) */
const failed = new Map<string, { count: number; at: number }>();

class CreateChildDto {
  @IsString() @Length(1, 20) name: string;
  @IsInt() @Min(3) @Max(14) age: number;
  @IsIn(AVATARS) avatar: string;
  @IsIn(LANGS) learnLang: 'fr' | 'en';
  @IsIn(LANGS) uiLang: 'fr' | 'en';
}

class UpdateChildDto {
  @IsOptional() @IsString() @Length(1, 20) name?: string;
  @IsOptional() @IsInt() @Min(3) @Max(14) age?: number;
  @IsOptional() @IsIn(AVATARS) avatar?: string;
  @IsOptional() @IsIn(LANGS) learnLang?: 'fr' | 'en';
  @IsOptional() @IsIn(LANGS) uiLang?: 'fr' | 'en';
  /** null = supprimer le code (réinitialisation par le parent) */
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsArray() @ArrayMinSize(3) @ArrayMaxSize(3) @IsIn(CODE_STICKERS, { each: true })
  code?: string[] | null;
}

class UnlockDto {
  @IsArray() @ArrayMinSize(3) @ArrayMaxSize(3) @IsIn(CODE_STICKERS, { each: true }) code: string[];
}

@Injectable()
export class ChildrenService {
  constructor(private prisma: PrismaService) {}

  /** Vérifie que l'enfant appartient bien au parent connecté. */
  async own(parentId: string, childId: string) {
    const child = await this.prisma.child.findFirst({ where: { id: childId, parentId } });
    if (!child) throw new NotFoundException('Profil introuvable.');
    return child;
  }
}

@Controller('children')
class ChildrenController {
  constructor(private prisma: PrismaService, private children: ChildrenService) {}

  @Get()
  async list(@CurrentUser() u: AuthUser) {
    const kids = await this.prisma.child.findMany({ where: { parentId: u.sub }, orderBy: { createdAt: 'asc' } });
    return kids.map(toPublic);
  }

  @Post()
  async create(@CurrentUser() u: AuthUser, @Body() dto: CreateChildDto) {
    return toPublic(await this.prisma.child.create({ data: { ...dto, parentId: u.sub } }));
  }

  @Patch(':id')
  async update(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() { code, ...dto }: UpdateChildDto) {
    await this.children.own(u.sub, id);
    const codeHash = code === undefined ? undefined : code === null ? null : await hashCode(code);
    return toPublic(await this.prisma.child.update({ where: { id }, data: { ...dto, ...(codeHash !== undefined ? { codeHash } : {}) } }));
  }

  /** L'enfant ouvre son profil avec son code secret. Après 5 erreurs, il faut attendre 1 minute. */
  @Post(':id/unlock')
  async unlock(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() { code }: UnlockDto) {
    const child = await this.children.own(u.sub, id);
    const tries = failed.get(id);
    if (tries && tries.count >= 5 && Date.now() - tries.at < 60000) throw new UnauthorizedException('Trop d’essais. Attends une minute.');
    if (child.codeHash && !(await bcrypt.compare(code.join('-'), child.codeHash))) {
      failed.set(id, { count: (tries && Date.now() - tries.at < 60000 ? tries.count : 0) + 1, at: Date.now() });
      throw new UnauthorizedException('Ce n’est pas le bon code.');
    }
    failed.delete(id);
    return { ok: true };
  }

  /** Suppression complète des données de l'enfant (droit à l'effacement). */
  @Delete(':id')
  async remove(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    await this.children.own(u.sub, id);
    await this.prisma.child.delete({ where: { id } });
    return { deleted: true };
  }
}

@Module({ controllers: [ChildrenController], providers: [ChildrenService], exports: [ChildrenService] })
export class ChildrenModule {}
