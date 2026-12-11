import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import * as fs from 'fs';
import { UPLOAD_DIR } from './admin/pedagogy.controller';
import { ValidationPipe } from '@nestjs/common';
import { AppModule } from './app.module';

async function bootstrap() {
  if (!process.env.JWT_SECRET) throw new Error('JWT_SECRET manquant : copiez .env.example vers .env');
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  // Images et sons importés depuis l'admin
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
  app.useStaticAssets(UPLOAD_DIR, { prefix: '/uploads/' });
  app.setGlobalPrefix('api');
  // Plusieurs adresses possibles, séparées par des virgules (ex. le site Vercel + localhost)
  const origins = (process.env.FRONTEND_URL ?? 'http://localhost:5173').split(',').map((o) => o.trim().replace(/\/$/, '')).filter(Boolean);
  app.enableCors({ origin: origins });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  const port = Number(process.env.PORT ?? 3000);
  await app.listen(port, '0.0.0.0');
  console.log(`Lekki API sur http://localhost:${port}/api`);
}
bootstrap();
