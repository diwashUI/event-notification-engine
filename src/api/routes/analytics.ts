/**
 * Analytics APIs (brief Day 10, Appendix A):
 *   GET /api/v1/analytics/delivery-rates?period=7d&channel=all
 *   GET /api/v1/analytics/channel-performance?period=7d
 *   GET /api/v1/analytics/opt-out-trends?period=30d&granularity=day
 *   GET /api/v1/analytics/cost?period=7d
 *   GET /api/v1/analytics/dashboard/mock   labelled synthetic demo data
 *   GET /metrics                           Prometheus text format
 *
 * Framework-agnostic handlers plus a node:http adapter, same pattern
 * as the preference and DLQ routes. Auth/rate limiting land Day 12.
 */
import { randomUUID } from 'node:crypto';
import { createServer, type Server, type ServerResponse } from 'node:http';
import {
  channelPerformance, costAnalytics, deliveryRates, optOutTrends,
  type Granularity,
} from '../../analytics/aggregations';
import { parsePeriod, type AnalyticsEngine, type Period } from '../../analytics/analytics-engine';
import { mockDashboard } from '../../analytics/mock-dashboard';
import { renderPrometheusMetrics } from '../../analytics/prometheus';
import type { Channel } from '../../events/models/event-types';
import type { ApiResponse } from './preferences';

const CHANNELS: Channel[] = ['sms', 'email', 'push', 'whatsapp', 'in_app', 'call'];
const GRANULARITIES: Granularity[] = ['hour', 'day', 'week'];

function validationFailed(field: string, error: string): ApiResponse {
  return {
    status: 422,
    body: {
      error: 'VALIDATION_FAILED',
      message: 'Analytics request failed validation',
      details: [{ field, error }],
      request_id: randomUUID(),
    },
  };
}

function periodFrom(query: URLSearchParams, now: number): Period | ApiResponse {
  const raw = query.get('period') ?? '7d';
  const period = parsePeriod(raw, now);
  return period ?? validationFailed('period', 'must look like 24h, 7d or 4w');
}

function isResponse(value: Period | ApiResponse): value is ApiResponse {
  return 'status' in value;
}

export function getDeliveryRates(
  engine: AnalyticsEngine, query: URLSearchParams, now: number = Date.now(),
): ApiResponse {
  const period = periodFrom(query, now);
  if (isResponse(period)) return period;
  const channelRaw = query.get('channel') ?? 'all';
  if (channelRaw !== 'all' && !CHANNELS.includes(channelRaw as Channel)) {
    return validationFailed('channel', `must be all or one of ${CHANNELS.join(', ')}`);
  }
  const channel = channelRaw === 'all' ? undefined : (channelRaw as Channel);
  return { status: 200, body: deliveryRates(engine, period, channel) as unknown as Record<string, unknown> };
}

export function getChannelPerformance(
  engine: AnalyticsEngine, query: URLSearchParams, now: number = Date.now(),
): ApiResponse {
  const period = periodFrom(query, now);
  if (isResponse(period)) return period;
  return { status: 200, body: channelPerformance(engine, period) as unknown as Record<string, unknown> };
}

export function getOptOutTrends(
  engine: AnalyticsEngine, query: URLSearchParams, now: number = Date.now(),
): ApiResponse {
  const period = periodFrom(query, now);
  if (isResponse(period)) return period;
  const granularity = query.get('granularity') ?? 'day';
  if (!GRANULARITIES.includes(granularity as Granularity)) {
    return validationFailed('granularity', `must be one of ${GRANULARITIES.join(', ')}`);
  }
  return {
    status: 200,
    body: optOutTrends(engine, period, granularity as Granularity) as unknown as Record<string, unknown>,
  };
}

export function getCostAnalytics(
  engine: AnalyticsEngine, query: URLSearchParams, now: number = Date.now(),
): ApiResponse {
  const period = periodFrom(query, now);
  if (isResponse(period)) return period;
  return { status: 200, body: costAnalytics(engine, period) as unknown as Record<string, unknown> };
}

function sendJson(res: ServerResponse, response: ApiResponse): void {
  res.writeHead(response.status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(response.body));
}

/** node:http adapter exposing only the analytics routes and /metrics. */
export function createAnalyticsHttpServer(engine: AnalyticsEngine): Server {
  return createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const path = url.pathname;
    if (req.method !== 'GET') {
      sendJson(res, { status: 405, body: { error: 'METHOD_NOT_ALLOWED', message: `${req.method ?? ''} not allowed` } });
    } else if (path === '/api/v1/analytics/delivery-rates') {
      sendJson(res, getDeliveryRates(engine, url.searchParams));
    } else if (path === '/api/v1/analytics/channel-performance') {
      sendJson(res, getChannelPerformance(engine, url.searchParams));
    } else if (path === '/api/v1/analytics/opt-out-trends') {
      sendJson(res, getOptOutTrends(engine, url.searchParams));
    } else if (path === '/api/v1/analytics/cost') {
      sendJson(res, getCostAnalytics(engine, url.searchParams));
    } else if (path === '/api/v1/analytics/dashboard/mock') {
      sendJson(res, { status: 200, body: mockDashboard() });
    } else if (path === '/metrics') {
      res.writeHead(200, { 'content-type': 'text/plain; version=0.0.4; charset=utf-8' });
      res.end(renderPrometheusMetrics(engine));
    } else {
      sendJson(res, { status: 404, body: { error: 'NOT_FOUND', message: `No route for GET ${path}` } });
    }
  });
}
