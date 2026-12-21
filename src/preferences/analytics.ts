/**
 * Preference analytics (brief Day 5): basic counters over preference
 * reads, cache behaviour, updates, opt-outs and digest choices.
 * The full analytics pipeline (Redis counters, opt-out trends API) is
 * Day 10; these in-process counters are the Day 5 query surface and
 * keep the same counter names the Day 10 pipeline will publish.
 */
import type { EventCategory } from '../events/models/event-types';
import type { DigestMode } from '../notifications/engine/enrichment';
import type { ApiChannel } from './preference-service';

export interface PreferenceAnalyticsSnapshot {
  reads: number;
  cache_hits: number;
  cache_misses: number;
  /** hits / reads, 0 when nothing has been read yet. */
  cache_hit_rate: number;
  defaults_created: number;
  updates: number;
  /** Channel opt-outs (toggle set false), total and per channel. */
  opt_outs: number;
  opt_outs_by_channel: Partial<Record<ApiChannel, number>>;
  opt_outs_by_category: Partial<Record<EventCategory, number>>;
  digest_mode_choices: Partial<Record<DigestMode, number>>;
}

export class PreferenceAnalytics {
  private reads = 0;
  private cacheHits = 0;
  private cacheMisses = 0;
  private defaultsCreated = 0;
  private updates = 0;
  private optOuts = 0;
  private readonly optOutsByChannel = new Map<ApiChannel, number>();
  private readonly optOutsByCategory = new Map<EventCategory, number>();
  private readonly digestChoices = new Map<DigestMode, number>();

  recordRead(cacheHit: boolean): void {
    this.reads += 1;
    if (cacheHit) this.cacheHits += 1;
    else this.cacheMisses += 1;
  }

  recordDefaultCreated(): void {
    this.defaultsCreated += 1;
  }

  recordUpdate(
    category: EventCategory,
    channels: Partial<Record<ApiChannel, boolean | undefined>>,
    digestMode?: DigestMode | undefined,
  ): void {
    this.updates += 1;
    for (const [channel, enabled] of Object.entries(channels)) {
      if (enabled === false) {
        this.optOuts += 1;
        const key = channel as ApiChannel;
        this.optOutsByChannel.set(key, (this.optOutsByChannel.get(key) ?? 0) + 1);
        this.optOutsByCategory.set(category, (this.optOutsByCategory.get(category) ?? 0) + 1);
      }
    }
    if (digestMode !== undefined) {
      this.digestChoices.set(digestMode, (this.digestChoices.get(digestMode) ?? 0) + 1);
    }
  }

  snapshot(): PreferenceAnalyticsSnapshot {
    return {
      reads: this.reads,
      cache_hits: this.cacheHits,
      cache_misses: this.cacheMisses,
      cache_hit_rate: this.reads === 0 ? 0 : this.cacheHits / this.reads,
      defaults_created: this.defaultsCreated,
      updates: this.updates,
      opt_outs: this.optOuts,
      opt_outs_by_channel: Object.fromEntries(this.optOutsByChannel),
      opt_outs_by_category: Object.fromEntries(this.optOutsByCategory),
      digest_mode_choices: Object.fromEntries(this.digestChoices),
    };
  }
}

/** Query function over a service's counters (Day 10 API reads this). */
export function getPreferenceAnalytics(
  analytics: PreferenceAnalytics,
): PreferenceAnalyticsSnapshot {
  return analytics.snapshot();
}
