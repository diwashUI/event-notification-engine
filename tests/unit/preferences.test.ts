import { createEvent, type FinancialEvent } from '../../src/events/models';
import {
  InMemoryUserContextProvider,
  enrichEvent,
  type UserContext,
} from '../../src/notifications/engine/enrichment';
import { routeEvent } from '../../src/notifications/routing';
import {
  InMemoryPreferenceCache,
  InMemoryPreferenceStore,
  PreferenceService,
  RedisPreferenceCache,
  digestDecision,
  getPreferenceAnalytics,
  regulatoryOverrides,
  resolveHierarchy,
  toResolvedPreferences,
  updateWarnings,
  type StoredPreferences,
} from '../../src/preferences';

function makeService(segmentOverrides = {}): {
  service: PreferenceService;
  store: InMemoryPreferenceStore;
  cache: InMemoryPreferenceCache;
} {
  const store = new InMemoryPreferenceStore();
  const cache = new InMemoryPreferenceCache();
  return { service: new PreferenceService(store, cache, { segmentOverrides }), store, cache };
}

describe('default-on-first-access and caching', () => {
  it('creates defaults on first access and persists them', async () => {
    const { service, store } = makeService();
    const prefs = await service.getPreferences('user_1');
    expect(prefs.digestMode).toBe('immediate');
    expect(prefs.quietHours).toEqual({ start: '21:00', end: '08:00', timezone: 'Asia/Kolkata' });
    expect(prefs.version).toBe(1);
    expect(store.size()).toBe(1);
    expect(getPreferenceAnalytics(service.analytics).defaults_created).toBe(1);
  });

  it('serves the second read from cache and invalidates on update', async () => {
    const { service, cache } = makeService();
    await service.getPreferences('user_1');
    await service.getPreferences('user_1');
    expect(cache.size()).toBe(1);
    const result = await service.updatePreferences('user_1', {
      category: 'MKTX',
      channels: { sms: false },
    });
    expect(result.cacheInvalidated).toBe(true);
    expect(cache.size()).toBe(0);
    const after = await service.getPreferences('user_1');
    expect(after.categoryPreferences.MKTX?.sms).toBe(false);
    expect(after.version).toBe(2);
    const snapshot = getPreferenceAnalytics(service.analytics);
    expect(snapshot.cache_hits).toBeGreaterThan(0);
    expect(snapshot.opt_outs_by_channel.sms).toBe(1);
    expect(snapshot.opt_outs_by_category.MKTX).toBe(1);
  });

  it('expires cache entries after the TTL', async () => {
    let now = 1_000;
    const cache = new InMemoryPreferenceCache(() => now, 500);
    const store = new InMemoryPreferenceStore();
    const service = new PreferenceService(store, cache);
    await service.getPreferences('user_1');
    now += 501;
    await service.getPreferences('user_1');
    expect(getPreferenceAnalytics(service.analytics).cache_misses).toBe(2);
  });

  it('Redis cache class uses prefs: keys with PX expiry and DEL invalidation', async () => {
    const calls: unknown[][] = [];
    const backing = new Map<string, string>();
    const redis = {
      get: (key: string): Promise<string | null> => {
        calls.push(['get', key]);
        return Promise.resolve(backing.get(key) ?? null);
      },
      set: (key: string, value: string, mode: 'PX', ttl: number): Promise<string | null> => {
        calls.push(['set', key, mode, ttl]);
        backing.set(key, value);
        return Promise.resolve('OK');
      },
      del: (key: string): Promise<number> => {
        calls.push(['del', key]);
        return Promise.resolve(backing.delete(key) ? 1 : 0);
      },
    };
    const service = new PreferenceService(
      new InMemoryPreferenceStore(),
      new RedisPreferenceCache(redis, 60_000),
    );
    await service.getPreferences('user_9');
    const result = await service.updatePreferences('user_9', {
      category: 'TXNX',
      channels: { email: false },
    });
    expect(result.cacheInvalidated).toBe(true);
    expect(calls).toContainEqual(['set', 'prefs:user_9', 'PX', 60_000]);
    expect(calls).toContainEqual(['del', 'prefs:user_9']);
  });
});

