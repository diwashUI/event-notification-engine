/**
 * Channel routing engine (brief Section A3.2 decision matrix, Day 3;
 * priority-weighted scoring is refined on Day 8).
 *
 * Decisions are evaluated in the brief's priority order and every channel
 * gets an explainable decision record:
 *   Priority 1  Regulatory mandate: mandatory channels are used regardless
 *               of user preferences. Non-negotiable override layer.
 *   Priority 2  User preferences: per-category, then per-channel toggles
 *               (already hierarchy-resolved during enrichment).
 *   Priority 3  Delivery optimisation: order surviving channels by the
 *               user's per-channel engagement, falling back to the A3.1
 *               channel delivery rates.
 *   Priority 4  Cost optimisation: for non-urgent events, drop expensive
 *               channels when a cheaper channel already covers the user;
 *               enforce a per-user daily cost budget when one is set.
 *
 * Contactability (no phone, no email, no push token, no WhatsApp opt-in)
 * is checked between Priorities 1 and 2: a mandatory channel the user
 * cannot receive is kept in the decision with a missing-contact warning
 * so the failure is visible in tracking, never silently dropped.
 * Compliance gates (DND, frequency caps, quiet hours) are Day 6 and run
 * after routing; routing only decides channels.
 */
import type { Channel, EventDefinition } from '../../events/models/event-types';
import type { EnrichedEvent, UserContext } from '../engine/enrichment';

export interface ChannelCharacteristics {
  /** A3.1 average delivery time, seconds (midpoint of the brief's range). */
  avgDeliverySeconds: number;
  /** A3.1 delivery rate 0..1 (midpoint). */
  deliveryRate: number;
  /** A3.1 cost per message in paisa (midpoint; push/in-app free). */
  costPaisa: number;
}

/** Brief Section A3.1 channel selection matrix, midpoints. */
export const CHANNEL_CHARACTERISTICS: Readonly<Record<Channel, ChannelCharacteristics>> = {
  sms: { avgDeliverySeconds: 6.5, deliveryRate: 0.965, costPaisa: 20 },
  email: { avgDeliverySeconds: 30, deliveryRate: 0.9, costPaisa: 3 },
  push: { avgDeliverySeconds: 0.5, deliveryRate: 0.7, costPaisa: 0 },
  whatsapp: { avgDeliverySeconds: 3.5, deliveryRate: 0.925, costPaisa: 55 },
  in_app: { avgDeliverySeconds: 0, deliveryRate: 1, costPaisa: 0 },
  call: { avgDeliverySeconds: 30, deliveryRate: 0.775, costPaisa: 225 },
};

/**
 * Regulatory strings in the taxonomy that make the default channels
 * mandatory (Priority 1). Advisory / engagement / best-practice /
 * informational / user-set events are preference-controlled.
 */
const MANDATORY_MARKERS = ['Mandatory', 'Required', 'Mandate', 'Regulation', 'Circular'] as const;

export function isRegulatoryMandatory(definition: EventDefinition): boolean {
  return MANDATORY_MARKERS.some((marker) => definition.regulatory.includes(marker));
}

export type RoutingLayer =
  'regulatory' | 'contactability' | 'preference' | 'delivery' | 'cost' | 'fallback';

export interface ChannelDecision {
  channel: Channel;
  action: 'include' | 'exclude';
  layer: RoutingLayer;
  reason: string;
  /** Delivery score used for ordering (engagement or A3.1 rate). */
  score: number;
  costPaisa: number;
  warning?: string | undefined;
}

export interface RoutingDecision {
  eventType: string;
  userId: string;
  regulatoryMandatory: boolean;
  /** Included channels, best first. */
  channels: Channel[];
  decisions: ChannelDecision[];
  estimatedCostPaisa: number;
}

function contactable(channel: Channel, user: UserContext): boolean {
  switch (channel) {
    case 'sms':
    case 'call':
      return user.phoneE164 !== undefined && user.phoneE164.length > 0;
    case 'whatsapp':
      return user.whatsappOptIn && user.phoneE164 !== undefined && user.phoneE164.length > 0;
    case 'email':
      return user.email !== undefined && user.email.length > 0;
    case 'push':
      return user.hasPushToken;
    case 'in_app':
      return true;
  }
}

function deliveryScore(channel: Channel, user: UserContext): number {
  return user.engagement?.[channel] ?? CHANNEL_CHARACTERISTICS[channel].deliveryRate;
}

