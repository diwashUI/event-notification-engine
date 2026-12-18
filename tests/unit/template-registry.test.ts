/**
 * Day 4 unit tests: template catalogue coverage, registry rules,
 * versioning, A/B selection and the placeholder audit.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  EVENT_CODES,
  EVENT_DEFINITIONS,
} from '../../src/events/models/event-types';
import {
  ALL_TEMPLATE_DEFINITIONS,
  createDefaultRegistry,
} from '../../src/templates/definitions';
import { createHandlebars } from '../../src/templates/engine/helpers';
import { extractPlaceholders } from '../../src/templates/engine/engine';
import { DERIVED_FIELDS } from '../../src/templates/engine/personalisation';
import { TemplateRegistry, abBucket } from '../../src/templates/engine/registry';
import {
  SUPPORTED_LOCALES,
  TemplateNotFoundError,
  isValidTemplateId,
  type TemplateDefinition,
} from '../../src/templates/types';

function definition(overrides: Partial<TemplateDefinition> = {}): TemplateDefinition {
  return {
    id: 'TXNX-001-v1',
    eventCode: 'TXNX-001',
    channel: 'sms',
    locale: 'en',
    version: 1,
    body: 'Bought {{qty}} {{stock_name}}.',
    requiredFields: ['qty', 'stock_name'],
    optionalFields: [],
    active: true,
    ...overrides,
  };
}

describe('Day 4 catalogue coverage', () => {
  const registry = createDefaultRegistry();

  it('has a v1 template for every event, taxonomy channel and locale', () => {
    let expected = 0;
    for (const code of EVENT_CODES) {
      for (const channel of EVENT_DEFINITIONS[code].defaultChannels) {
        for (const locale of SUPPORTED_LOCALES) {
          expected += 1;
          expect(registry.get(code, channel, locale, 1)).toBeDefined();
        }
      }
    }
    expect(expected).toBe(275); // 55 event-channel pairs x 5 locales
  });

  it('ships 284 definitions including v2 refreshes and A/B challengers', () => {
    expect(ALL_TEMPLATE_DEFINITIONS).toHaveLength(284);
    expect(registry.size).toBe(284);
    for (const locale of SUPPORTED_LOCALES) {
      expect(registry.list({ locale }).length).toBeGreaterThanOrEqual(55);
    }
  });

  it('every template ID follows EVENTCODE-vN', () => {
    for (const def of ALL_TEMPLATE_DEFINITIONS) {
      expect(isValidTemplateId(def.id)).toBe(true);
      expect(def.id).toBe(`${def.eventCode}-v${def.version}`);
    }
  });

  it('email templates have subjects, push/in-app have titles, SMS is body-only', () => {
    for (const def of ALL_TEMPLATE_DEFINITIONS) {
      if (def.channel === 'email') expect(def.subject).toBeDefined();
      if (def.channel === 'push' || def.channel === 'in_app') expect(def.title).toBeDefined();
      if (def.channel === 'sms') expect(def.title).toBeUndefined();
    }
  });

  it('placeholder audit: templates only reference declared or derived fields', () => {
    const hb = createHandlebars();
    for (const def of ALL_TEMPLATE_DEFINITIONS) {
      const allowed = new Set([...def.requiredFields, ...def.optionalFields, ...DERIVED_FIELDS]);
      const sources = [def.body, def.subject ?? '', def.title ?? ''];
      for (const source of sources) {
        for (const placeholder of extractPlaceholders(hb, source)) {
          expect({ template: def.id, channel: def.channel, placeholder, allowed: allowed.has(placeholder) })
            .toMatchObject({ allowed: true });
        }
      }
    }
  });

  it('exported .hbs examples still match their registry definitions', () => {
    const examples: [string, TemplateDefinition | undefined][] = [
      ['TXNX-001-v2.en.sms.hbs', registry.get('TXNX-001', 'sms', 'en', 2)],
      ['RISK-001-v2.en.call.hbs', registry.get('RISK-001', 'call', 'en', 2)],
      ['REGX-003-v1.en.email.hbs', registry.get('REGX-003', 'email', 'en', 1)],
    ];
    for (const [file, def] of examples) {
      const content = readFileSync(join(__dirname, '..', '..', 'templates', file), 'utf8');
      expect(content.trimEnd()).toBe(def?.body);
    }
  });
});

describe('registry rules', () => {
  it('rejects duplicate definitions', () => {
    const registry = new TemplateRegistry();
    registry.register(definition());
    expect(() => registry.register(definition())).toThrow(/Duplicate/);
  });

  it('rejects malformed IDs and ID/version mismatches', () => {
    const registry = new TemplateRegistry();
    expect(() => registry.register(definition({ id: 'buy-order-v1' }))).toThrow(/Invalid template ID/);
    expect(() => registry.register(definition({ id: 'TXNX-001-v2' }))).toThrow(/does not match/);
  });

  it('rejects out-of-range A/B allocations', () => {
    const registry = new TemplateRegistry();
    expect(() =>
      registry.registerAbTest({ eventCode: 'TXNX-001', channel: 'sms', locale: 'en', allocationPercent: 101 }),
    ).toThrow(/0\.\.100/);
  });

  it('lists with filters', () => {
    const registry = createDefaultRegistry();
    expect(registry.list({ eventCode: 'REGX-003' })).toHaveLength(5); // email x 5 locales
    expect(registry.list({ channel: 'call', locale: 'en' })).toHaveLength(3); // RISK-001 v1+v2, RISK-002 v1
  });
});

describe('selection: locale, version, fallback', () => {
  const registry = createDefaultRegistry();

  it('selects the highest active version in the requested locale', () => {
    const selection = registry.select('TXNX-001', 'sms', 'en', 'user_1');
    expect(selection.definition.id).toBe('TXNX-001-v2');
    expect(selection.fallback).toBe(false);
  });

  it('prefers the requested locale v1 over an English v2', () => {
    const selection = registry.select('TXNX-001', 'sms', 'hi', 'user_1');
    expect(selection.definition.id).toBe('TXNX-001-v1');
    expect(selection.localeUsed).toBe('hi');
    expect(selection.fallback).toBe(false);
  });

  it('falls back to English when the locale has no template', () => {
    const custom = new TemplateRegistry();
    custom.register(definition());
    const selection = custom.select('TXNX-001', 'sms', 'ta', 'user_1');
    expect(selection.localeUsed).toBe('en');
    expect(selection.fallback).toBe(true);
  });

  it('never selects an inactive version', () => {
    const custom = new TemplateRegistry();
    custom.register(definition());
    custom.register(definition({ id: 'TXNX-001-v2', version: 2, active: false }));
    expect(custom.select('TXNX-001', 'sms', 'en', 'user_1').definition.version).toBe(1);
  });

  it('throws for a channel the taxonomy does not use for the event', () => {
    expect(() => registry.select('REGX-003', 'sms', 'en', 'user_1')).toThrow(TemplateNotFoundError);
  });
});

describe('A/B selection', () => {
  function abRegistry(allocationPercent: number): TemplateRegistry {
    const registry = new TemplateRegistry();
    registry.register(definition({ channel: 'push', title: 'A', body: 'Control copy.' }));
    registry.register(
      definition({ channel: 'push', title: 'B', body: 'Challenger copy.', variant: 'B' }),
    );
    registry.registerAbTest({
      eventCode: 'TXNX-001',
      channel: 'push',
      locale: 'en',
      allocationPercent,
    });
    return registry;
  }

  it('allocation 0 always serves control, 100 always the challenger', () => {
    expect(abRegistry(0).select('TXNX-001', 'push', 'en', 'user_1').variant).toBe('A');
    const b = abRegistry(100).select('TXNX-001', 'push', 'en', 'user_1');
    expect(b.variant).toBe('B');
    expect(b.definition.body).toBe('Challenger copy.');
  });

  it('buckets the same user into the same variant every time', () => {
    const registry = createDefaultRegistry();
    const first = registry.select('SIPX-001', 'push', 'en', 'user_42');
    const second = registry.select('SIPX-001', 'push', 'en', 'user_42');
    expect(first.variant).toBe(second.variant);
    expect(['A', 'B']).toContain(first.variant);
  });

  it('splits a 50% test across users', () => {
    const registry = abRegistry(50);
    const variants = new Set(
      Array.from({ length: 50 }, (_, i) =>
        registry.select('TXNX-001', 'push', 'en', `user_${i}`).variant,
      ),
    );
    expect(variants).toEqual(new Set(['A', 'B']));
  });

  it('abBucket is stable and within 0..99', () => {
    expect(abBucket('user_1', 'TXNX-001-v1')).toBe(abBucket('user_1', 'TXNX-001-v1'));
    for (let i = 0; i < 100; i += 1) {
      const bucket = abBucket(`user_${i}`, 'SIPX-001-v1');
      expect(bucket).toBeGreaterThanOrEqual(0);
      expect(bucket).toBeLessThan(100);
    }
  });
});
