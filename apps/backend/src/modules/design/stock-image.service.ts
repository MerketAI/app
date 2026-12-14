import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { LibraryService } from '../library/library.service';
import { ArtDirection, ThemeId } from './post-themes';
import { STOCK_TOPICS, StockTopic } from './stock-topics';

/** What the library hands the layout engine: the picture and where its subject sits. */
export interface StockPick {
  id: string;
  url: string;
  slug: string;
  category: string;
  /** The same post asked for again: the picture it already has, not charged twice. */
  repeat: boolean;
  prompt?: string;
  topic: string;
  scene: string;
  /** Background position in percent, so a crop keeps the subject in view. */
  focus: { x?: number; y?: number };
}

export interface StockRequest {
  /** A topic slug the assistant named, or "none" to skip the library. */
  topic?: string;
  /**
   * Identifies the post (topic + headline). Asking again for the same post,
   * e.g. its story size, gets the same picture at no charge.
   */
  briefKey: string;
  theme: ThemeId;
  direction?: ArtDirection;
  /** The provider's brand colour (#rrggbb). */
  brandColour?: string;
}

type Candidate = {
  id: string;
  slug: string;
  topic: string;
  type: string;
  style: string | null;
  people: string | null;
  dominantHex: string | null;
  textSafeArea: string | null;
  season: string | null;
  url1080: string;
  prompt: string | null;
};

/** Where library pictures are filed in each provider's own library. */
export const STOCK_SOURCE = 'quick-care-library';
/** A provider is not shown the same picture again within this many library picks. */
export const STOCK_REPEAT_WINDOW = 30;

const STYLE_TYPES: Record<string, string[]> = {
  photographic: ['photo', 'photo+3d', 'photo-flatlay'],
  illustration: ['illustration'],
  'flat-vector': ['illustration'],
  '3d': ['3d', 'photo+3d'],
};

const SEASON_MONTHS: Record<string, number[]> = {
  monsoon: [6, 7, 8, 9],
  summer: [3, 4, 5, 6],
  winter: [11, 12, 1, 2],
};

/**
 * The library topic the assistant named. Topics are never guessed from the
 * brief's words: ordinary copy ("a family at home", "visit our new clinic")
 * matches the wrong topic too often, and a wrong picture is worse than a new one.
 */
export function resolveStockTopic(named: string | undefined): StockTopic | null {
  const slug = String(named || '').trim().toLowerCase();
  if (!slug || slug === 'none') return null;
  return STOCK_TOPICS.find((t) => t.slug === slug) || null;
}

/** 0 (identical) to 1 (opposite) between two #rrggbb colours. */
export function colourDistance(a?: string | null, b?: string | null): number {
  const rgb = (hex?: string | null) => {
    const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || '').trim());
    if (!m) return null;
    const n = parseInt(m[1], 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  };
  const x = rgb(a);
  const y = rgb(b);
  if (!x || !y) return 0.5;
  return Math.sqrt(x.reduce((sum, v, i) => sum + (v - y[i]) ** 2, 0)) / Math.sqrt(3 * 255 ** 2);
}

/** Where to anchor the crop: the subject sits opposite the picture's empty space. */
export function focusFor(textSafeArea?: string | null): { x?: number; y?: number } {
  switch (textSafeArea) {
    case 'left':
      return { x: 72 };
    case 'right':
      return { x: 28 };
    case 'top':
      return { y: 72 };
    case 'bottom':
      return { y: 28 };
    default:
      return {};
  }
}

/** How well a library picture suits this post; higher is better. */
export function scoreStockImage(image: Candidate, request: StockRequest, month: number): number {
  let score = 0;
  if (image.style === request.theme) score += 3;
  const wanted = request.direction?.style && STYLE_TYPES[request.direction.style];
  if (wanted && wanted.includes(image.type)) score += 2;
  score += (1 - colourDistance(image.dominantHex, request.brandColour)) * 2;

  const people = image.people || 'none';
  const subject = `${request.direction?.subject || ''} ${request.direction?.audience || ''}`.toLowerCase();
  if (request.direction?.framing === 'object' && people === 'none') score += 1;
  if (/\b(child|children|kid|kids|baby|infant)\b/.test(subject) && /child|baby/.test(people)) score += 1;
  if (/\b(elderly|senior|old|grand)/.test(subject) && /elderly|senior/.test(people)) score += 1;
  if (/\b(woman|women|mother|lady|girl)\b/.test(subject) && /woman|mother|women/.test(people)) score += 0.5;

  const months = image.season && SEASON_MONTHS[image.season];
  if (months && months.includes(month)) score += 0.5;
  return score;
}

