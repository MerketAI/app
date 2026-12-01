import { AiScraperService } from './ai-scraper.service';
import { AiProvider } from './dto/scraper.dto';

// A lookup takes its credits up front; when it fails (provider not configured,
// provider error) the credits must come back and the response must say 0 were used.
describe('AiScraperService credits', () => {
  const make = (providerAvailable: boolean, searchOk = true) => {
    let balance = 100;
    const prisma: any = {
      user: {
        findUnique: jest.fn(async () => ({ id: 'u1', subscription: { id: 's1', creditsRemaining: balance } })),
      },
      subscription: {
        update: jest.fn(async ({ data }: any) => {
          if (data.creditsRemaining.decrement) balance -= data.creditsRemaining.decrement;
          if (data.creditsRemaining.increment) balance += data.creditsRemaining.increment;
        }),
      },
    };
    const provider: any = {
      name: 'serper',
      displayName: 'Serper + Claude',
      isAvailable: jest.fn(async () => providerAvailable),
      searchCompetitor: jest.fn(async () =>
        searchOk ? { success: true, data: { name: 'Apollo' } } : { success: false, error: 'boom' },
      ),
    };
    const other: any = { isAvailable: async () => false };
    const service = new AiScraperService(prisma, {} as any, other, provider, other, other, {} as any, {} as any);
    return { service, prisma, balance: () => balance };
  };

  const dto = { provider: AiProvider.SERPER, competitorName: 'Apollo Clinic' } as any;

  it('refunds when the provider is not configured', async () => {
    const { service, balance } = make(false);
    const r = await service.fetchCompetitorData('u1', dto);
    expect(r.success).toBe(false);
    expect(r.creditsUsed).toBe(0);
    expect(balance()).toBe(100);
  });

  it('refunds when the provider returns an error', async () => {
    const { service, balance } = make(true, false);
    const r = await service.fetchCompetitorData('u1', dto);
    expect(r.success).toBe(false);
    expect(r.creditsUsed).toBe(0);
    expect(balance()).toBe(100);
  });

  it('keeps the charge when the lookup succeeds', async () => {
    const { service, balance } = make(true, true);
    const r = await service.fetchCompetitorData('u1', dto);
    expect(r.success).toBe(true);
    expect(r.creditsUsed).toBe(10);
    expect(balance()).toBe(90);
  });

  it('still refuses a lookup the clinic cannot afford', async () => {
    const { service, prisma } = make(true);
    prisma.user.findUnique.mockResolvedValueOnce({ id: 'u1', subscription: { id: 's1', creditsRemaining: 3 } });
    await expect(service.fetchCompetitorData('u1', dto)).rejects.toThrow(/Insufficient credits/);
  });
});
