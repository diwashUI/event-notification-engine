/**
 * Priority-weighted channel scoring (brief Day 8, Section A3.2).
 *
 * Day 3 routing ordered channels by engagement alone. Day 8 scores
 * every channel on four components from the A3.1 channel matrix
 * (delivery rate, average latency, cost) plus per-user engagement,
 * weighted by event urgency: a CRITICAL margin call cares about
 * delivery and speed and not at all about cost, a LOW engagement
 * notice is the reverse. The brief names the mechanism
 * ("priority-weighted") but gives no numbers, so the weights below
 * are labelled assumptions, kept in one table so they can be tuned
 * from analytics (Day 10) without touching routing logic.
 *
 * Scores are explainable: every component and weight is returned,
 * so a routing decision can show why push outranked SMS.
 */
import type { Channel, Urgency } from '../../events/models/event-types';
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

export interface ScoringWeights {
  deliveryRate: number;
  latency: number;
  engagement: number;
  cost: number;
}

/** Assumption (brief gives no numbers): weights sum to 1 per urgency. */
export const URGENCY_WEIGHTS: Readonly<Record<Urgency, ScoringWeights>> = {
  CRITICAL: { deliveryRate: 0.45, latency: 0.4, engagement: 0.15, cost: 0 },
  HIGH: { deliveryRate: 0.4, latency: 0.3, engagement: 0.2, cost: 0.1 },
  MEDIUM: { deliveryRate: 0.3, latency: 0.15, engagement: 0.3, cost: 0.25 },
  LOW: { deliveryRate: 0.2, latency: 0.05, engagement: 0.3, cost: 0.45 },
};

/** Most expensive A3.1 channel (call, 225 paisa) anchors cost score 0. */
const MAX_COST_PAISA = 225;

export interface ChannelScore {
  channel: Channel;
  urgency: Urgency;
  /** Weighted total, 0..1. Higher is tried earlier. */
  total: number;
  components: {
    deliveryRate: number;
    /** 10 / (10 + avgDeliverySeconds): in-app 1, push ~0.95, email 0.25. */
    latency: number;
    /** Per-user engagement, or the A3.1 delivery rate when unknown. */
    engagement: number;
    /** 1 for free channels, 0 at the most expensive A3.1 cost. */
    cost: number;
  };
  weights: ScoringWeights;
  costPaisa: number;
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

export function scoreChannel(
  channel: Channel,
  urgency: Urgency,
  engagement?: Partial<Record<Channel, number>> | undefined,
): ChannelScore {
  const characteristics = CHANNEL_CHARACTERISTICS[channel];
  const weights = URGENCY_WEIGHTS[urgency];
  const components = {
    deliveryRate: clamp01(characteristics.deliveryRate),
    latency: 10 / (10 + characteristics.avgDeliverySeconds),
    engagement: clamp01(engagement?.[channel] ?? characteristics.deliveryRate),
    cost: 1 - Math.min(characteristics.costPaisa, MAX_COST_PAISA) / MAX_COST_PAISA,
  };
  const total =
    components.deliveryRate * weights.deliveryRate +
    components.latency * weights.latency +
    components.engagement * weights.engagement +
    components.cost * weights.cost;
  return { channel, urgency, total, components, weights, costPaisa: characteristics.costPaisa };
}

/**
 * Rank channels best first for an urgency. Input order (taxonomy
 * order from the routing decision) is the stable tie-break, so
 * equal scores never reshuffle between runs.
 */
export function rankChannels(
  channels: readonly Channel[],
  urgency: Urgency,
  engagement?: Partial<Record<Channel, number>> | undefined,
): ChannelScore[] {
  return channels
    .map((channel, index) => ({ score: scoreChannel(channel, urgency, engagement), index }))
    .sort((a, b) => b.score.total - a.score.total || a.index - b.index)
    .map((entry) => entry.score);
}