/** Expensive channels dropped for non-urgent events when covered cheaply. */
const EXPENSIVE: ReadonlySet<Channel> = new Set(['sms', 'whatsapp', 'call']);

export function routeEvent(enriched: EnrichedEvent): RoutingDecision {
  const { definition, user, preferences } = enriched;
  const mandatory = isRegulatoryMandatory(definition);
  const urgent = definition.urgency === 'CRITICAL' || definition.urgency === 'HIGH';
  const decisions: ChannelDecision[] = [];

  for (const channel of definition.defaultChannels) {
    const base = {
      channel,
      score: deliveryScore(channel, user),
      costPaisa: CHANNEL_CHARACTERISTICS[channel].costPaisa,
    };
    if (mandatory) {
      // Priority 1: preferences cannot remove a mandated channel.
      decisions.push({
        ...base,
        action: 'include',
        layer: 'regulatory',
        reason: `${definition.regulatory}: channel mandated, preferences overridden`,
        warning: contactable(channel, user)
          ? undefined
          : 'missing_contact: mandated channel has no reachable address',
      });
      continue;
    }
    if (!contactable(channel, user)) {
      decisions.push({
        ...base,
        action: 'exclude',
        layer: 'contactability',
        reason:
          channel === 'whatsapp' && !user.whatsappOptIn
            ? 'no WhatsApp opt-in'
            : `no reachable ${channel} address for user`,
      });
      continue;
    }
    // Priority 2: hierarchy-resolved user preference.
    if (!preferences.channels[channel]) {
      decisions.push({
        ...base,
        action: 'exclude',
        layer: 'preference',
        reason: `disabled by ${preferences.source[channel]} preference`,
      });
      continue;
    }
    decisions.push({
      ...base,
      action: 'include',
      layer: 'preference',
      reason: `enabled by ${preferences.source[channel]} preference`,
    });
  }

  // Priority 4 (cost): non-urgent events do not pay for SMS/WhatsApp/call
  // when a free or cheap channel already reaches the user.
  if (!mandatory && !urgent) {
    const included = decisions.filter((d) => d.action === 'include');
    const hasCheapCover = included.some((d) => !EXPENSIVE.has(d.channel));
    if (hasCheapCover) {
      for (const decision of included) {
        if (EXPENSIVE.has(decision.channel)) {
          decision.action = 'exclude';
          decision.layer = 'cost';
          decision.reason = 'non-urgent event already covered by a cheaper channel';
        }
      }
    }
    // Daily cost budget: keep free channels, drop paid ones over budget.
    const budget = user.dailyCostBudgetPaisa;
    const spent = user.costSpentTodayPaisa ?? 0;
    if (budget !== undefined && spent >= budget) {
      for (const decision of decisions) {
        if (decision.action === 'include' && decision.costPaisa > 0) {
          decision.action = 'exclude';
          decision.layer = 'cost';
          decision.reason = `daily cost budget reached (${spent}/${budget} paisa)`;
        }
      }
    }
  }

  // Fallback: never route a non-mandatory event nowhere when in-app is
  // available and the user has not explicitly disabled it.
  let included = decisions.filter((d) => d.action === 'include');
  if (included.length === 0 && !mandatory && preferences.channels.in_app) {
    const fallback: ChannelDecision = {
      channel: 'in_app',
      action: 'include',
      layer: 'fallback',
      reason: 'all default channels excluded; in-app fallback so the event is not lost',
      score: deliveryScore('in_app', user),
      costPaisa: 0,
    };
    decisions.push(fallback);
    included = [fallback];
  }

  // Priority 3 (delivery): order by engagement/delivery score, taxonomy
  // order as the stable tie-break. Mandatory fan-out keeps every channel;
  // ordering only sets attempt order for Day 8 failover.
  const taxonomyOrder = new Map(definition.defaultChannels.map((c, i) => [c, i]));
  const ordered = [...included].sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return (taxonomyOrder.get(a.channel) ?? 99) - (taxonomyOrder.get(b.channel) ?? 99);
  });

  return {
    eventType: definition.code,
    userId: user.userId,
    regulatoryMandatory: mandatory,
    channels: ordered.map((d) => d.channel),
    decisions,
    estimatedCostPaisa: ordered.reduce((sum, d) => sum + d.costPaisa, 0),
  };
}
