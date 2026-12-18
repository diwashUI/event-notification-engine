/**
 * Template engine (brief Day 4): select, validate, personalise, render.
 *
 * Rendering rules:
 *   - Required fields are validated against the personalisation context
 *     before compiling; a missing field is a TemplateValidationError
 *     listing every gap, never a silently blank amount in a margin call.
 *   - Email output is HTML-escaped (payload text cannot inject markup);
 *     SMS, push, WhatsApp, in-app and call scripts are plain text, so
 *     escaping is off and names render literally.
 *   - SMS bodies pass through intelligent single-segment truncation.
 *   - Compiled templates are cached per definition + channel escaping.
 */
import type Handlebars from 'handlebars';
import type { Channel, FinancialEvent } from '../../events/models/event-types';
import type { UserContext } from '../../notifications/engine/enrichment';
import {
  TemplateValidationError,
  type RenderedTemplate,
  type TemplateDefinition,
} from '../types';
import { createHandlebars } from './helpers';
import { buildPersonalisationContext } from './personalisation';
import type { TemplateRegistry } from './registry';
import { truncateSms } from './sms';

function isPresent(value: unknown): boolean {
  if (value === undefined || value === null) return false;
  if (typeof value === 'string') return value.trim().length > 0;
  if (typeof value === 'number') return Number.isFinite(value);
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === 'object') return Object.keys(value).length > 0;
  return true;
}

/** Required fields of a definition that are missing from a context. */
export function missingRequiredFields(
  definition: TemplateDefinition,
  context: Record<string, unknown>,
): string[] {
  return definition.requiredFields.filter((field) => !isPresent(context[field]));
}

/**
 * Placeholder names a Handlebars source references, via the AST. Helper
 * names themselves are excluded; their arguments are included. Used by
 * the audit test to prove templates only reference declared fields.
 */
export function extractPlaceholders(
  hb: typeof Handlebars,
  source: string,
): string[] {
  const found = new Set<string>();
  interface AstNode {
    type: string;
    path?: { original?: string } | undefined;
    params?: AstNode[] | undefined;
    hash?: { pairs?: { value: AstNode }[] } | undefined;
    program?: AstNode | undefined;
    inverse?: AstNode | undefined;
    body?: AstNode[] | undefined;
    original?: string | undefined;
  }
  const visit = (node: AstNode | undefined): void => {
    if (node === undefined) return;
    if (node.type === 'PathExpression' && node.original !== undefined) {
      found.add(node.original.split('.')[0] ?? node.original);
      return;
    }
    if (node.type === 'MustacheStatement' || node.type === 'BlockStatement' || node.type === 'SubExpression') {
      const params = node.params ?? [];
      if (params.length === 0 && node.path?.original !== undefined && node.type === 'MustacheStatement') {
        found.add(node.path.original.split('.')[0] ?? node.path.original);
      }
      for (const param of params) visit(param);
      for (const pair of node.hash?.pairs ?? []) visit(pair.value);
      visit(node.program);
      visit(node.inverse);
      return;
    }
    for (const child of node.body ?? []) visit(child);
  };
  visit(hb.parse(source) as unknown as AstNode);
  return [...found];
}

export class TemplateEngine {
  private readonly registry: TemplateRegistry;
  private readonly hb: typeof Handlebars;
  private readonly compiled = new Map<string, HandlebarsTemplateDelegate>();

  constructor(registry: TemplateRegistry, hb: typeof Handlebars = createHandlebars()) {
    this.registry = registry;
    this.hb = hb;
  }

  private compile(source: string, channel: Channel): HandlebarsTemplateDelegate {
    const key = `${channel === 'email' ? 'html' : 'text'}:${source}`;
    const cached = this.compiled.get(key);
    if (cached !== undefined) return cached;
    const delegate = this.hb.compile(source, { noEscape: channel !== 'email' });
    this.compiled.set(key, delegate);
    return delegate;
  }

  render(
    event: FinancialEvent,
    user: Pick<UserContext, 'userId' | 'displayName' | 'locale' | 'timezone'>,
    channel: Channel,
    now: Date = new Date(),
  ): RenderedTemplate {
    const selection = this.registry.select(event.event_type, channel, user.locale, user.userId);
    const definition = selection.definition;
    const { context } = buildPersonalisationContext(event, user, now);

    const missing = missingRequiredFields(definition, context);
    if (missing.length > 0) {
      throw new TemplateValidationError(definition.id, missing);
    }

    const data = { locale: selection.localeUsed, channel };
    const renderPart = (source: string | undefined): string | undefined =>
      source === undefined ? undefined : this.compile(source, channel)(context, { data });

    let body = renderPart(definition.body) ?? '';
    let sms: RenderedTemplate['sms'];
    if (channel === 'sms') {
      const truncated = truncateSms(body);
      body = truncated.text;
      sms = truncated.meta;
    }

    return {
      templateId: definition.id,
      eventCode: definition.eventCode,
      channel,
      version: definition.version,
      variant: selection.variant,
      localeRequested: selection.localeRequested,
      localeUsed: selection.localeUsed,
      fallback: selection.fallback,
      subject: renderPart(definition.subject),
      title: renderPart(definition.title),
      body,
      sms,
    };
  }
}
