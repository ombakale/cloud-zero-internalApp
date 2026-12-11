/**
 * Feature flags for cloud providers.
 *
 * Azure and GCP code is kept intact but is DISABLED by default so the app runs
 * with only AWS + the database configured. To turn a provider back on, set in .env:
 *   ENABLE_AZURE=true
 *   ENABLE_GCP=true
 * (and provide that provider's credentials).
 */
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../../.env') });

function flag(name: string): boolean {
  return String(process.env[name] ?? '').trim().toLowerCase() === 'true';
}

export const AZURE_ENABLED = flag('ENABLE_AZURE');
export const GCP_ENABLED = flag('ENABLE_GCP');

export function providerEnabled(provider: string): boolean {
  const p = (provider || '').toLowerCase();
  if (p === 'azure') return AZURE_ENABLED;
  if (p === 'gcp') return GCP_ENABLED;
  return true;
}
