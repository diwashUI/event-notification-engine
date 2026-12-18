/**
 * Template registry (brief Day 4): registration, versioning and A/B
 * selection over template config objects.
 *
 * Selection rules, in order:
 *   1. Locale: the requested locale, then English fallback. A Hindi user
 *      gets the Hindi v1 over an English v2, because language matters
 *      more than copy freshness.
 *   2. Version: the highest active version in the chosen locale.
 *   3. A/B: if a test covers event + channel + locale and a variant B
 *      definition exists at the selected version, the user is bucketed
 *      deterministically (FNV-1a hash of userId + template ID), so the
 *      same user always sees the same variant.
 * Inactive definitions are kept for audit/rollback but never selected.
 */
import type { Channel, EventCode } from '../../events/models/event-types';
import { localeChain } from '../locales';
import {
  TemplateNotFoundError,
  isValidTemplateId,
  templateId,
  type AbTestConfig,
  type AbVariant,
  type Locale,
  type TemplateDefinition,
  type TemplateSelection,
} from '../types';

function definitionKey(def: TemplateDefinition): string {
  return [def.eventCode, def.channel, def.locale, def.version, def.variant ?? 'A'].join('|');
}

/** Deterministic 0..99 bucket for A/B assignment. */
export function abBucket(userId: string, id: string): number {
  const input = `${userId}:${id}`;
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash % 100;
}

export interface TemplateFilter {
  eventCode?: EventCode | undefined;
  channel?: Channel | undefined;
  locale?: Locale | undefined;
  version?: number | undefined;
}

export class TemplateRegistry {
  private readonly definitions = new Map<string, TemplateDefinition>();
  private readonly abTests: AbTestConfig[] = [];

  register(definition: TemplateDefinition): void {
    if (!isValidTemplateId(definition.id)) {
      throw new Error(`Invalid template ID "${definition.id}", expected EVENTCODE-vN`);
    }
    if (definition.id !== templateId(definition.eventCode, definition.version)) {
      throw new Error(
        `Template ID "${definition.id}" does not match ${definition.eventCode} v${definition.version}`,
      );
    }
    const key = definitionKey(definition);
    if (this.definitions.has(key)) {
      throw new Error(`Duplicate template definition: ${key}`);
    }
    this.definitions.set(key, definition);
  }

  registerAll(definitions: readonly TemplateDefinition[]): void {
    for (const definition of definitions) this.register(definition);
  }

  registerAbTest(config: AbTestConfig): void {
    if (config.allocationPercent < 0 || config.allocationPercent > 100) {
      throw new Error(`A/B allocation must be 0..100, got ${config.allocationPercent}`);
    }
    this.abTests.push(config);
  }

  get size(): number {
    return this.definitions.size;
  }

  list(filter: TemplateFilter = {}): TemplateDefinition[] {
    return [...this.definitions.values()].filter(
      (def) =>
        (filter.eventCode === undefined || def.eventCode === filter.eventCode) &&
        (filter.channel === undefined || def.channel === filter.channel) &&
        (filter.locale === undefined || def.locale === filter.locale) &&
        (filter.version === undefined || def.version === filter.version),
    );
  }

  /** Exact lookup, no fallback. Used by tests and admin tooling. */
  get(
    eventCode: EventCode,
    channel: Channel,
    locale: Locale,
    version: number,
    variant?: AbVariant,
  ): TemplateDefinition | undefined {
    return this.definitions.get(
      [eventCode, channel, locale, version, variant ?? 'A'].join('|'),
    );
  }

  select(
    eventCode: EventCode,
    channel: Channel,
    locale: Locale,
    userId: string,
  ): TemplateSelection {
    for (const candidateLocale of localeChain(locale)) {
      const inLocale = this.list({ eventCode, channel, locale: candidateLocale }).filter(
        (def) => def.active && def.variant === undefined,
      );
      if (inLocale.length === 0) continue;
      const version = Math.max(...inLocale.map((def) => def.version));
      const control = inLocale.find((def) => def.version === version);
      if (control === undefined) continue;

      const test = this.abTests.find(
        (t) => t.eventCode === eventCode && t.channel === channel && t.locale === candidateLocale,
      );
      if (test !== undefined) {
        const challenger = this.get(eventCode, channel, candidateLocale, version, 'B');
        if (challenger !== undefined && challenger.active) {
          const inB = abBucket(userId, control.id) < test.allocationPercent;
          return {
            definition: inB ? challenger : control,
            localeRequested: locale,
            localeUsed: candidateLocale,
            fallback: candidateLocale !== locale,
            variant: inB ? 'B' : 'A',
          };
        }
      }
      return {
        definition: control,
        localeRequested: locale,
        localeUsed: candidateLocale,
        fallback: candidateLocale !== locale,
      };
    }
    throw new TemplateNotFoundError(eventCode, channel, locale);
  }
}
