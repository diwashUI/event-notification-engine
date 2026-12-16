/**
 * Event serialisation with schema-evolution support (brief Day 3:
 * "Avro/JSON Schema serialisation").
 *
 * Wire format today is JSON: the validated ingestion envelope plus a small
 * header block (schema name, schema version, event type, idempotency key,
 * correlation id). JSON was chosen over binary Avro for this build because
 * no schema registry or Kafka broker runs on the development VM, and JSON
 * keeps records human-readable in the DLQ. The Avro record definition and
 * the JSON Schema for the envelope are both exported below, so a registry
 * (Confluent Schema Registry with Avro, or JSON Schema) can adopt the same
 * contract without changing producers.
 *
 * Evolution rules (both schemas): only additive, optional fields with
 * defaults may be added within a major version; removing or retyping a
 * field needs a new major version. The deserialiser rejects an unknown
 * major version instead of guessing, and always re-validates the payload
 * against the Day 2 Zod schemas, so a malformed record can never reach
 * enrichment. Rejected records are the consumer's cue to dead-letter.
 */
import type { FinancialEvent } from '../models/event-types';
import { parseEvent } from '../validators/event-validator';

export const EVENT_SCHEMA_NAME = 'notification-event';
export const EVENT_SCHEMA_VERSION = '1.0.0';

export interface SerialisedEvent {
  /** Kafka record key: the user_id (partitioning + per-user ordering). */
  key: string;
  /** Kafka record value: JSON string of the envelope. */
  value: string;
  headers: Readonly<Record<string, string>>;
}

export class SerialisationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SerialisationError';
  }
}

/** Serialise a validated event for the broker. Validates again defensively. */
export function serialiseEvent(event: FinancialEvent): SerialisedEvent {
  const validated = parseEvent(event);
  return {
    key: validated.user_id,
    value: JSON.stringify(validated),
    headers: {
      'schema-name': EVENT_SCHEMA_NAME,
      'schema-version': EVENT_SCHEMA_VERSION,
      'event-type': validated.event_type,
      'event-id': validated.event_id,
      'idempotency-key': validated.idempotency_key,
      // Correlation id starts as the event id; Day 12 propagates it to
      // delivery and logs.
      'correlation-id': validated.event_id,
      'source-system': validated.source_system,
    },
  };
}

/**
 * Deserialise a broker record back into a typed event. Throws
 * SerialisationError on a schema-version mismatch or invalid JSON, and
 * EventValidationError when the envelope/payload fails Day 2 validation.
 */
export function deserialiseEvent(record: {
  value: string;
  headers?: Readonly<Record<string, string>>;
}): FinancialEvent {
  const version = record.headers?.['schema-version'];
  if (version !== undefined) {
    const major = Number(version.split('.')[0]);
    const supportedMajor = Number(EVENT_SCHEMA_VERSION.split('.')[0]);
    if (!Number.isInteger(major) || major !== supportedMajor) {
      throw new SerialisationError(
        `Unsupported ${EVENT_SCHEMA_NAME} schema version ${version}; ` +
          `this consumer supports major version ${supportedMajor}`,
      );
    }
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(record.value) as unknown;
  } catch {
    throw new SerialisationError('Record value is not valid JSON');
  }
  return parseEvent(parsed);
}

/**
 * JSON Schema (draft 2020-12) for the ingestion envelope. Payload internals
 * are per-event-type and enforced by the Zod schemas; the envelope schema
 * is what a schema registry would check for compatibility.
 */
export const EVENT_JSON_SCHEMA = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: `https://wealthbridge.example/schemas/${EVENT_SCHEMA_NAME}/${EVENT_SCHEMA_VERSION}`,
  title: 'NotificationEvent',
  type: 'object',
  additionalProperties: false,
  required: [
    'event_type',
    'event_id',
    'source_system',
    'timestamp',
    'priority',
    'user_id',
    'payload',
    'idempotency_key',
  ],
  properties: {
    event_type: { type: 'string', pattern: '^(TXNX|RISK|SIPX|MKTX|REGX)-00[1-5]$' },
    event_id: { type: 'string', format: 'uuid' },
    source_system: { type: 'string', minLength: 1, maxLength: 100 },
    timestamp: { type: 'string', format: 'date-time' },
    priority: { type: 'integer', enum: [1, 2, 3, 4] },
    user_id: { type: 'string', minLength: 1, maxLength: 128 },
    payload: { type: 'object' },
    idempotency_key: { type: 'string', minLength: 1, maxLength: 255 },
  },
} as const;

/**
 * Avro record definition for the same envelope, for a future move to
 * binary Avro + Schema Registry. `payload` stays a JSON string because the
 * 25 payload shapes evolve independently of the envelope; each payload
 * shape is versioned by the event taxonomy.
 */
export const EVENT_AVRO_SCHEMA = {
  type: 'record',
  name: 'NotificationEvent',
  namespace: 'com.wealthbridge.notifications',
  doc: 'Ingestion envelope for financial notification events (BE-6B).',
  fields: [
    { name: 'event_type', type: 'string' },
    { name: 'event_id', type: 'string' },
    { name: 'source_system', type: 'string' },
    { name: 'timestamp', type: 'string' },
    { name: 'priority', type: 'int' },
    { name: 'user_id', type: 'string' },
    { name: 'payload_json', type: 'string' },
    { name: 'idempotency_key', type: 'string' },
  ],
} as const;
