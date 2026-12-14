import { colourDistance, focusFor, resolveStockTopic, scoreStockImage, StockImageService, STOCK_SOURCE } from './stock-image.service';
import { STOCK_TOPICS } from './stock-topics';

const image = (over: Record<string, unknown> = {}) => ({
  id: 'i1', slug: 'qc-health-issue-dengue-01', topic: 'dengue', type: 'photo', style: 'clinical-clean',
  people: 'none', dominantHex: '#0f766e', textSafeArea: 'left', season: 'monsoon',
  url1080: 'https://cdn.test/library/global/health-issue/dengue/1080/dengue-01.jpg', prompt: 'mosquito net over a bed',
  ...over,
});

describe('resolveStockTopic', () => {
  it('uses the topic the assistant named', () => {
    expect(resolveStockTopic('dengue', 'anything')?.slug).toBe('dengue');
  });

  it('skips the library for "none"', () => {
    expect(resolveStockTopic('none', 'World Heart Day')).toBeNull();
  });

  it('finds the topic in the brief, preferring the longer phrase', () => {
    expect(resolveStockTopic(undefined, 'Celebrate World Heart Day with a free ECG')?.slug).toBe('world-heart-day');
    expect(resolveStockTopic(undefined, 'Healthy heart tips from our cardiologist')?.slug).toBe('cardiology');
  });

  it('ignores an unknown named topic and falls back to the brief', () => {
    expect(resolveStockTopic('made-up', 'Root canal at our dental clinic')?.category).toBeDefined();
  });

  it('returns null when nothing matches', () => {
    expect(resolveStockTopic(undefined, 'Our office will be closed on Monday')).toBeNull();
  });

  it('has unique topic slugs', () => {
    expect(new Set(STOCK_TOPICS.map((t) => t.slug)).size).toBe(STOCK_TOPICS.length);
  });
});

describe('scoring helpers', () => {
  it('measures colour distance from 0 to 1, neutral when unknown', () => {
    expect(colourDistance('#000000', '#000000')).toBe(0);
    expect(colourDistance('#000000', '#ffffff')).toBeCloseTo(1);
    expect(colourDistance(null, '#ffffff')).toBe(0.5);
  });

  it('anchors the crop opposite the empty space', () => {
    expect(focusFor('left')).toEqual({ x: 72 });
    expect(focusFor('top')).toEqual({ y: 72 });
    expect(focusFor('centre')).toEqual({});
  });

  it('prefers the matching theme, picture style and brand colour', () => {
    const request = { text: '', theme: 'clinical-clean' as const, direction: { subject: 'x', style: 'photographic' as const }, brandColour: '#0f766e' };
    const good = scoreStockImage(image(), request, 1);
    const off = scoreStockImage(image({ style: 'festive', type: 'illustration', dominantHex: '#ff00ff' }), request, 1);
    expect(good).toBeGreaterThan(off);
  });

  it('gives an in-season picture a small edge', () => {
    const request = { text: '', theme: 'clinical-clean' as const };
    expect(scoreStockImage(image(), request, 7)).toBeGreaterThan(scoreStockImage(image(), request, 1));
  });
});

describe('StockImageService.pick', () => {
  const make = (candidates: any[], recent: { url: string }[] = []) => {
    const prisma = {
      stockImage: { findMany: jest.fn().mockResolvedValue(candidates), update: jest.fn().mockResolvedValue({}) },
      libraryAsset: { findMany: jest.fn().mockResolvedValue(recent) },
    };
    const library = { recordQuietly: jest.fn().mockResolvedValue({ id: 'asset1' }) };
    const service = new StockImageService(prisma as any, library as any);
    service.random = () => 0;
    return { service, prisma, library };
  };
  const request = { topic: 'dengue', text: '', theme: 'clinical-clean' as const, brandColour: '#0f766e' };

  it('returns the best active picture for the topic and files it in the provider library', async () => {
    const { service, prisma, library } = make([image({ id: 'a', slug: 's-a', style: 'festive' }), image({ id: 'b', slug: 's-b' })]);
    const pick = await service.pick('u1', request);
    expect(prisma.stockImage.findMany.mock.calls[0][0].where).toEqual({ topic: 'dengue', active: true });
    expect(pick).toMatchObject({ slug: 's-b', topic: 'dengue', libraryId: 'asset1', focus: { x: 72 } });
    expect(library.recordQuietly).toHaveBeenCalledWith('u1', expect.objectContaining({ kind: 'stock', source: STOCK_SOURCE, storageKey: 'library/global/s-b' }));
    expect(prisma.stockImage.update).toHaveBeenCalledWith({ where: { id: 'b' }, data: { usageCount: { increment: 1 } } });
  });

  it('does not repeat a picture the provider was given recently', async () => {
    const seen = image({ id: 'b', slug: 's-b', url1080: 'https://cdn.test/b.jpg' });
    const { service } = make([seen, image({ id: 'a', slug: 's-a', style: 'festive', url1080: 'https://cdn.test/a.jpg' })], [{ url: 'https://cdn.test/b.jpg' }]);
    expect((await service.pick('u1', request))?.slug).toBe('s-a');
  });

  it('repeats rather than fail when every picture was used recently', async () => {
    const only = image({ url1080: 'https://cdn.test/only.jpg' });
    const { service } = make([only], [{ url: 'https://cdn.test/only.jpg' }]);
    expect((await service.pick('u1', request))?.url).toBe('https://cdn.test/only.jpg');
  });

  it('misses when the topic is unknown or has no pictures', async () => {
    expect(await make([image()]).service.pick('u1', { ...request, topic: 'none' })).toBeNull();
    expect(await make([]).service.pick('u1', request)).toBeNull();
  });

  it('misses quietly when the table is not there yet', async () => {
    const { service, prisma } = make([]);
    prisma.stockImage.findMany.mockRejectedValue(new Error('relation "stock_images" does not exist'));
    expect(await service.pick('u1', request)).toBeNull();
  });
});
