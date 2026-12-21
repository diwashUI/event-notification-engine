/**
 * Preference REST API (Appendix A):
 *   GET /api/v1/users/:userId/preferences
 *   PUT /api/v1/users/:userId/preferences  -> { status, category,
 *        warnings, cache_invalidated, updated_at }
 *
 * No web framework is installed in the repo yet (Fastify is the brief's
 * preference and lands with the app server), so the handlers are
 * framework-agnostic functions returning { status, body }, plus a
 * node:http adapter so the contract is exercised over real HTTP in
 * tests today and mounts unchanged under Fastify later.
 */
import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import {
  API_CHANNELS,
  EVENT_CATEGORIES,
  regulatoryOverrides,
  type PreferenceService,
  type StoredPreferences,
} from '../../preferences/preference-service';
import { preferenceUpdateSchema, userIdSchema } from '../validators/preferences';

export interface ApiResponse {
  status: number;
  body: Record<string, unknown>;
}

function validationFailed(details: { field: string; error: string }[]): ApiResponse {
  return {
    status: 422,
    body: {
      error: 'VALIDATION_FAILED',
      message: 'Preference request failed validation',
      details,
      request_id: randomUUID(),
    },
  };
}

/** Appendix A UserPreferences shape. */
export function toUserPreferencesResponse(
  service: PreferenceService,
  prefs: StoredPreferences,
): Record<string, unknown> {
  return {
    user_id: prefs.userId,
    global_preferences: {
      quiet_hours: {
        start: prefs.quietHours.start,
        end: prefs.quietHours.end,
        timezone: prefs.quietHours.timezone,
      },
      language: prefs.language,
      // Appendix A global enum is none/hourly/daily; none = immediate.
      digest_mode: prefs.digestMode === 'immediate' ? 'none' : prefs.digestMode,
    },
    category_preferences: EVENT_CATEGORIES.map((category) => {
      const resolved = service.resolve(prefs, category);
      const channels: Record<string, boolean> = {};
      for (const channel of API_CHANNELS) channels[channel] = resolved.channels[channel];
      return { category, channels, digest_mode: resolved.digestMode };
    }),
    regulatory_overrides: regulatoryOverrides(),
    updated_at: prefs.updatedAt,
  };
}

export async function getUserPreferences(
  service: PreferenceService,
  userId: string,
): Promise<ApiResponse> {
  const parsed = userIdSchema.safeParse(userId);
  if (!parsed.success) {
    return validationFailed([{ field: 'userId', error: 'userId is required' }]);
  }
  const prefs = await service.getPreferences(parsed.data);
  return { status: 200, body: toUserPreferencesResponse(service, prefs) };
}

export async function updateUserPreferences(
  service: PreferenceService,
  userId: string,
  body: unknown,
): Promise<ApiResponse> {
  const parsedUser = userIdSchema.safeParse(userId);
  if (!parsedUser.success) {
    return validationFailed([{ field: 'userId', error: 'userId is required' }]);
  }
  const parsed = preferenceUpdateSchema.safeParse(body);
  if (!parsed.success) {
    return validationFailed(
      parsed.error.issues.map((issue) => ({
        field: issue.path.join('.') || 'body',
        error: issue.message,
      })),
    );
  }
  const { prefs, warnings, cacheInvalidated } = await service.updatePreferences(parsedUser.data, {
    category: parsed.data.category,
    channels: parsed.data.channels,
    digestMode: parsed.data.digest_mode,
  });
  return {
    status: 200,
    body: {
      status: 'updated',
      category: parsed.data.category,
      warnings,
      cache_invalidated: cacheInvalidated,
      updated_at: prefs.updatedAt,
    },
  };
}

const PREFERENCES_PATH = /^\/api\/v1\/users\/([^/]+)\/preferences$/;

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const raw = Buffer.concat(chunks).toString('utf8');
  return raw.length === 0 ? undefined : (JSON.parse(raw) as unknown);
}

function send(res: ServerResponse, response: ApiResponse): void {
  res.writeHead(response.status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(response.body));
}

/** node:http adapter exposing only the preference routes. */
export function createPreferenceHttpServer(service: PreferenceService): Server {
  return createServer((req, res) => {
    void (async (): Promise<void> => {
      const path = new URL(req.url ?? '/', 'http://localhost').pathname;
      const match = PREFERENCES_PATH.exec(path);
      if (match === null || match[1] === undefined) {
        send(res, {
          status: 404,
          body: { error: 'NOT_FOUND', message: `No route for ${req.method ?? ''} ${path}` },
        });
        return;
      }
      const userId = decodeURIComponent(match[1]);
      try {
        if (req.method === 'GET') {
          send(res, await getUserPreferences(service, userId));
        } else if (req.method === 'PUT') {
          send(res, await updateUserPreferences(service, userId, await readJsonBody(req)));
        } else {
          send(res, {
            status: 405,
            body: { error: 'METHOD_NOT_ALLOWED', message: `${req.method ?? ''} not allowed` },
          });
        }
      } catch {
        send(res, validationFailed([{ field: 'body', error: 'request body must be valid JSON' }]));
      }
    })();
  });
}
