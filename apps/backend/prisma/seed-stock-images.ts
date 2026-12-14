/**
 * Loads Quick Care's reviewed picture library into object storage and the
 * stock_images table, so posts can use a fitting picture before drawing one.
 *
 *   npm run stock:seed -- --root "C:/Quick Care/sosial media posts/library" --dry-run
 *   npm run stock:seed -- --root "C:/Quick Care/sosial media posts/library"
 *
 * The library folder holds index.json and <category>/<topic>/<file>. For each
 * picture this uploads the original and a 1080-px-wide JPEG (the copy posts
 * render from) under library/global/, works out its dominant colour, and
 * upserts its row by slug. Re-running is safe: files already uploaded are not
 * sent again, and pictures no longer in the index are switched off, not deleted.
 *
 * Flagged pictures (qa.flag in the index) start inactive unless
 * --include-flagged is given; switch them on one by one after a look.
 * Whether a picture is on or off is only set when its row is first created,
 * so a choice made by hand survives a re-run - which also means a picture
 * flagged in a later index stays on until it is switched off by hand.
 *
 * Storage uses the same R2/S3 settings as the API (admin credentials or env),
 * so run it with the API's DATABASE_URL and CREDENTIALS_ENCRYPTION_KEY.
 */
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { promises as fs } from 'fs';
import * as path from 'path';
import * as sharp from 'sharp';
import { PrismaModule } from '../src/prisma/prisma.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { CredentialsModule } from '../src/modules/credentials/credentials.module';
import { UploadModule } from '../src/modules/upload/upload.module';
import { UploadService } from '../src/modules/upload/upload.service';

interface IndexItem {
  id: string;
  file: string;
  category: string;
  topic: string;
  type: string;
  style?: string;
  mood?: string;
  colour?: string[];
  people?: string;
  textSafeArea?: string;
  season?: string;
  source?: { provider?: string; creationId?: string; prompt?: string };
  qa?: { flag?: string };
}

@Module({
  imports: [ConfigModule.forRoot({ isGlobal: true, envFilePath: ['.env.local', '.env'] }), PrismaModule, CredentialsModule, UploadModule],
})
class SeedModule {}

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
const flag = (name: string) => process.argv.includes(`--${name}`);

const MIME: Record<string, string> = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' };

async function main() {
  const root = arg('root');
  if (!root) throw new Error('Pass --root <library folder containing index.json>.');
  const dryRun = flag('dry-run');
  const includeFlagged = flag('include-flagged');
  const limit = Number(arg('limit')) || Infinity;
  const concurrency = Math.max(1, Math.min(12, Number(arg('concurrency')) || 6));

  const index = JSON.parse(await fs.readFile(path.join(root, 'index.json'), 'utf8')) as { items: IndexItem[] };
  const items = index.items.slice(0, limit);
  console.log(`${items.length} pictures in the index${dryRun ? ' (dry run: nothing uploaded or written)' : ''}`);

  // A dry run reads and measures every file but touches neither storage nor the database.
  const app = dryRun ? null : await NestFactory.createApplicationContext(SeedModule, { logger: ['error', 'warn'] });
  const prisma = app?.get(PrismaService);
  const upload = app?.get(UploadService);

  let done = 0;
  let uploaded = 0;
  const failures: string[] = [];
  const queue = [...items];

  async function one(item: IndexItem) {
    const file = path.join(root!, item.file);
    const ext = path.extname(file).toLowerCase();
    const base = path.basename(file, ext);
    const folder = `library/global/${item.category}/${item.topic}`;
    const original = await fs.readFile(file);
    const image = sharp(original);
    const [meta, stats] = await Promise.all([image.metadata(), image.stats()]);
    const { r, g, b } = stats.dominant;
    const dominantHex = `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`;

    let url = `${folder}/${base}${ext}`;
    let url1080 = `${folder}/1080/${base}.jpg`;
    if (upload) {
      const existing = await upload.objectUrlIfExists(url);
      if (existing) url = existing;
      else {
        url = (await upload.uploadBuffer(original, { folder, fileName: base, extension: ext.slice(1), contentType: MIME[ext] || 'application/octet-stream' })).url;
        uploaded++;
      }
      const existing1080 = await upload.objectUrlIfExists(url1080);
      if (existing1080) url1080 = existing1080;
      else {
        const small = await sharp(original).resize({ width: 1080, withoutEnlargement: true }).jpeg({ quality: 82, mozjpeg: true }).toBuffer();
        url1080 = (await upload.uploadBuffer(small, { folder: `${folder}/1080`, fileName: base, extension: 'jpg', contentType: 'image/jpeg' })).url;
        uploaded++;
      }
    }

    const data = {
      category: item.category,
      topic: item.topic,
      type: item.type,
      style: item.style || null,
      mood: item.mood || null,
      colours: item.colour || [],
      dominantHex,
      people: item.people || null,
      textSafeArea: item.textSafeArea || null,
      season: item.season || null,
      url,
      url1080,
      width: meta.width || null,
      height: meta.height || null,
      prompt: item.source?.prompt || null,
      qaFlag: item.qa?.flag || null,
      source: item.source?.provider || 'magnific',
      sourceId: item.source?.creationId || null,
    };
    if (prisma) {
      await prisma.stockImage.upsert({
        where: { slug: item.id },
        // A picture switched on or off by hand keeps that choice on a re-run.
        create: { slug: item.id, ...data, active: includeFlagged || !item.qa?.flag },
        update: data,
      });
    }
  }

  async function worker() {
    for (let item = queue.shift(); item; item = queue.shift()) {
      try {
        await one(item);
      } catch (error) {
        failures.push(`${item.id}: ${(error as Error).message}`);
      }
      if (++done % 50 === 0 || done === items.length) console.log(`  ${done}/${items.length}`);
    }
  }
  await Promise.all(Array.from({ length: concurrency }, worker));

  if (prisma && limit === Infinity) {
    const { count } = await prisma.stockImage.updateMany({
      where: { slug: { notIn: index.items.map((i) => i.id) }, active: true },
      data: { active: false },
    });
    if (count) console.log(`Switched off ${count} pictures no longer in the index.`);
  }

  const flagged = items.filter((i) => i.qa?.flag).length;
  console.log(`Done: ${done - failures.length} pictures, ${uploaded} files uploaded, ${flagged} flagged${includeFlagged ? '' : ' (inactive)'}.`);
  if (failures.length) {
    console.error(`${failures.length} failed:\n  ${failures.join('\n  ')}`);
    process.exitCode = 1;
  }
  await app?.close();
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
