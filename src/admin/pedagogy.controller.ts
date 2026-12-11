import { BadRequestException, Body, Controller, Delete, Get, NotFoundException, Param, Post, Put, Res, UploadedFile, UseInterceptors } from '@nestjs/common';
import type { Response } from 'express';
import { FileInterceptor } from '@nestjs/platform-express';
import { IsBoolean, IsInt, IsOptional, IsString, Length, Max, Min } from 'class-validator';
import { randomBytes } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { PrismaService } from '../prisma/prisma.service';
import { AdminOnly, CurrentUser, Public, type AuthUser } from '../auth/auth.guard';

const LANGS = ['fr', 'en'];
const ID = /^[a-z0-9][a-z0-9-]{1,60}$/;

class LanguageDto {
  @IsString() @Length(1, 40) name: string;
  @IsBoolean() enabled: boolean;
  @IsInt() @Min(0) @Max(99) order: number;
}
class LevelDto {
  @IsString() @Length(1, 40) name: string;
  @IsOptional() @IsString() @Length(0, 120) description?: string;
  @IsInt() @Min(0) @Max(99) order: number;
}

/* ---------- Validation des contenus oraux (champs autorisés et types) ---------- */
type Kind = 'reading' | 'twisters' | 'topics' | 'conversations';
const str = (v: unknown, name: string, max = 400) => {
  if (typeof v !== 'string' || !v.trim() || v.length > max) throw new BadRequestException(`Champ « ${name} » invalide.`);
  return v.trim();
};
const lang = (v: unknown) => { if (!LANGS.includes(v as string)) throw new BadRequestException('Langue invalide.'); return v as string; };
const num = (v: unknown, def = 0) => (Number.isFinite(Number(v)) ? Math.max(0, Math.min(999, Math.round(Number(v)))) : def);
const bool = (v: unknown) => v !== false;

function clean(kind: Kind, b: Record<string, unknown>) {
  const base = { lang: lang(b.lang), order: num(b.order), published: bool(b.published) };
  switch (kind) {
    case 'reading':
      return { ...base, title: str(b.title, 'titre', 80), sticker: str(b.sticker, 'sticker', 30), text: str(b.text, 'texte', 600), level: Math.min(3, Math.max(1, num(b.level, 1))) };
    case 'twisters':
      return { ...base, sound: str(b.sound, 'son', 30), text: str(b.text, 'texte', 300) };
    case 'topics': {
      const helpers = Array.isArray(b.helpers) ? b.helpers.map((h, i) => str(h, `question ${i + 1}`, 120)).slice(0, 5) : [];
      if (!helpers.length) throw new BadRequestException('Ajoutez au moins une question d’aide.');
      return { ...base, title: str(b.title, 'titre', 80), sticker: str(b.sticker, 'sticker', 30), helpers };
    }
    case 'conversations': {
      const EXPECT = ['name', 'number', 'yesno', 'choice', 'words', 'free'];
      if (!Array.isArray(b.turns) || !b.turns.length || b.turns.length > 8) throw new BadRequestException('Une conversation doit avoir de 1 à 8 tours.');
      const turns = b.turns.map((t: Record<string, unknown>, i: number) => {
        const e = (t.expect ?? {}) as Record<string, unknown>;
        if (!EXPECT.includes(e.type as string)) throw new BadRequestException(`Tour ${i + 1} : type de réponse invalide.`);
        const react = Array.isArray(t.react) ? [str(t.react[0], 'réaction oui', 200), str(t.react[1], 'réaction non', 200)] : str(t.react, 'réaction', 200);
        const expect: Record<string, unknown> = { type: e.type };
        if (e.type === 'words') expect.any = (Array.isArray(e.any) ? e.any : []).map((w) => str(w, 'mot attendu', 40));
        if (e.type === 'choice') {
          expect.slot = str(e.slot, 'nom du choix', 20);
          const opts = (e.options ?? {}) as Record<string, unknown>;
          expect.options = Object.fromEntries(Object.entries(opts).map(([k, v]) => [str(k, 'option', 40), (Array.isArray(v) ? v : [k]).map((w) => str(w, 'mot', 40))]));
        }
        if (e.type === 'words' && !(expect.any as string[]).length) throw new BadRequestException(`Tour ${i + 1} : ajoutez au moins un mot attendu.`);
        return { say: str(t.say, `phrase de Lekki ${i + 1}`, 200), hint: str(t.hint, `exemple ${i + 1}`, 200), expect, react };
      });
      return { ...base, title: str(b.title, 'titre', 80), sticker: str(b.sticker, 'sticker', 30), bye: str(b.bye, 'au revoir', 200), turns };
    }
  }
}

