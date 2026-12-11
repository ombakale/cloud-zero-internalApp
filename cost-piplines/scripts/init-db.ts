import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import pg from 'pg';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

dotenv.config({ path: path.join(rootDir, '.env') });

const url = process.env.DIRECT_URL || process.env.DATABASE_URL;
if (!url) {
  console.error('❌ Missing DIRECT_URL or DATABASE_URL in .env');
  process.exit(1);
}

const schemaPath = path.join(rootDir, 'sql', 'schema.sql');
if (!fs.existsSync(schemaPath)) {
  console.error('❌ Missing sql/schema.sql');
  process.exit(1);
}

const sql = fs.readFileSync(schemaPath, 'utf-8');
const isLocal = /@(localhost|127\.0\.0\.1)[:/]/.test(url);

const client = new pg.Client({
  connectionString: url.replace(/[?&](pgbouncer|connection_limit|schema)=[^&]*/g, ''),
  ssl: isLocal ? undefined : { rejectUnauthorized: false },
});

try {
  await client.connect();
  console.log('🗄️ Connected to Postgres/Supabase. Applying sql/schema.sql...');
  await client.query(sql);
  console.log('✅ Schema applied successfully.');
} catch (err: any) {
  console.error('❌ Failed to apply schema:', err.message);
  process.exitCode = 1;
} finally {
  await client.end();
}
