import {
  generateTestUsers,
  usersToSql,
} from '../../src/database/seeds/generate-test-users';

describe('generateTestUsers', () => {
  it('generates 1,000 users by default', () => {
    expect(generateTestUsers()).toHaveLength(1000);
  });

  it('is deterministic for the same seed', () => {
    expect(generateTestUsers(50)).toEqual(generateTestUsers(50));
    expect(generateTestUsers(50, 7)).not.toEqual(generateTestUsers(50, 42));
  });

  it('produces unique ids, external ids and emails', () => {
    const users = generateTestUsers(1000);
    expect(new Set(users.map((u) => u.id)).size).toBe(1000);
    expect(new Set(users.map((u) => u.externalId)).size).toBe(1000);
    expect(new Set(users.map((u) => u.email)).size).toBe(1000);
  });

  it('only uses fictional contact details and valid locales', () => {
    for (const user of generateTestUsers(200)) {
      expect(user.email.endsWith('@example.com')).toBe(true);
      expect(user.phoneE164).toMatch(/^\+9198\d{8}$/);
      expect(['en', 'hi', 'mr', 'ta', 'te']).toContain(user.locale);
      expect(user.id).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      );
    }
  });

  it('renders idempotent SQL with one row per user', () => {
    const sql = usersToSql(generateTestUsers(3));
    expect(sql).toContain('INSERT INTO users');
    expect(sql).toContain('ON CONFLICT (external_id) DO NOTHING');
    expect(sql.match(/user_000\d/g)).toHaveLength(3);
  });
});