/** Gestion pédagogique : langues, niveaux, parcours, mots et contenus oraux, sans toucher au code. */
@AdminOnly()
@Controller('admin')
export class PedagogyController {
  constructor(private prisma: PrismaService) {}

  private log(adminId: string, action: string, target?: string) {
    return this.prisma.adminLog.create({ data: { adminId, action, target } }).catch(() => null);
  }

  private model(kind: string) {
    const m = { reading: this.prisma.readingText, twisters: this.prisma.twister, topics: this.prisma.speechTopic, conversations: this.prisma.conversation }[kind];
    if (!m) throw new BadRequestException('Type de contenu inconnu.');
    return m as unknown as {
      findMany: (a: unknown) => Promise<unknown[]>;
      upsert: (a: unknown) => Promise<unknown>;
      delete: (a: unknown) => Promise<unknown>;
    };
  }

  /* Langues */
  @Get('languages')
  languages() { return this.prisma.language.findMany({ orderBy: { order: 'asc' } }); }

  @Put('languages/:code')
  async saveLanguage(@CurrentUser() u: AuthUser, @Param('code') code: string, @Body() dto: LanguageDto) {
    if (!LANGS.includes(code)) throw new BadRequestException('Seuls le français et l’anglais sont pris en charge pour l’instant.');
    const r = await this.prisma.language.upsert({ where: { code }, create: { code, ...dto }, update: dto });
    await this.log(u.sub, `Langue ${code} modifiée`, code);
    return r;
  }

  /* Niveaux */
  @Get('levels')
  levels() { return this.prisma.level.findMany({ orderBy: { order: 'asc' }, include: { _count: { select: { themes: true } } } }); }

  @Post('levels')
  async createLevel(@CurrentUser() u: AuthUser, @Body() dto: LevelDto) {
    const r = await this.prisma.level.create({ data: dto });
    await this.log(u.sub, `Niveau créé : ${dto.name}`, r.id);
    return r;
  }

  @Put('levels/:id')
  async saveLevel(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: LevelDto) {
    const r = await this.prisma.level.update({ where: { id }, data: dto });
    await this.log(u.sub, `Niveau modifié : ${dto.name}`, id);
    return r;
  }

  @Delete('levels/:id')
  async deleteLevel(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    await this.prisma.level.delete({ where: { id } }); // les thèmes du niveau restent, sans niveau
    await this.log(u.sub, 'Niveau supprimé', id);
    return { ok: true };
  }

  /* Parcours : thèmes avec leurs mots, y compris les brouillons */
  @Get('themes')
  themes() {
    return this.prisma.theme.findMany({ orderBy: { order: 'asc' }, include: { level: true, words: { orderBy: { order: 'asc' } } } });
  }

  /* Contenus oraux */
  @Get('content/:kind')
  list(@Param('kind') kind: Kind) {
    return this.model(kind).findMany({ orderBy: [{ lang: 'asc' }, { order: 'asc' }] });
  }

  @Put('content/:kind/:id')
  async save(@CurrentUser() u: AuthUser, @Param('kind') kind: Kind, @Param('id') id: string, @Body() body: Record<string, unknown>) {
    if (!ID.test(id)) throw new BadRequestException('Identifiant invalide (lettres minuscules, chiffres et tirets).');
    const data = clean(kind, body);
    const r = await this.model(kind).upsert({ where: { id }, create: { id, ...data }, update: data });
    await this.log(u.sub, `Contenu enregistré (${kind})`, id);
    return r;
  }

