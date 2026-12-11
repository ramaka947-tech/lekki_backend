import { PrismaClient } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import * as fs from 'fs';
import * as path from 'path';
import 'dotenv/config';

/**
 * Remplit la base : langues, niveaux, contenus de départ, règles par défaut et compte admin.
 * Ne crée aucune famille, aucun enfant ni aucun paiement. Peut être relancé sans risque :
 * un contenu déjà présent n'est pas écrasé (les modifications faites dans l'admin sont gardées).
 */
const prisma = new PrismaClient();
const content = JSON.parse(fs.readFileSync(path.join(__dirname, 'content.json'), 'utf8'));

async function main() {
  await prisma.language.upsert({ where: { code: 'fr' }, create: { code: 'fr', name: 'Français', order: 0 }, update: {} });
  await prisma.language.upsert({ where: { code: 'en' }, create: { code: 'en', name: 'Anglais', order: 1 }, update: {} });

  let level1 = await prisma.level.findFirst({ where: { order: 1 } });
  if (!level1) level1 = await prisma.level.create({ data: { name: 'Niveau 1', description: 'Premiers mots', order: 1 } });
  if (!(await prisma.level.findFirst({ where: { order: 2 } }))) await prisma.level.create({ data: { name: 'Niveau 2', description: 'Petites phrases', order: 2 } });
  if (!(await prisma.level.findFirst({ where: { order: 3 } }))) await prisma.level.create({ data: { name: 'Niveau 3', description: 'Lire et converser', order: 3 } });

  for (const { words, ...t } of content.themes) {
    await prisma.theme.upsert({ where: { id: t.id }, create: { ...t, levelId: level1.id }, update: {} });
    for (const w of words) await prisma.word.upsert({ where: { id: w.id }, create: { ...w, themeId: t.id }, update: {} });
  }
  for (const r of content.reading) await prisma.readingText.upsert({ where: { id: r.id }, create: r, update: {} });
  for (const r of content.twisters) await prisma.twister.upsert({ where: { id: r.id }, create: r, update: {} });
  for (const r of content.topics) await prisma.speechTopic.upsert({ where: { id: r.id }, create: r, update: {} });
  for (const r of content.conversations) await prisma.conversation.upsert({ where: { id: r.id }, create: r, update: {} });
  await prisma.appRules.upsert({ where: { id: 1 }, create: { id: 1 }, update: {} });

  const email = (process.env.ADMIN_EMAIL ?? '').toLowerCase();
  const password = process.env.ADMIN_PASSWORD ?? '';
  if (email && password.length >= 8) {
    const passwordHash = await bcrypt.hash(password, 10);
    await prisma.parent.upsert({ where: { email }, create: { email, passwordHash, role: 'ADMIN' }, update: { role: 'ADMIN', passwordHash, status: 'active' } });
    console.log('Compte admin prêt : ' + email);
  } else {
    console.log('ADMIN_EMAIL / ADMIN_PASSWORD (8 caractères min.) absents du .env : pas de compte admin créé.');
  }
  console.log(`Contenus : ${content.themes.length} thèmes, ${content.reading.length} textes, ${content.twisters.length} virelangues, ${content.topics.length} sujets, ${content.conversations.length} conversations.`);
}

main().finally(() => prisma.$disconnect());
