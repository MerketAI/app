import { brandColour, buildPostImageHtml, PostImageService } from './post-image.service';

describe('buildPostImageHtml', () => {
  it('is the full layout engine', () => {
    const html = buildPostImageHtml({ artworkUrl: 'http://img.test/a.png', headline: 'H', price: '₹599' });
    expect(html).toContain('class="price"');
    expect(html).toContain('window.__fitDesign');
  });
});

describe('brandColour', () => {
  it('finds a hex colour in any stored shape and falls back to teal', () => {
    expect(brandColour('["#123abc","#ffffff"]')).toBe('#123abc');
    expect(brandColour({ primary: '#AABBCC' })).toBe('#AABBCC');
    expect(brandColour(null)).toBe('#0f766e');
  });
});

describe('PostImageService.compose', () => {
  const make = (renderer = 'puppeteer', cached = false, picked: any = { id: 'art1', mediaType: 'image', url: 'http://lib.test/art1.png', scene: 'glasses on a desk' }) => {
    const deps = {
      prisma: { userProfile: { findUnique: jest.fn().mockResolvedValue({ businessName: 'Vision Eye Centre', industry: 'Healthcare', brandColors: '#0f766e' }) } },
      images: {
        generate: jest.fn().mockResolvedValue({ url: 'http://img.test/a.png', libraryId: 'gen1', provider: 'magnific', cached, warnings: [] }),
        sanitiseSubject: jest.fn((s: string) => (/Dr. [A-Z]/.test(s) ? { subject: 'a doctor', strippedNames: ['Mehta'] } : { subject: s, strippedNames: [] })),
      },
      renderer: { renderToImage: jest.fn().mockResolvedValue({ renderer, buffer: Buffer.from('png'), warning: 'no chrome' }) },
      library: {
        get: jest.fn().mockResolvedValue(picked),
        store: jest.fn().mockImplementation(async (_u: string, file: any, filing: any) =>
          ({ id: filing.kind === 'post' ? 'post1' : 'tpl1', url: `http://cdn.test/${filing.kind}.${file.extension}` })),
      },
      subs: { consumeCredits: jest.fn().mockResolvedValue({}) },
      designer: {
        isAvailable: jest.fn().mockResolvedValue(true),
        design: jest.fn().mockResolvedValue({ buffer: Buffer.from('designed'), model: 'gpt-image-2.6-flare', attempts: 1, verification: { ok: true, transcript: 'FREE', imagery: 'a doctor at a desk', problems: [] } }),
      },
    };
    const service = new PostImageService(deps.prisma as any, deps.images as any, deps.renderer as any, deps.library as any, deps.subs as any, deps.designer as any);
    return { service, ...deps };
  };

  describe('designer mode', () => {
    it('lets the image model design each size, verified, without drawing a separate picture', async () => {
      const { service, images, renderer, designer, library, subs } = make();
      const result = await service.compose('u1', { mode: 'designer', headline: 'FULL BODY CHECKUP', price: '₹599', cta: 'BOOK NOW', specs: ['instagram-feed-portrait', 'instagram-story'] });
      expect(designer.design).toHaveBeenCalledTimes(2);
      expect(designer.design.mock.calls[0][0]).toMatchObject({ spec: expect.objectContaining({ id: 'instagram-feed-portrait' }), copy: expect.objectContaining({ price: '₹599' }) });
      expect(images.generate).not.toHaveBeenCalled();
      expect(renderer.renderToImage).not.toHaveBeenCalled();
      expect(subs.consumeCredits).toHaveBeenCalledWith('u1', 'DESIGN_GENERATE');
      expect(library.store.mock.calls[0][2]).toMatchObject({ kind: 'post', source: 'gpt-image-2.6-flare', tags: expect.arrayContaining(['designer']) });
      expect(result.sizes.map((s) => s.mode)).toEqual(['designer', 'designer']);
      // What was made comes from the proofreader, not from the plan.
      expect(result.sizes[0].made).toEqual({ text: 'FREE', picture: 'a doctor at a desk', pictureSource: 'new', logo: 'none' });
    });

    it('builds the design around a reused library picture, and reports it', async () => {
      const { service, designer, library } = make();
      library.get.mockResolvedValue({ id: 'art1', mediaType: 'image', url: 'https://cdn.test/art1.png', scene: 'a doctor' });
      const fetchSpy = jest.spyOn(require('./designer.service'), 'fetchInputImage').mockResolvedValue(Buffer.from('photo'));
      const result = await service.compose('u1', { mode: 'designer', headline: 'H', artworkId: 'art1', logo: 'reserve' });
      expect(fetchSpy).toHaveBeenCalledWith('https://cdn.test/art1.png');
      expect(designer.design.mock.calls[0][0]).toMatchObject({ photo: Buffer.from('photo'), reserveLogo: true });
      expect(result.sizes[0].made).toMatchObject({ pictureSource: 'library', logo: 'space reserved' });
      fetchSpy.mockRestore();
    });

    it('falls back to the exact-text layout for a size that fails verification, and says why', async () => {
      const { service, designer, images, renderer } = make();
      designer.design.mockRejectedValueOnce(new Error('The designed image did not match the brief: price reads ₹559'));
      const result = await service.compose('u1', { mode: 'designer', headline: 'H', price: '₹599', scene: 'a doctor' });
      expect(images.generate).toHaveBeenCalledTimes(1);
      expect(renderer.renderToImage).toHaveBeenCalledTimes(1);
      expect(result.sizes[0].mode).toBe('layout');
      expect(result.warnings.join(' ')).toContain('text errors: price reads ₹559');
    });

    it('uses the layout and says so when designer mode is not configured', async () => {
      const { service, designer } = make();
      designer.isAvailable.mockResolvedValue(false);
      const result = await service.compose('u1', { mode: 'designer', headline: 'H', scene: 's' });
      expect(designer.design).not.toHaveBeenCalled();
      expect(result.sizes[0].mode).toBe('layout');
      expect(result.warnings.join(' ')).toContain('Designer mode needs');
    });
  });

  it('draws the scene without text, lays the copy over it and files post and layout', async () => {
    const { service, images, renderer, subs, library } = make();
    const result = await service.compose('u1', {
      scene: 'glasses on a desk', headline: 'FREE Eye Test Camp', folder: 'campaigns/eye-camp', tags: ['eye-care'], notes: 'Nov camp',
      theme: 'clinical-clean',
    });
    const request = images.generate.mock.calls[0][1];
    expect(request).toMatchObject({ style: 'photographic', aspect: 'square', filing: expect.objectContaining({ folder: 'campaigns/eye-camp' }) });
    expect(request.subject).toMatch(/^glasses on a desk\. Framing: .*Lighting: soft diffused daylight/);
    expect(request.subject).toContain('Avoid: needles in skin');
    expect(renderer.renderToImage.mock.calls[0][0]).toContain('FREE Eye Test Camp');
    expect(renderer.renderToImage.mock.calls[0][0]).toContain('Vision Eye Centre');
    expect(subs.consumeCredits).toHaveBeenCalledWith('u1', 'ARTWORK_GENERATE');

    const [, layoutFile, layoutFiling] = library.store.mock.calls[0];
    expect(layoutFile).toMatchObject({ mimeType: 'text/html', extension: 'html' });
    expect(layoutFiling).toMatchObject({ kind: 'template', folder: 'campaigns/eye-camp', parentId: 'gen1' });
    const [, , postFiling] = library.store.mock.calls[1];
    expect(postFiling).toMatchObject({
      kind: 'post', folder: 'campaigns/eye-camp', tags: ['eye-care', 'instagram', 'feed-portrait', 'clinical-clean'], notes: 'Nov camp', parentId: 'gen1',
      width: 1080, height: 1350, metadata: expect.objectContaining({ spec: 'instagram-feed-portrait', category: 'social', ratio: '4:5' }),
    });
    expect(result).toMatchObject({ url: 'http://cdn.test/post.png', libraryId: 'post1', artworkId: 'gen1', provider: 'magnific', spec: 'instagram-feed-portrait' });
  });

  it('picks a theme from the brief and uses its picture style, layout and tags', async () => {
    const { service, images, renderer, library } = make();
    const result = await service.compose('u1', {
      headline: 'Happy Diwali', artDirection: { subject: 'a family lighting diyas', objective: 'greeting', occasion: 'Diwali', props: ['Rangoli', 'Marigolds'] },
    });
    expect(result.theme).toBe('festive');
    const request = images.generate.mock.calls[0][1];
    expect(request.style).toBe('illustration');
    expect(request.industry).toBeUndefined();
    expect(request.subject).toContain('a family lighting diyas, with rangoli, marigolds.');
    expect(request.subject).toContain('Occasion: diwali');
    expect(renderer.renderToImage.mock.calls[0][0]).toContain('theme-festive');
    expect(library.store.mock.calls[1][2].tags).toContain('festive');
  });

  it('takes a named person out of the picture brief and says so', async () => {
    const { service, images } = make();
    const result = await service.compose('u1', { headline: 'H', artDirection: { subject: 'Dr. Mehta smiling' } });
    expect(images.generate.mock.calls[0][1].subject).toMatch(/^a doctor\./);
    expect(result.warnings.join(' ')).toContain('Removed a name');
  });

  it('renders several placements from one picture, skipping duplicate sizes', async () => {
    const { service, images, renderer } = make();
    const result = await service.compose('u1', {
      scene: 's', headline: 'H', specs: ['instagram-feed-portrait', 'facebook-feed-portrait', 'instagram-story', 'web-hero'],
    });
    expect(images.generate).toHaveBeenCalledTimes(1);
    // Facebook's 4:5 post is the same size as Instagram's, so it is not rendered twice.
    expect(renderer.renderToImage.mock.calls.map((c: any[]) => `${c[1]}x${c[2]}`)).toEqual(['1080x1350', '1080x1920', '1920x600']);
    expect(result.sizes.map((s) => s.spec)).toEqual(['instagram-feed-portrait', 'instagram-story', 'web-hero']);
  });

  it('accepts an exact custom size and rejects an unusable one', async () => {
    const { service, renderer } = make();
    await service.compose('u1', { scene: 's', headline: 'H', width: 1200, height: 1500 });
    expect(renderer.renderToImage.mock.calls[0].slice(1, 3)).toEqual([1200, 1500]);
    await expect(service.compose('u1', { scene: 's', headline: 'H', width: 50, height: 50 })).rejects.toThrow('between');
  });

  it('reports lines the layout had no room for', async () => {
    const { service, renderer } = make();
    renderer.renderToImage.mockResolvedValue({ renderer: 'puppeteer', buffer: Buffer.from('png'), fit: { fitted: true, zoom: 0.55, dropped: ['items-note'] } });
    const result = await service.compose('u1', { scene: 's', headline: 'H', spec: 'x-header' });
    expect(result.warnings.join(' ')).toContain('no room for the line under the cards');
    expect(result.sizes[0].dropped).toEqual(['the line under the cards']);
  });

  it('reuses a library picture by id without calling the image model or charging', async () => {
    const { service, images, subs, renderer } = make();
    const result = await service.compose('u1', { artworkId: 'art1', headline: 'FREE Eye Test Camp' });
    expect(images.generate).not.toHaveBeenCalled();
    expect(subs.consumeCredits).not.toHaveBeenCalled();
    expect(renderer.renderToImage.mock.calls[0][0]).toContain('http://lib.test/art1.png');
    expect(result).toMatchObject({ artworkId: 'art1', provider: 'library', scene: 'glasses on a desk' });
  });

  it('will not use a non-picture asset as the background', async () => {
    const { service } = make('puppeteer', false, { id: 'j1', mediaType: 'json', url: 'http://x' });
    await expect(service.compose('u1', { artworkId: 'j1', headline: 'H' })).rejects.toThrow('not a picture');
  });

  it('needs a scene or a library picture', async () => {
    const { service } = make();
    await expect(service.compose('u1', { headline: 'H' })).rejects.toThrow('scene');
  });

  it('does not charge for cached artwork', async () => {
    const { service, subs } = make('puppeteer', true);
    await service.compose('u1', { scene: 's', headline: 'H' });
    expect(subs.consumeCredits).not.toHaveBeenCalled();
  });

  it('refuses to store a placeholder render', async () => {
    const { service, library } = make('placeholder');
    await expect(service.compose('u1', { scene: 's', headline: 'H' })).rejects.toThrow('no chrome');
    expect(library.store).not.toHaveBeenCalled();
  });
});