  @Delete('content/:kind/:id')
  async remove(@CurrentUser() u: AuthUser, @Param('kind') kind: Kind, @Param('id') id: string) {
    await this.model(kind).delete({ where: { id } });
    await this.log(u.sub, `Contenu supprimé (${kind})`, id);
    return { ok: true };
  }
}

/* ---------- Médias : images et sons importés ---------- */
export const UPLOAD_DIR = path.join(process.cwd(), 'uploads');
const ALLOWED = ['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml', 'audio/mpeg', 'audio/mp4', 'audio/wav', 'audio/x-wav', 'audio/ogg', 'audio/webm'];

@AdminOnly()
@Controller('admin/media')
export class MediaController {
  constructor(private prisma: PrismaService) {}

  @Get()
  list() {
    return this.prisma.media.findMany({ orderBy: { createdAt: 'desc' }, select: { id: true, filename: true, mime: true, size: true, url: true, createdAt: true } });
  }

  @Post()
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 5 * 1024 * 1024 } }))
  async upload(@CurrentUser() u: AuthUser, @UploadedFile() file?: Express.Multer.File) {
    if (!file) throw new BadRequestException('Aucun fichier reçu.');
    if (!ALLOWED.includes(file.mimetype)) throw new BadRequestException('Format non accepté (images PNG, JPG, WebP, SVG ou sons MP3, M4A, WAV, OGG).');
    // Le fichier est gardé dans la base : il survit aux redéploiements de l'hébergeur (disque effacé à chaque mise en ligne).
    const id = randomBytes(12).toString('hex');
    const api = (process.env.PUBLIC_API_URL ?? 'http://localhost:3000/api').replace(/\/$/, '');
    const m = await this.prisma.media.create({
      data: { id, filename: file.originalname.slice(0, 120), mime: file.mimetype, size: file.size, url: `${api}/media/${id}`, data: file.buffer },
      select: { id: true, filename: true, mime: true, size: true, url: true, createdAt: true },
    });
    await this.prisma.adminLog.create({ data: { adminId: u.sub, action: `Fichier importé : ${m.filename}`, target: m.id } }).catch(() => null);
    return m;
  }

  @Delete(':id')
  async remove(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    const m = await this.prisma.media.delete({ where: { id }, select: { id: true, filename: true, url: true } });
    // Les mots qui utilisaient ce fichier reviennent au sticker et à la voix automatique.
    await this.prisma.word.updateMany({ where: { imageUrl: m.url }, data: { imageUrl: null } });
    await this.prisma.word.updateMany({ where: { audioUrl: m.url }, data: { audioUrl: null } });
    // Anciens fichiers importés avant le stockage en base
    if (m.url.includes('/uploads/')) {
      const file = path.join(UPLOAD_DIR, path.basename(m.url));
      if (file.startsWith(UPLOAD_DIR)) fs.rmSync(file, { force: true });
    }
    await this.prisma.adminLog.create({ data: { adminId: u.sub, action: `Fichier supprimé : ${m.filename}`, target: id } }).catch(() => null);
    return { ok: true };
  }
}

/** Lecture publique des images et sons (l'appli enfant les affiche sans être admin). */
@Public()
@Controller('media')
export class PublicMediaController {
  constructor(private prisma: PrismaService) {}

  @Get(':id')
  async get(@Param('id') id: string, @Res() res: Response) {
    if (!/^[a-f0-9]{24}$/.test(id)) throw new NotFoundException();
    const m = await this.prisma.media.findUnique({ where: { id }, select: { mime: true, data: true } });
    if (!m?.data) throw new NotFoundException();
    res.set({
      'Content-Type': m.mime,
      'Cache-Control': 'public, max-age=31536000, immutable',
      'X-Content-Type-Options': 'nosniff',
      // Un SVG importé ne peut pas exécuter de script
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
      'Cross-Origin-Resource-Policy': 'cross-origin',
    });
    res.send(Buffer.from(m.data));
  }
}
