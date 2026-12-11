import { BadRequestException, Body, Controller, Delete, Get, Module, Param, Put } from '@nestjs/common';
import { IsBoolean, IsInt, IsOptional, IsString, IsUrl, Length } from 'class-validator';
import { PrismaService } from '../prisma/prisma.service';
import { AdminOnly, CurrentUser, Public, type AuthUser } from '../auth/auth.guard';

class ThemeDto {
  @IsInt() order: number;
  @IsString() @Length(1, 60) titleFr: string;
  @IsString() @Length(1, 60) titleEn: string;
  @IsString() sticker: string;
  @IsOptional() @IsString() levelId?: string | null;
  @IsOptional() @IsBoolean() published?: boolean;
}
class WordDto {
  @IsString() themeId: string;
  @IsOptional() @IsInt() order?: number;
  @IsString() @Length(1, 40) textFr: string;
  @IsString() @Length(1, 40) textEn: string;
  @IsString() sticker: string;
  @IsOptional() @IsString() @Length(0, 120) exampleFr?: string | null;
  @IsOptional() @IsString() @Length(0, 120) exampleEn?: string | null;
  @IsOptional() @IsUrl({ require_tld: false }) imageUrl?: string | null;
  @IsOptional() @IsUrl({ require_tld: false }) audioUrl?: string | null;
}

/** Contenus pédagogiques. Ajouter un thème ou un mot ne demande aucun changement d'écran. */
@Controller()
class ContentController {
  constructor(private prisma: PrismaService) {}

  /** Format identique à src/content/themes.ts du frontend. */
  @Public() @Get('content')
  async all() {
    const themes = await this.prisma.theme.findMany({ where: { published: true }, orderBy: { order: 'asc' }, include: { words: { orderBy: { order: 'asc' } } } });
    return themes.map((t) => ({
      id: t.id,
      title: { fr: t.titleFr, en: t.titleEn },
      sticker: t.sticker,
      words: t.words.map((w) => ({
        id: w.id,
        text: { fr: w.textFr, en: w.textEn },
        sticker: w.sticker,
        ...(w.imageUrl ? { imageUrl: w.imageUrl } : {}),
        ...(w.audioUrl ? { audioUrl: w.audioUrl } : {}),
        ...(w.exampleFr && w.exampleEn ? { example: { fr: w.exampleFr, en: w.exampleEn } } : {}),
      })),
    }));
  }

  /** Contenus « Bien parler » publiés, par langue. */
  @Public() @Get('content/oral')
  async oral() {
    const [languages, reading, twisters, topics, conversations] = await Promise.all([
      this.prisma.language.findMany({ where: { enabled: true }, orderBy: { order: 'asc' } }),
      this.prisma.readingText.findMany({ where: { published: true }, orderBy: { order: 'asc' } }),
      this.prisma.twister.findMany({ where: { published: true }, orderBy: { order: 'asc' } }),
      this.prisma.speechTopic.findMany({ where: { published: true }, orderBy: { order: 'asc' } }),
      this.prisma.conversation.findMany({ where: { published: true }, orderBy: { order: 'asc' } }),
    ]);
    const byLang = <T extends { lang: string }>(xs: T[], map: (x: T) => unknown) => ({ fr: xs.filter((x) => x.lang === 'fr').map(map), en: xs.filter((x) => x.lang === 'en').map(map) });
    return {
      languages: languages.map((l) => l.code),
      reading: byLang(reading, (r) => ({ id: r.id, level: r.level, title: r.title, sticker: r.sticker, text: r.text })),
      twisters: byLang(twisters, (r) => ({ id: r.id, sound: r.sound, text: r.text })),
      topics: byLang(topics, (r) => ({ id: r.id, title: r.title, sticker: r.sticker, helpers: r.helpers })),
      conversations: byLang(conversations, (r) => ({ id: r.id, title: r.title, sticker: r.sticker, bye: r.bye, turns: r.turns })),
    };
  }

  private log(adminId: string, action: string, target: string) {
    return this.prisma.adminLog.create({ data: { adminId, action, target } }).catch(() => null);
  }
  private checkId(id: string) {
    if (!/^[a-z0-9][a-z0-9-]{0,60}$/.test(id)) throw new BadRequestException('Identifiant invalide (lettres minuscules, chiffres et tirets).');
  }

  @AdminOnly() @Put('admin/themes/:id')
  async saveTheme(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: ThemeDto) {
    this.checkId(id);
    const r = await this.prisma.theme.upsert({ where: { id }, create: { id, ...dto }, update: dto });
    await this.log(u.sub, `Thème enregistré : ${dto.titleFr}`, id);
    return r;
  }

  @AdminOnly() @Delete('admin/themes/:id')
  async deleteTheme(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    const r = await this.prisma.theme.delete({ where: { id } });
    await this.log(u.sub, `Thème supprimé : ${r.titleFr}`, id);
    return r;
  }

  @AdminOnly() @Put('admin/words/:id')
  async saveWord(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: WordDto) {
    this.checkId(id);
    const r = await this.prisma.word.upsert({ where: { id }, create: { id, ...dto }, update: dto });
    await this.log(u.sub, `Mot enregistré : ${dto.textFr}`, id);
    return r;
  }

  @AdminOnly() @Delete('admin/words/:id')
  async deleteWord(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    const r = await this.prisma.word.delete({ where: { id } });
    await this.log(u.sub, `Mot supprimé : ${r.textFr}`, id);
    return r;
  }
}

@Module({ controllers: [ContentController] })
export class ContentModule {}
