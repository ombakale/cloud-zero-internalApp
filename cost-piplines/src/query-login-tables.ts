/**
 * Quick viewer for the login / signup tables in PostgreSQL.
 * Usage:  npx tsx src/query-login-tables.ts
 */
import 'dotenv/config';
import { db, closeDb } from './server/db.ts';

async function main() {
  console.log('\n=== Row counts ===');
  console.table(await db.query(`
    SELECT
      (SELECT COUNT(*) FROM "users")             AS users,
      (SELECT COUNT(*) FROM "user_login_events") AS login_events,
      (SELECT COUNT(*) FROM "user_sessions")     AS sessions,
      (SELECT COUNT(*) FROM "account_requests")  AS account_requests
  `));

  console.log('\n=== users (signup / login accounts) ===');
  console.table(await db.query(`
    SELECT "id", "name", "email", "role", "department", "is_active", "created_at", "last_login_at"
    FROM "users"
    ORDER BY "id"
  `));

  console.log('\n=== user_login_events (latest 20 login attempts) ===');
  console.table(await db.query(`
    SELECT "id", "user_id", "email_attempted", "outcome", "ip_address", "occurred_at"
    FROM "user_login_events"
    ORDER BY "occurred_at" DESC
    LIMIT 20
  `));

  await closeDb();
}

main().catch(async (err) => {
  console.error(err);
  await closeDb();
  process.exit(1);
});
