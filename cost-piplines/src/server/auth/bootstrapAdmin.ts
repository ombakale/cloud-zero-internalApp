import { queryOne, execute, isDbConfigured } from '../db.ts';
import { hashPassword, verifyPassword, CURRENT_ALGO } from './password.ts';

/**
 * Replaces the old hardcoded admin credentials.
 *
 * If ADMIN_EMAIL and ADMIN_PASSWORD are set in .env, ensure a matching row exists
 * in users with role = 'admin' and a hashed password. Safe to run on every boot.
 * Once the admin exists you can remove ADMIN_PASSWORD from .env if you like.
 */
export async function bootstrapAdmin(): Promise<void> {
  const email = process.env.ADMIN_EMAIL?.trim().toLowerCase();
  const password = process.env.ADMIN_PASSWORD;
  if (!email || !password || !isDbConfigured()) return;

  try {
    const existing = await queryOne<{
      id: number;
      passwordHash: string;
      passwordAlgo: string;
      role: string;
      isActive: boolean;
    }>(
      `SELECT id, password_hash AS "passwordHash", password_algo AS "passwordAlgo", role, is_active AS "isActive"
       FROM users WHERE email = $1`,
      [email]
    );

    if (!existing) {
      await execute(
        `INSERT INTO users (name, email, password_hash, password_algo, department, role)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        ['Dashboard Administrator', email, await hashPassword(password), CURRENT_ALGO, 'Cloud Governance & FinOps', 'admin']
      );
      console.log(`[auth] Created admin user ${email}`);
      return;
    }

    const { ok } = await verifyPassword(password, existing.passwordHash, existing.passwordAlgo);
    const needsPassword = !ok || existing.passwordAlgo !== CURRENT_ALGO;
    if (existing.role !== 'admin' || !existing.isActive || needsPassword) {
      if (needsPassword) {
        await execute(
          `UPDATE users
           SET role = $1, is_active = $2, password_hash = $3, password_algo = $4, updated_at = NOW()
           WHERE id = $5`,
          ['admin', true, await hashPassword(password), CURRENT_ALGO, existing.id]
        );
      } else {
        await execute(
          `UPDATE users
           SET role = $1, is_active = $2, updated_at = NOW()
           WHERE id = $3`,
          ['admin', true, existing.id]
        );
      }
      console.log(`[auth] Updated admin user ${email}`);
    }
  } catch (err: any) {
    console.error('[auth] Admin bootstrap failed:', err.message);
  }
}
