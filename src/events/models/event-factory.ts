/**
 * Event factory: builds a validated ingestion envelope from a code, user and
 * payload, filling event_id, timestamp, priority (from taxonomy urgency) and
 * a default idempotency key. Id and clock are injectable for tests.
 */
import { randomUUID } from 'node:crypto';
import {
  EVENT_DEFINITIONS,
  URGENCY_PRIORITY,
  type BaseEvent,
  type EventCode,
  type EventPayloadMap,
  type Priority,
} from './event-types';
import { parseEvent } from '../validators/event-validator';

export interface CreateEventOptions {
  sourceSystem?: string;
  priority?: Priority;
  eventId?: string;
  timestamp?: string;
  idempotencyKey?: string;
}

export function createEvent<C extends EventCode>(
  code: C,
  userId: string,
  payload: EventPayloadMap[C],
  options: CreateEventOptions = {},
): BaseEvent<C> {
  const eventId = options.eventId ?? randomUUID();
  const candidate: BaseEvent<C> = {
    event_type: code,
    event_id: eventId,
    source_system: options.sourceSystem ?? 'notification-engine',
    timestamp: options.timestamp ?? new Date().toISOString(),
    priority: options.priority ?? URGENCY_PRIORITY[EVENT_DEFINITIONS[code].urgency],
    user_id: userId,
    payload,
    idempotency_key: options.idempotencyKey ?? `${code}:${eventId}`,
  };
  // Round-trip through the validator so a factory-built event is guaranteed
  // to satisfy the same contract external producers are held to.
  return parseEvent(candidate) as BaseEvent<C>;
}