/**
 * Picks a reviewed picture from Quick Care's shared library for a post, so a
 * fitting picture costs a lookup instead of an image model. Returns null when
 * nothing fits; the caller then draws a new picture.
 */
@Injectable()
export class StockImageService {
  private readonly logger = new Logger(StockImageService.name);
  /** Replaceable in tests. */
  random: () => number = Math.random;

  constructor(
    private prisma: PrismaService,
    private library: LibraryService,
  ) {}

  /** Chooses a picture without recording anything; call commit() once it is paid for. */
  async choose(userId: string, request: StockRequest): Promise<StockPick | null> {
    const topic = resolveStockTopic(request.topic);
    if (!topic) {
      this.logger.log(`library miss: no topic (named=${request.topic || '-'})`);
      return null;
    }
    let candidates: Candidate[];
    try {
      candidates = await this.prisma.stockImage.findMany({
        where: { topic: topic.slug, active: true },
        select: { id: true, slug: true, topic: true, type: true, style: true, people: true, dominantHex: true, textSafeArea: true, season: true, url1080: true, prompt: true },
      });
    } catch (error) {
      // A missing table or a database hiccup must never stop a post being made.
      this.logger.warn(`Library lookup failed: ${(error as Error).message}`);
      return null;
    }
    if (!candidates.length) {
      this.logger.log(`library miss: topic=${topic.slug} has no active pictures`);
      return null;
    }

    // Newest first.
    const recent = await this.prisma.libraryAsset
      .findMany({
        where: { userId, source: STOCK_SOURCE },
        orderBy: { updatedAt: 'desc' },
        take: STOCK_REPEAT_WINDOW,
        select: { url: true, metadata: true },
      })
      .catch(() => [] as { url: string; metadata: unknown }[]);

    const toPick = (image: Candidate, repeat: boolean): StockPick => ({
      id: image.id,
      url: image.url1080,
      slug: image.slug,
      category: topic.category,
      repeat,
      prompt: image.prompt || undefined,
      topic: topic.slug,
      scene: image.prompt || topic.slug.replace(/-/g, ' '),
      focus: focusFor(image.textSafeArea),
    });

    // The same post asked for again (another size, a retry) keeps its picture.
    const same = recent.find((r) => (r.metadata as { briefKey?: string } | null)?.briefKey === request.briefKey);
    const again = same && candidates.find((c) => c.url1080 === same.url);
    if (again) {
      this.logger.log(`library repeat: topic=${topic.slug} slug=${again.slug}`);
      return toPick(again, true);
    }

    // Leave out what this provider was given recently; once everything was,
    // reuse the one given longest ago, never the last post's picture.
    const age = new Map(recent.map((r, i) => [r.url, i]));
    const fresh = candidates.filter((c) => !age.has(c.url1080));
    const pool = fresh.length
      ? fresh
      : [candidates.reduce((oldest, c) => ((age.get(c.url1080) ?? 0) > (age.get(oldest.url1080) ?? 0) ? c : oldest))];

    const month = new Date().getMonth() + 1;
    const ranked = pool
      .map((image) => ({ image, score: scoreStockImage(image, request, month) }))
      .sort((a, b) => b.score - a.score);
    // One of the best few, so two clinics asking the same thing rarely get the same picture.
    const top = ranked.slice(0, Math.min(3, ranked.length));
    const chosen = top[Math.floor(this.random() * top.length)]?.image || ranked[0].image;
    this.logger.log(`library hit: topic=${topic.slug} slug=${chosen.slug} pool=${pool.length}/${candidates.length}`);
    return toPick(chosen, false);
  }

  /** Files the chosen picture in the provider's library and counts the use. Returns the library id. */
  async commit(userId: string, pick: StockPick, briefKey: string): Promise<string | undefined> {
    const filed = await this.library.recordQuietly(userId, {
      kind: 'stock',
      folder: `stock/${pick.category}/${pick.topic}`,
      title: `${pick.topic.replace(/-/g, ' ')} (Quick Care library)`,
      tags: ['quick-care-library', pick.category, pick.topic],
      url: pick.url,
      storageKey: `library/global/${pick.slug}`,
      mimeType: 'image/jpeg',
      extension: 'jpg',
      source: STOCK_SOURCE,
      prompt: pick.prompt,
      scene: pick.prompt,
      metadata: { stockImageId: pick.id, slug: pick.slug, topic: pick.topic, briefKey },
    });
    if (!pick.repeat) {
      await this.prisma.stockImage
        .update({ where: { id: pick.id }, data: { usageCount: { increment: 1 } } })
        .catch(() => undefined);
    }
    return filed?.id;
  }
}