describe('hierarchy resolver', () => {
  it('applies system -> segment -> user -> user-category in order', async () => {
    const { service } = makeService({ retail: { sms: false, push: false } });
    const prefs = await service.getPreferences('user_1');
    prefs.channelPreferences = { push: true };
    prefs.categoryPreferences = { MKTX: { push: false } };
    const resolved = resolveHierarchy(prefs, 'MKTX', { retail: { sms: false, push: false } });
    expect(resolved.channels.sms).toBe(false);
    expect(resolved.source.sms).toBe('segment');
    expect(resolved.channels.push).toBe(false);
    expect(resolved.source.push).toBe('user-category');
    expect(resolved.channels.email).toBe(true);
    expect(resolved.source.email).toBe('system');
    const other = resolveHierarchy(prefs, 'TXNX', { retail: { sms: false, push: false } });
    expect(other.channels.push).toBe(true);
    expect(other.source.push).toBe('user');
  });

  it('regulatory override forces mandated channels on last', async () => {
    const { service } = makeService();
    const prefs = await service.getPreferences('user_1');
    prefs.categoryPreferences = { RISK: { sms: false, push: false } };
    const resolved = resolveHierarchy(prefs, 'RISK', {}, 'RISK-001');
    expect(resolved.channels.sms).toBe(true);
    expect(resolved.channels.call).toBe(true);
    expect(resolved.source.sms).toBe('regulatory');
    // Non-mandatory event in the same category keeps the opt-out.
    const advisory = resolveHierarchy(prefs, 'RISK', {}, 'RISK-004');
    expect(advisory.channels.push).toBe(false);
  });

  it('lists regulatory overrides and warns on mandated opt-outs', () => {
    const overrides = regulatoryOverrides();
    expect(overrides.map((o) => o.event_type)).toContain('RISK-001');
    expect(overrides.every((o) => o.cannot_disable)).toBe(true);
    const warnings = updateWarnings('RISK', { sms: false });
    expect(warnings.some((w) => w.includes('RISK-001'))).toBe(true);
    expect(updateWarnings('MKTX', { sms: false }).some((w) => w.includes('MKTX-002'))).toBe(true);
    expect(updateWarnings('MKTX', { whatsapp: false })).toEqual([]);
  });
});

describe('digest modes', () => {
  it('immediate delivers now, hourly/daily join a digest, CRITICAL bypasses', async () => {
    const { service } = makeService();
    const prefs: StoredPreferences = await service.getPreferences('user_1');
    expect(digestDecision(prefs, 'MKTX', 'MEDIUM').deliver).toBe('now');
    await service.updatePreferences('user_1', {
      category: 'MKTX',
      channels: { push: true },
      digestMode: 'daily',
    });
    const updated = await service.getPreferences('user_1');
    expect(digestDecision(updated, 'MKTX', 'MEDIUM')).toMatchObject({
      mode: 'daily',
      deliver: 'digest',
      window: 'daily',
    });
    expect(digestDecision(updated, 'MKTX', 'CRITICAL').deliver).toBe('now');
    expect(digestDecision(updated, 'TXNX', 'MEDIUM').mode).toBe('immediate');
    expect(getPreferenceAnalytics(service.analytics).digest_mode_choices.daily).toBe(1);
  });
});

describe('routing integration', () => {
  function userContext(prefs: StoredPreferences): UserContext {
    return {
      userId: prefs.userId,
      displayName: 'Test User',
      email: 'test@example.com',
      phoneE164: '+919876543210',
      hasPushToken: true,
      locale: prefs.language,
      timezone: prefs.quietHours.timezone,
      segment: prefs.segment,
      whatsappOptIn: true,
      dndRegistered: false,
      channelPreferences: prefs.channelPreferences,
      categoryPreferences: prefs.categoryPreferences,
      digestMode: prefs.digestMode,
    };
  }

  it('stored preferences steer non-mandatory routing but never mandates', async () => {
    const { service } = makeService();
    await service.updatePreferences('user_1', {
      category: 'MKTX',
      channels: { push: false, sms: false },
    });
    await service.updatePreferences('user_1', {
      category: 'RISK',
      channels: { sms: false, push: false },
    });
    const prefs = await service.getPreferences('user_1');
    const provider = new InMemoryUserContextProvider([userContext(prefs)]);

    const priceAlert = createEvent('MKTX-001', 'user_1', {
      stock: 'BEL',
      target_price: 300,
      current_price: 301,
      direction: 'above',
    });
    const enrichedAlert = await enrichEvent(priceAlert as FinancialEvent, provider);
    enrichedAlert.preferences = toResolvedPreferences(prefs, 'MKTX');
    expect(routeEvent(enrichedAlert).channels).toEqual(['in_app']);

    const marginCall = createEvent('RISK-001', 'user_1', {
      shortfall_amount: 15000,
      deadline: '2026-12-23T15:30:00+05:30',
      liquidation_risk: 'high',
    });
    const enrichedCall = await enrichEvent(marginCall as FinancialEvent, provider);
    enrichedCall.preferences = toResolvedPreferences(prefs, 'RISK');
    const decision = routeEvent(enrichedCall);
    expect(new Set(decision.channels)).toEqual(new Set(['sms', 'push', 'call']));
    expect(decision.regulatoryMandatory).toBe(true);
  });
});
