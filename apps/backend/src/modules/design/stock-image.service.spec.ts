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
    expect(resolveStockTopic('dengue')?.slug).toBe('dengue');
    expect(resolveStockTopic(' World-Heart-Day ')?.slug).toBe('world-heart-day');
  });

  it('never guesses: no topic, "none" or an unknown slug is a miss', () => {
    expect(resolveStockTopic(undefined)).toBeNull();
    expect(resolveStockTopic('none')).toBeNull();
    expect(resolveStockTopic('made-up')).toBeNull();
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
    const request = { briefKey: 'k', theme: 'clinical-clean' as const, direction: { subject: 'x', style: 'photographic' as const }, brandColour: '#0f766e' };
    const good = scoreStockImage(image(), request, 1);
    const off = scoreStockImage(image({ style: 'festive', type: 'illustration', dominantHex: '#ff00ff' }), request, 1);
    expect(good).toBeGreaterThan(off);
  });

  it('gives an in-season picture a small edge', () => {
    const request = { briefKey: 'k', theme: 'clinical-clean' as const };
    expect(scoreStockImage(image(), request, 7)).toBeGreaterThan(scoreStockImage(image(), request, 1));
  });
});

describe('StockImageService', () => {
  const make = (candidates: any[], recent: { url: string; metadata?: any }[] = []) => {
    const prisma = {
      stockImage: { findMany: jest.fn().mockResolvedValue(candidates), update: jest.fn().mockResolvedValue({}) },
      libraryAsset: { findMany: jest.fn().mockResolvedValue(recent) },
    };
    const library = { recordQuietly: jest.fn().mockResolvedValue({ id: 'asset1' }) };
    const service = new StockImageService(prisma as any, library as any);
    service.random = () => 0;
    return { service, prisma, library };
  };
  const request = { topic: 'dengue', briefKey: 'brief1', theme: 'clinical-clean' as const, brandColour: '#0f766e' };

  it('chooses the best active picture for the topic without recording anything', async () => {
    const { service, prisma, library } = make([image({ id: 'a', slug: 's-a', style: 'festive' }), image({ id: 'b', slug: 's-b' })]);
    const pick = await service.choose('u1', request);
    expect(prisma.stockImage.findMany.mock.calls[0][0].where).toEqual({ topic: 'dengue', active: true });
    expect(pick).toMatchObject({ id: 'b', slug: 's-b', topic: 'dengue', category: 'health-issue', repeat: false, focus: { x: 72 } });
    expect(library.recordQuietly).not.toHaveBeenCalled();
    expect(prisma.stockImage.update).not.toHaveBeenCalled();
  });

  it('commit files the pick in the provider library with its brief and counts the use', async () => {
    const { service, prisma, library } = make([image({ id: 'b', slug: 's-b' })]);
    const pick = (await service.choose('u1', request))!;
    expect(await service.commit('u1', pick, 'brief1')).toBe('asset1');
    expect(library.recordQuietly).toHaveBeenCalledWith('u1', expect.objectContaining({
      kind: 'stock', source: STOCK_SOURCE, storageKey: 'library/global/s-b', metadata: expect.objectContaining({ briefKey: 'brief1' }),
    }));
    expect(prisma.stockImage.update).toHaveBeenCalledWith({ where: { id: 'b' }, data: { usageCount: { increment: 1 } } });
  });

  it('gives the same post the same picture again, marked as a repeat', async () => {
    const a = image({ id: 'a', slug: 's-a', url1080: 'https://cdn.test/a.jpg', style: 'festive' });
    const b = image({ id: 'b', slug: 's-b', url1080: 'https://cdn.test/b.jpg' });
    const { service, prisma } = make([a, b], [{ url: 'https://cdn.test/a.jpg', metadata: { briefKey: 'brief1' } }]);
    const pick = (await service.choose('u1', request))!;
    expect(pick).toMatchObject({ slug: 's-a', repeat: true });
    await service.commit('u1', pick, 'brief1');
    expect(prisma.stockImage.update).not.toHaveBeenCalled();
  });

  it('does not repeat a picture the provider was given recently', async () => {
    const seen = image({ id: 'b', slug: 's-b', url1080: 'https://cdn.test/b.jpg' });
    const { service } = make([seen, image({ id: 'a', slug: 's-a', style: 'festive', url1080: 'https://cdn.test/a.jpg' })], [{ url: 'https://cdn.test/b.jpg', metadata: { briefKey: 'other' } }]);
    expect((await service.choose('u1', request))?.slug).toBe('s-a');
  });

  it('once all were used, reuses the one given longest ago, never the last one', async () => {
    const urls = ['https://cdn.test/1.jpg', 'https://cdn.test/2.jpg', 'https://cdn.test/3.jpg'];
    const { service } = make(urls.map((u, i) => image({ id: `i${i}`, slug: `s${i}`, url1080: u })), [
      { url: urls[2], metadata: {} }, { url: urls[0], metadata: {} }, { url: urls[1], metadata: {} },
    ]);
    expect((await service.choose('u1', request))?.url).toBe(urls[1]);
  });

  it('misses when no topic was named or it has no pictures', async () => {
    expect(await make([image()]).service.choose('u1', { ...request, topic: undefined })).toBeNull();
    expect(await make([image()]).service.choose('u1', { ...request, topic: 'none' })).toBeNull();
    expect(await make([]).service.choose('u1', request)).toBeNull();
  });

  it('misses quietly when the table is not there yet', async () => {
    const { service, prisma } = make([]);
    prisma.stockImage.findMany.mockRejectedValue(new Error('relation "stock_images" does not exist'));
    expect(await service.choose('u1', request)).toBeNull();
  });
});