describe('PostImageService.compose with the Quick Care picture library', () => {
  const make = (pick: any = { id: 's3', url: 'https://cdn.test/library/global/health-issue/dengue/1080/dengue-03.jpg', slug: 'qc-health-issue-dengue-03', category: 'health-issue', repeat: false, topic: 'dengue', scene: 'a mosquito net over a bed', focus: { x: 72 } }) => {
    const deps = {
      prisma: { userProfile: { findUnique: jest.fn().mockResolvedValue({ businessName: 'City Clinic', brandColors: '#0f766e' }) } },
      images: {
        generate: jest.fn().mockResolvedValue({ url: 'http://img.test/new.png', libraryId: 'gen1', provider: 'magnific', cached: false, warnings: [] }),
        sanitiseSubject: jest.fn((s: string) => ({ subject: s, strippedNames: [] })),
      },
      renderer: { renderToImage: jest.fn().mockResolvedValue({ renderer: 'puppeteer', buffer: Buffer.from('png') }) },
      library: { store: jest.fn().mockImplementation(async (_u: string, _f: any, filing: any) => ({ id: filing.kind, url: `http://cdn.test/${filing.kind}` })) },
      subs: { consumeCredits: jest.fn().mockResolvedValue({}) },
      designer: { isAvailable: jest.fn().mockResolvedValue(false), design: jest.fn() } as { isAvailable: jest.Mock; design: jest.Mock },
      stock: { choose: jest.fn().mockResolvedValue(pick), commit: jest.fn().mockResolvedValue('stock-asset') },
    };
    const service = new PostImageService(deps.prisma as any, deps.images as any, deps.renderer as any, deps.library as any, deps.subs as any, deps.designer as any, deps.stock as any);
    return { service, ...deps };
  };
  const brief = { headline: 'Protect your family from dengue', artDirection: { subject: 'a family at home', objective: 'awareness' as const } };

  it('uses a fitting library picture instead of drawing one, at the library price', async () => {
    const { service, images, stock, subs, renderer } = make();
    const result = await service.compose('u1', { ...brief, libraryTopic: 'dengue' });
    expect(stock.choose).toHaveBeenCalledWith('u1', expect.objectContaining({ topic: 'dengue', theme: result.theme, brandColour: '#0f766e', briefKey: expect.any(String) }));
    // Recorded only after the charge went through.
    expect(subs.consumeCredits.mock.invocationCallOrder[0]).toBeLessThan(stock.commit.mock.invocationCallOrder[0]);
    expect(images.generate).not.toHaveBeenCalled();
    expect(subs.consumeCredits).toHaveBeenCalledWith('u1', 'ARTWORK_LIBRARY');
    expect(subs.consumeCredits).not.toHaveBeenCalledWith('u1', 'ARTWORK_GENERATE');
    const html = renderer.renderToImage.mock.calls[0][0];
    expect(html).toContain('dengue-03.jpg');
    // The crop is anchored on the subject.
    expect(html).toContain('dengue-03.jpg") 72% 50%/cover');
    expect(result).toMatchObject({ provider: 'quick-care-library', artworkId: 'stock-asset' });
    expect(result.sizes[0].made.pictureSource).toBe('library');
    expect(result.warnings.join(' ')).toContain('Quick Care library');
  });

  it('draws a new picture when the library has nothing that fits', async () => {
    const { service, images, subs } = make(null);
    const result = await service.compose('u1', { ...brief, libraryTopic: 'dengue' });
    expect(images.generate).toHaveBeenCalledTimes(1);
    expect(subs.consumeCredits).toHaveBeenCalledWith('u1', 'ARTWORK_GENERATE');
    expect(result.provider).toBe('magnific');
  });

  it('does not charge again when the same post asks for its picture again', async () => {
    const { service, subs, images } = make({ id: 's3', url: 'https://cdn.test/x.jpg', slug: 's', category: 'health-issue', repeat: true, topic: 'dengue', scene: 's', focus: {} });
    const result = await service.compose('u1', { ...brief, libraryTopic: 'dengue' });
    expect(subs.consumeCredits).not.toHaveBeenCalled();
    expect(images.generate).not.toHaveBeenCalled();
    expect(result.warnings.join(' ')).toContain('no new picture charge');
  });

  it('gives the same post the same brief key, and a different post another', async () => {
    const { service, stock } = make();
    await service.compose('u1', { ...brief, libraryTopic: 'dengue' });
    await service.compose('u1', { ...brief, libraryTopic: 'dengue', spec: 'instagram-story' });
    await service.compose('u1', { ...brief, headline: 'Dengue: know the signs', libraryTopic: 'dengue' });
    const keys = stock.choose.mock.calls.map((c: any[]) => c[1].briefKey);
    expect(keys[0]).toBe(keys[1]);
    expect(keys[2]).not.toBe(keys[0]);
  });

  it('skips the library without a named topic, when asked for a new picture, or given "none"', async () => {
    for (const extra of [{}, { libraryTopic: 'dengue', newPicture: true }, { libraryTopic: 'none' }]) {
      const { service, images, stock } = make();
      await service.compose('u1', { ...brief, ...extra });
      expect(stock.choose).not.toHaveBeenCalled();
      expect(images.generate).toHaveBeenCalledTimes(1);
    }
  });

  describe('designer mode', () => {
    const designed = { buffer: Buffer.from('designed'), model: 'gpt-image', attempts: 1, verification: { ok: true, transcript: 'T', imagery: 'a mosquito net', problems: [] } };
    const designerOn = (deps: any) => {
      deps.designer.isAvailable = jest.fn().mockResolvedValue(true);
      deps.designer.design = jest.fn().mockResolvedValue(designed);
    };

    it('designs around a library picture, recorded but not charged as a picture', async () => {
      const deps = make();
      designerOn(deps);
      const fetchSpy = jest.spyOn(require('./designer.service'), 'fetchInputImage').mockResolvedValue(Buffer.from('photo'));
      const result = await deps.service.compose('u1', { ...brief, mode: 'designer', libraryTopic: 'dengue' });
      expect(fetchSpy).toHaveBeenCalledWith('https://cdn.test/library/global/health-issue/dengue/1080/dengue-03.jpg');
      expect(deps.designer.design.mock.calls[0][0]).toMatchObject({ photo: Buffer.from('photo') });
      expect(deps.stock.commit).toHaveBeenCalledTimes(1);
      expect(deps.images.generate).not.toHaveBeenCalled();
      expect(deps.subs.consumeCredits).toHaveBeenCalledWith('u1', 'DESIGN_GENERATE');
      expect(deps.subs.consumeCredits).not.toHaveBeenCalledWith('u1', 'ARTWORK_LIBRARY');
      expect(result.sizes[0].made.pictureSource).toBe('library');
      expect(result.warnings.join(' ')).toContain('Quick Care library');
      fetchSpy.mockRestore();
    });

    it('lets the image model draw when the library picture cannot be fetched, and records nothing', async () => {
      const deps = make();
      designerOn(deps);
      const fetchSpy = jest.spyOn(require('./designer.service'), 'fetchInputImage').mockRejectedValue(new Error('404'));
      const result = await deps.service.compose('u1', { ...brief, mode: 'designer', libraryTopic: 'dengue' });
      expect(deps.designer.design.mock.calls[0][0].photo).toBeUndefined();
      expect(deps.stock.commit).not.toHaveBeenCalled();
      expect(result.warnings.join(' ')).toContain('could not be used');
      fetchSpy.mockRestore();
    });

    it('draws its own picture without a named topic', async () => {
      const deps = make();
      designerOn(deps);
      await deps.service.compose('u1', { ...brief, mode: 'designer' });
      expect(deps.stock.choose).not.toHaveBeenCalled();
      expect(deps.designer.design.mock.calls[0][0].photo).toBeUndefined();
    });
  });

  it('still reuses a named library asset first', async () => {
    const { service, stock } = make();
    (service as any).library.get = jest.fn().mockResolvedValue({ id: 'art1', mediaType: 'image', url: 'http://lib.test/art1.png', scene: 's' });
    await service.compose('u1', { ...brief, artworkId: 'art1', libraryTopic: 'dengue' });
    expect(stock.choose).not.toHaveBeenCalled();
  });
});
