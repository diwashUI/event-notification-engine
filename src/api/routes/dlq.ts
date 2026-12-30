/**
 * DLQ dashboard API (brief Day 9):
 *   GET  /api/v1/dlq?classification=&status=&channel=&event_code=&reason=&limit=&offset=
 *   GET  /api/v1/dlq/stats            depth + counts by classification
 *   POST /api/v1/dlq/:id/retry        manual retry (operator)
 *   POST /api/v1/dlq/:id/discard      discard entry (operator)
 *
 * Framework-agnostic handlers returning { status, body } plus a
 * node:http adapter, same pattern as the preference routes (no web
 * framework installed yet). Brief A10.1: DLQ management is ADMIN;
 * auth middleware lands Day 12, recorded honestly, not faked here.
 */
import { randomUUID } from 'node:crypto';
import { createServer, type Server, type ServerResponse } from 'node:http';
import type { DlqClassification, DlqEntry, DlqStatus, DlqStore } from '../../delivery/retry/dlq';
import type { RetryWorker } from '../../delivery/retry/retry-worker';
import { isEventCode, type Channel } from '../../events/models/event-types';
import type { ApiResponse } from './preferences';

const CLASSIFICATIONS: DlqClassification[] = ['transient', 'permanent', 'configuration'];
const STATUSES: DlqStatus[] = ['pending', 'retrying', 'resolved', 'discarded'];
const CHANNELS: Channel[] = ['sms', 'email', 'push', 'whatsapp', 'in_app', 'call'];

function validationFailed(field: string, error: string): ApiResponse {
  return {
    status: 422,
    body: {
      error: 'VALIDATION_FAILED',
      message: 'DLQ request failed validation',
      details: [{ field, error }],
      request_id: randomUUID(),
    },
  };
}

function notFound(id: string): ApiResponse {
  return { status: 404, body: { error: 'NOT_FOUND', message: `No DLQ entry ${id}` } };
}

export function toDlqEntryResponse(entry: DlqEntry): Record<string, unknown> {
  return {
    id: entry.id,
    notification_id: entry.notificationId,
    user_id: entry.userId,
    event_code: entry.eventCode,
    channel: entry.channel,
    urgency: entry.urgency,
    classification: entry.classification,
    failure_reason: entry.failureReason,
    error_code: entry.errorCode ?? null,
    attempt_count: entry.attemptCount,
    status: entry.status,
    first_failed_at: entry.firstFailedAt,
    last_failed_at: entry.lastFailedAt,
    next_retry_at: entry.nextRetryAt ?? null,
    resolved_at: entry.resolvedAt ?? null,
    resolved_by: entry.resolvedBy ?? null,
    created_at: entry.createdAt,
    updated_at: entry.updatedAt,
  };
}

export function listDlqEntries(store: DlqStore, query: URLSearchParams): ApiResponse {
  const classification = query.get('classification') ?? undefined;
  if (classification !== undefined && !CLASSIFICATIONS.includes(classification as DlqClassification)) {
    return validationFailed('classification', `must be one of ${CLASSIFICATIONS.join(', ')}`);
  }
  const status = query.get('status') ?? undefined;
  if (status !== undefined && !STATUSES.includes(status as DlqStatus)) {
    return validationFailed('status', `must be one of ${STATUSES.join(', ')}`);
  }
  const channel = query.get('channel') ?? undefined;
  if (channel !== undefined && !CHANNELS.includes(channel as Channel)) {
    return validationFailed('channel', `must be one of ${CHANNELS.join(', ')}`);
  }
  const eventCode = query.get('event_code') ?? undefined;
  if (eventCode !== undefined && !isEventCode(eventCode)) {
    return validationFailed('event_code', 'unknown event code');
  }
  const limitRaw = query.get('limit');
  const limit = limitRaw === null ? 50 : Number(limitRaw);
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
    return validationFailed('limit', 'must be an integer between 1 and 200');
  }
  const offsetRaw = query.get('offset');
  const offset = offsetRaw === null ? 0 : Number(offsetRaw);
  if (!Number.isInteger(offset) || offset < 0) {
    return validationFailed('offset', 'must be a non-negative integer');
  }
  const { entries, total } = store.list({
    classification: classification as DlqClassification | undefined,
    status: status as DlqStatus | undefined,
    channel: channel as Channel | undefined,
    eventCode: eventCode as DlqEntry['eventCode'] | undefined,
    reason: query.get('reason') ?? undefined,
    limit,
    offset,
  });
  return {
    status: 200,
    body: { entries: entries.map(toDlqEntryResponse), total, limit, offset, depth: store.depth() },
  };
}

export function dlqStats(store: DlqStore): ApiResponse {
  return {
    status: 200,
    body: { depth: store.depth(), by_classification: store.countsByClassification() },
  };
}

export function retryDlqEntry(worker: RetryWorker, store: DlqStore, id: string, operator: string): ApiResponse {
  const entry = store.get(id);
  if (entry === undefined) return notFound(id);
  if (entry.status === 'resolved' || entry.status === 'discarded') {
    return { status: 409, body: { error: 'CONFLICT', message: `DLQ entry is already ${entry.status}` } };
  }
  const outcome = worker.manualRetry(id, operator);
  if (outcome === undefined) return notFound(id);
  const updated = store.get(id);
  return {
    status: 202,
    body: { status: 'retry_scheduled', entry: updated === undefined ? null : toDlqEntryResponse(updated) },
  };
}

export function discardDlqEntry(store: DlqStore, id: string, operator: string): ApiResponse {
  const entry = store.get(id);
  if (entry === undefined) return notFound(id);
  if (entry.status === 'resolved' || entry.status === 'discarded') {
    return { status: 409, body: { error: 'CONFLICT', message: `DLQ entry is already ${entry.status}` } };
  }
  const updated = store.markDiscarded(id, operator);
  return {
    status: 200,
    body: { status: 'discarded', entry: updated === undefined ? null : toDlqEntryResponse(updated) },
  };
}

function send(res: ServerResponse, response: ApiResponse): void {
  res.writeHead(response.status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(response.body));
}

/** node:http adapter exposing only the DLQ dashboard routes. */
export function createDlqHttpServer(store: DlqStore, worker: RetryWorker): Server {
  return createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const path = url.pathname;
    const operator = req.headers['x-operator']?.toString() ?? 'operator';
    const actionMatch = /^\/api\/v1\/dlq\/([^/]+)\/(retry|discard)$/.exec(path);
    if (path === '/api/v1/dlq' && req.method === 'GET') {
      send(res, listDlqEntries(store, url.searchParams));
    } else if (path === '/api/v1/dlq/stats' && req.method === 'GET') {
      send(res, dlqStats(store));
    } else if (actionMatch !== null && req.method === 'POST') {
      const id = decodeURIComponent(actionMatch[1] ?? '');
      send(res, actionMatch[2] === 'retry'
        ? retryDlqEntry(worker, store, id, operator)
        : discardDlqEntry(store, id, operator));
    } else if (path.startsWith('/api/v1/dlq')) {
      send(res, { status: 405, body: { error: 'METHOD_NOT_ALLOWED', message: `${req.method ?? ''} not allowed` } });
    } else {
      send(res, { status: 404, body: { error: 'NOT_FOUND', message: `No route for ${req.method ?? ''} ${path}` } });
    }
  });
}
