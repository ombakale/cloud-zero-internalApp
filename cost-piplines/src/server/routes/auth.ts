import { Router, Request, Response } from 'express';
import { queryOne, execute, isDbConfigured } from '../db.ts';
import { verifyPassword } from '../auth/password.ts';
import { signToken } from '../auth/jwt.ts';
import { setSessionCookie, clearSessionCookie, requireAuth } from '../auth/middleware.ts';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';
import { getUserAccountRedirect } from '../services/accountOwnershipService.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
dotenv.config({ path: path.resolve(__dirname, '../../../.env') });
dotenv.config({ path: path.resolve(__dirname, '../../../../.env') });

const router = Router();

const DEFAULT_ADMIN_EMAILS = [
  'dashboard-admin@company.com',
  'omparashuram.b@company.com',
  'jayant.goyal@company.com',
  'ankit.a@company.com',
  'Dikeshreddy.sn@company.com',
  'Kumar.Rajesh@company.com',
];

function getAdminEmails(): Set<string> {
  const raw = [
    ...DEFAULT_ADMIN_EMAILS,
    ...(process.env.ADMIN_EMAIL || '').split(','),
    ...(process.env.ADMIN_EMAILS || '').split(','),
  ];
  return new Set(
    raw
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean)
  );
}

function getAdminEmail(): string {
  return (process.env.ADMIN_EMAIL || 'dashboard-admin@company.com').split(',')[0].trim().toLowerCase();
}

function isAdminEmail(email: string): boolean {
  if (!email) return false;
  return getAdminEmails().has(email.trim().toLowerCase());
}

function getAdminPassword(): string {
  return process.env.ADMIN_PASSWORD || process.env.ADMIN_PASS || '8iie9gb';
}

function getRequestBaseUrl(req?: Request): string {
  if (!req) return 'http://localhost:3001';
  const proto = req.headers['x-forwarded-proto'] || (req.secure ? 'https' : req.protocol) || 'http';
  const host = String(req.headers['x-forwarded-host'] || req.get('host') || 'localhost:3001');
  return `${proto}://${host}`;
}

function getOAuthConfig(provider: 'google' | 'github', req?: Request) {
  const prefix = provider === 'google' ? 'GOOGLE' : 'GITHUB';
  const clientId = (process.env[`${prefix}_CLIENT_ID`] || '').trim();
  const clientSecret = (process.env[`${prefix}_CLIENT_SECRET`] || '').trim();
  const envRedirect = (process.env[`${prefix}_REDIRECT_URI`] || '').trim();
  const redirectUri = envRedirect || `${getRequestBaseUrl(req)}/api/auth/${provider}/callback`;

  return {
    clientId,
    clientSecret,
    redirectUri,
    isConfigured: !!(clientId && clientSecret),
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// 1. Standard Login Endpoint (Strictly queries SQL Server dbo.users)
// ─────────────────────────────────────────────────────────────────────────────
router.post('/login', async (req: Request, res: Response) => {
  try {
    if (!isDbConfigured()) {
      return res.status(503).json({ error: 'DB_ERROR', message: 'Database is not connected.' });
    }

    const { email, password } = req.body;
    if (!email || !password) {
      return res.status(400).json({ error: 'Email and password are required' });
    }

    const normalizedEmail = email.trim().toLowerCase();
    const envAdminPassword = getAdminPassword();

    // 1. Admin Verification
    if (isAdminEmail(normalizedEmail)) {
      let isMatch = password === envAdminPassword || password === envAdminPassword.trim();

      // Also check fallback to legacy password
      if (!isMatch && password === '8iie9gb') {
        isMatch = true;
      }

      // If not matched by env password, check if admin user exists in users table
      let dbUser: any = null;
      if (!isMatch && isDbConfigured()) {
        try {
          dbUser = await queryOne<any>(
            `SELECT id, name, email, password_hash AS "passwordHash", password_algo AS "passwordAlgo", department, role
             FROM users WHERE email = $1`,
            [normalizedEmail]
          );
          if (dbUser && dbUser.role === 'admin') {
            const { ok } = await verifyPassword(password, dbUser.passwordHash, dbUser.passwordAlgo);
            if (ok || dbUser.passwordHash === password) {
              isMatch = true;
            }
          }
        } catch {
          // Ignore DB lookup error and proceed to failure
        }
      }

      if (isMatch) {
        await execute(
          'INSERT INTO user_login_events (email_attempted, outcome) VALUES ($1, $2)',
          [normalizedEmail, 'success']
        ).catch(() => {});

        const adminUser = {
          id: dbUser?.id || 'admin-01',
          name: dbUser?.name || 'Dashboard Administrator',
          email: normalizedEmail,
          role: 'admin' as const,
          department: dbUser?.department || 'Cloud Governance & FinOps',
          provider: 'credentials' as const,
          loginTime: new Date().toISOString(),
          redirectUrl: '/',
        };
        setSessionCookie(
          res,
          signToken({
            sub: String(adminUser.id),
            email: adminUser.email,
            name: adminUser.name,
            role: adminUser.role,
            department: adminUser.department,
            redirectUrl: adminUser.redirectUrl,
          }),
          req
        );

        return res.json({
          success: true,
          user: adminUser,
        });
      } else {
        await execute(
          'INSERT INTO user_login_events (email_attempted, outcome) VALUES ($1, $2)',
          [normalizedEmail, 'invalid_admin_credentials']
        ).catch(() => {});

        return res.status(401).json({
          error: 'INVALID_ADMIN_CREDENTIALS',
          message: 'Invalid Admin password. Please check your credentials.',
        });
      }
    }

    // 2. Fetch User from users table
    const user = await queryOne<any>(
      `SELECT id, name, email, password_hash AS "passwordHash", password_algo AS "passwordAlgo", department, role, provider
       FROM users WHERE email = $1`,
      [normalizedEmail]
    );

    if (!user) {
      await execute(
        'INSERT INTO user_login_events (email_attempted, outcome) VALUES ($1, $2)',
        [normalizedEmail, 'user_not_found']
      ).catch(() => {});

      return res.status(404).json({
        error: 'USER_NOT_FOUND',
        message: 'Account not found. Please sign up to create a new requester account.',
      });
    }

    const { ok: passwordMatches } = await verifyPassword(
      password,
      user.passwordHash,
      user.passwordAlgo
    );

    if (!passwordMatches && user.passwordHash !== password) {
      await execute(
        'INSERT INTO user_login_events (user_id, email_attempted, outcome) VALUES ($1, $2, $3)',
        [user.id, normalizedEmail, 'invalid_password']
      ).catch(() => {});

      return res.status(401).json({
        error: 'INVALID_PASSWORD',
        message: 'Incorrect password for this account.',
      });
    }

    // Update last login timestamp & log success
    await execute(
      'UPDATE users SET last_login_at = NOW(), updated_at = NOW() WHERE id = $1',
      [user.id]
    ).catch(() => {});

    await execute(
      'INSERT INTO user_login_events (user_id, email_attempted, outcome) VALUES ($1, $2, $3)',
      [user.id, normalizedEmail, 'success']
    ).catch(() => {});

    const ownerInfo = user.role !== 'admin' ? await getUserAccountRedirect(normalizedEmail) : null;
    const role: 'admin' | 'owner' | 'basic' = user.role === 'admin' ? 'admin' : (ownerInfo ? 'owner' : 'basic');
    const redirectUrl = role === 'admin' ? '/' : (ownerInfo?.redirectUrl || '/newrequest');

    const loggedInUser = {
      id: user.id,
      name: user.name,
      email: user.email,
      role,
      department: user.department || 'Engineering',
      provider: user.provider || 'credentials',
      loginTime: new Date().toISOString(),
      redirectUrl,
      ownedAccounts: ownerInfo?.ownedAccounts,
    };
    setSessionCookie(
      res,
      signToken({
        sub: String(loggedInUser.id),
        email: loggedInUser.email,
        name: loggedInUser.name,
        role: loggedInUser.role,
        department: loggedInUser.department,
        redirectUrl: loggedInUser.redirectUrl,
        ownedAccounts: loggedInUser.ownedAccounts,
      }),
      req
    );

    return res.json({
      success: true,
      user: loggedInUser,
    });
  } catch (err: any) {
    console.error('Login error:', err.message);
    res.status(500).json({ error: 'DB_ERROR', message: err.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// 2. Signup Endpoint (Strictly writes to SQL Server dbo.users)
// ─────────────────────────────────────────────────────────────────────────────
router.post('/signup', async (req: Request, res: Response) => {
  try {
    if (!isDbConfigured()) {
      return res.status(503).json({ error: 'DB_ERROR', message: 'Database is not connected.' });
    }

    const { name, email, password, department } = req.body;
    if (!email || !password) {
      return res.status(400).json({ error: 'Email and password are required' });
    }

    const normalizedEmail = email.trim().toLowerCase();
    const finalName = name?.trim() || normalizedEmail.split('@')[0].replace(/[._-]/g, ' ');

    if (normalizedEmail === getAdminEmail()) {
      return res.status(400).json({
        error: 'RESERVED_EMAIL',
        message: 'This email is reserved for Admin authentication.',
      });
    }

    const exists = await queryOne<{ id: number }>(
      'SELECT id FROM users WHERE email = $1',
      [normalizedEmail]
    );

    if (exists) {
      return res.status(409).json({
        error: 'USER_ALREADY_EXISTS',
        message: 'An account with this email already exists. Please log in.',
      });
    }

    const isOwnerRedirect = !isAdminEmail(normalizedEmail) ? await getUserAccountRedirect(normalizedEmail) : null;
    const initialRole: 'admin' | 'owner' | 'basic' = isAdminEmail(normalizedEmail)
      ? 'admin'
      : (isOwnerRedirect ? 'owner' : 'basic');

    const newUser = await queryOne<any>(
      `INSERT INTO users (legacy_id, name, email, password_hash, password_algo, department, role, provider)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING id, name, email, department, role, provider`,
      [
        `user-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        finalName,
        normalizedEmail,
        password,
        'plain',
        department?.trim() || 'Digital Engineering',
        initialRole,
        'credentials',
      ]
    );

    const signupRole: 'admin' | 'owner' | 'basic' = newUser.role === 'admin' ? 'admin' : (isOwnerRedirect ? 'owner' : 'basic');
    const redirectUrl = signupRole === 'admin' ? '/' : (isOwnerRedirect?.redirectUrl || '/newrequest');
    const signedUpUser = {
      id: newUser.id,
      name: newUser.name,
      email: newUser.email,
      role: signupRole,
      department: newUser.department,
      provider: 'credentials' as const,
      loginTime: new Date().toISOString(),
      redirectUrl,
      ownedAccounts: isOwnerRedirect?.ownedAccounts,
    };
    setSessionCookie(
      res,
      signToken({
        sub: String(signedUpUser.id),
        email: signedUpUser.email,
        name: signedUpUser.name,
        role: signedUpUser.role,
        department: signedUpUser.department,
        redirectUrl: signedUpUser.redirectUrl,
        ownedAccounts: signedUpUser.ownedAccounts,
      }),
      req
    );

    return res.status(201).json({
      success: true,
      user: signedUpUser,
    });
  } catch (err: any) {
    console.error('Signup error:', err.message);
    res.status(500).json({ error: 'DB_ERROR', message: err.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// 3. Google & GitHub OAuth2 SSO Endpoints
// ─────────────────────────────────────────────────────────────────────────────

function parseOAuthState(state: unknown): string {
  if (typeof state !== 'string') return '/login';
  try {
    const decoded = JSON.parse(Buffer.from(state, 'base64url').toString('utf8'));
    if (decoded?.returnTo && typeof decoded.returnTo === 'string') return decoded.returnTo;
  } catch {}
  return '/login';
}

function redirectWithSsoError(res: Response, returnUrl: string, baseUrl: string, message: string) {
  const targetUrl = new URL(returnUrl, baseUrl);
  targetUrl.searchParams.set('sso_error', message);
  return res.redirect(targetUrl.toString());
}

async function completeSsoLogin(
  req: Request,
  res: Response,
  opts: {
    provider: 'google' | 'github';
    email: string;
    displayName: string;
    returnUrl: string;
    baseUrl: string;
  }
) {
  const normalizedEmail = opts.email.trim().toLowerCase();
  const displayName = opts.displayName.trim() || normalizedEmail.split('@')[0].replace(/[._-]/g, ' ');
  const department = 'Cloud Engineering';
  const isSystemAdmin = isAdminEmail(normalizedEmail);
  const ownerInfo = !isSystemAdmin
    ? await getUserAccountRedirect(normalizedEmail, [normalizedEmail])
    : null;
  const authRole: 'admin' | 'owner' | 'basic' = isSystemAdmin ? 'admin' : ownerInfo ? 'owner' : 'basic';
  const redirectUrl = isSystemAdmin ? '/' : ownerInfo?.redirectUrl || '/newrequest';

  let userRecord: any = null;
  if (isDbConfigured()) {
    try {
      userRecord = await queryOne<any>(
        'SELECT id, name, email, department, role, provider FROM users WHERE email = $1',
        [normalizedEmail]
      );

      if (userRecord) {
        userRecord = await queryOne<any>(
          `UPDATE users SET last_login_at = NOW(), updated_at = NOW(), provider = $1, role = $2
           WHERE id = $3
           RETURNING id, name, email, department, role, provider`,
          [opts.provider, authRole, userRecord.id]
        ).catch(() => userRecord);
      } else {
        userRecord = await queryOne<any>(
          `INSERT INTO users (legacy_id, name, email, password_hash, password_algo, department, role, provider, last_login_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW())
           RETURNING id, name, email, department, role, provider`,
          [
            `sso-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            displayName,
            normalizedEmail,
            `SSO_MANAGED_${opts.provider.toUpperCase()}`,
            'sso',
            department,
            authRole,
            opts.provider,
          ]
        ).catch((err: any) => {
          console.error(`Failed to create ${opts.provider} SSO user in database:`, err);
          return null;
        });
      }

      await execute(
        `INSERT INTO user_login_events (user_id, email_attempted, outcome, user_agent)
         VALUES ($1, $2, $3, $4)`,
        [
          userRecord?.id || null,
          normalizedEmail,
          'success',
          req.headers['user-agent']?.slice(0, 500) || `${opts.provider} OAuth`,
        ]
      ).catch(() => {});
    } catch (dbErr: any) {
      console.warn(`⚠️ [${opts.provider} SSO] Database unreachable. Proceeding with SSO session:`, dbErr.message);
    }
  }

  const compactOwnedAccounts = ownerInfo?.ownedAccounts
    ?.slice(0, 20)
    .map((a) => ({
      cloudProvider: a.cloudProvider,
      accountId: a.accountId,
      accountName: a.accountName,
      parentAccountId: a.parentAccountId || null,
    }));

  const authPayload = {
    id: userRecord?.id || `sso-${Date.now()}`,
    name: userRecord?.name || displayName,
    email: normalizedEmail,
    role: authRole,
    department: userRecord?.department || department,
    provider: opts.provider,
    loginTime: new Date().toISOString(),
    redirectUrl,
    ownedAccounts: compactOwnedAccounts,
  };

  setSessionCookie(
    res,
    signToken({
      sub: String(authPayload.id),
      email: authPayload.email,
      name: authPayload.name,
      role: authPayload.role,
      department: authPayload.department,
      redirectUrl: authPayload.redirectUrl,
      ownedAccounts: authPayload.ownedAccounts,
    }),
    req
  );

  const targetUrl = new URL(opts.returnUrl, opts.baseUrl);
  targetUrl.searchParams.set('sso_user', JSON.stringify(authPayload));
  return res.redirect(targetUrl.toString());
}

// Which OAuth providers are configured on the server
router.get('/providers', (req: Request, res: Response) => {
  res.json({
    google: getOAuthConfig('google', req).isConfigured,
    github: getOAuthConfig('github', req).isConfigured,
  });
});

// --- Google OAuth 2.0 ---
router.get('/google', (req: Request, res: Response) => {
  const { clientId, redirectUri, isConfigured } = getOAuthConfig('google', req);
  const returnTo = typeof req.query.return_to === 'string' ? req.query.return_to : '/login';
  if (!isConfigured) {
    return redirectWithSsoError(
      res,
      returnTo,
      getRequestBaseUrl(req),
      'Google SSO is not configured on the server (set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in .env).'
    );
  }
  const state = Buffer.from(JSON.stringify({ returnTo, ts: Date.now() })).toString('base64url');
  const authUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  authUrl.searchParams.set('client_id', clientId);
  authUrl.searchParams.set('redirect_uri', redirectUri);
  authUrl.searchParams.set('response_type', 'code');
  authUrl.searchParams.set('scope', 'openid email profile');
  authUrl.searchParams.set('state', state);
  authUrl.searchParams.set('prompt', 'select_account');
  return res.redirect(authUrl.toString());
});

router.get('/google/callback', async (req: Request, res: Response) => {
  const returnUrl = parseOAuthState(req.query.state);
  const baseUrl = getRequestBaseUrl(req);

  try {
    const { code, error, error_description } = req.query;
    if (error) {
      return redirectWithSsoError(res, returnUrl, baseUrl, String(error_description || error));
    }
    if (!code || typeof code !== 'string') {
      return redirectWithSsoError(res, returnUrl, baseUrl, 'No authorization code returned from Google.');
    }

    const { clientId, clientSecret, redirectUri, isConfigured } = getOAuthConfig('google', req);
    if (!isConfigured) {
      return redirectWithSsoError(res, returnUrl, baseUrl, 'Google SSO credentials are not configured on the server.');
    }

    const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: redirectUri,
        grant_type: 'authorization_code',
      }).toString(),
    });
    const tokenData: any = await tokenRes.json();
    if (!tokenRes.ok || !tokenData.access_token) {
      return redirectWithSsoError(
        res,
        returnUrl,
        baseUrl,
        tokenData.error_description || tokenData.error || 'Failed to exchange token with Google.'
      );
    }

    const profileRes = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
      headers: { Authorization: `Bearer ${tokenData.access_token}` },
    });
    const profile: any = await profileRes.json();
    if (!profileRes.ok || !profile.email) {
      return redirectWithSsoError(res, returnUrl, baseUrl, 'Could not retrieve email address from your Google profile.');
    }

    return await completeSsoLogin(req, res, {
      provider: 'google',
      email: profile.email,
      displayName: profile.name || profile.given_name || profile.email,
      returnUrl,
      baseUrl,
    });
  } catch (err: any) {
    console.error('Google SSO callback exception:', err);
    return redirectWithSsoError(res, returnUrl, baseUrl, err.message || 'Google authentication error');
  }
});

// --- GitHub OAuth ---
router.get('/github', (req: Request, res: Response) => {
  const { clientId, redirectUri, isConfigured } = getOAuthConfig('github', req);
  const returnTo = typeof req.query.return_to === 'string' ? req.query.return_to : '/login';
  if (!isConfigured) {
    return redirectWithSsoError(
      res,
      returnTo,
      getRequestBaseUrl(req),
      'GitHub SSO is not configured on the server (set GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET in .env).'
    );
  }
  const state = Buffer.from(JSON.stringify({ returnTo, ts: Date.now() })).toString('base64url');
  const authUrl = new URL('https://github.com/login/oauth/authorize');
  authUrl.searchParams.set('client_id', clientId);
  authUrl.searchParams.set('redirect_uri', redirectUri);
  authUrl.searchParams.set('scope', 'read:user user:email');
  authUrl.searchParams.set('state', state);
  return res.redirect(authUrl.toString());
});

router.get('/github/callback', async (req: Request, res: Response) => {
  const returnUrl = parseOAuthState(req.query.state);
  const baseUrl = getRequestBaseUrl(req);

  try {
    const { code, error, error_description } = req.query;
    if (error) {
      return redirectWithSsoError(res, returnUrl, baseUrl, String(error_description || error));
    }
    if (!code || typeof code !== 'string') {
      return redirectWithSsoError(res, returnUrl, baseUrl, 'No authorization code returned from GitHub.');
    }

    const { clientId, clientSecret, redirectUri, isConfigured } = getOAuthConfig('github', req);
    if (!isConfigured) {
      return redirectWithSsoError(res, returnUrl, baseUrl, 'GitHub SSO credentials are not configured on the server.');
    }

    const tokenRes = await fetch('https://github.com/login/oauth/access_token', {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        code,
        redirect_uri: redirectUri,
      }).toString(),
    });
    const tokenData: any = await tokenRes.json();
    if (!tokenRes.ok || !tokenData.access_token) {
      return redirectWithSsoError(
        res,
        returnUrl,
        baseUrl,
        tokenData.error_description || tokenData.error || 'Failed to exchange token with GitHub.'
      );
    }

    const ghHeaders = {
      Authorization: `Bearer ${tokenData.access_token}`,
      Accept: 'application/vnd.github+json',
      'User-Agent': 'cloud-cost-intelligence',
    };

    const userRes = await fetch('https://api.github.com/user', { headers: ghHeaders });
    const ghUser: any = await userRes.json();
    let email: string | null = ghUser?.email || null;

    if (!email) {
      const emailsRes = await fetch('https://api.github.com/user/emails', { headers: ghHeaders });
      if (emailsRes.ok) {
        const emails: any[] = await emailsRes.json();
        const primary =
          emails.find((e) => e.primary && e.verified) ||
          emails.find((e) => e.verified) ||
          emails[0];
        email = primary?.email || null;
      }
    }

    if (!email) {
      return redirectWithSsoError(res, returnUrl, baseUrl, 'Could not retrieve a verified email from your GitHub account.');
    }

    return await completeSsoLogin(req, res, {
      provider: 'github',
      email,
      displayName: ghUser?.name || ghUser?.login || email,
      returnUrl,
      baseUrl,
    });
  } catch (err: any) {
    console.error('GitHub SSO callback exception:', err);
    return redirectWithSsoError(res, returnUrl, baseUrl, err.message || 'GitHub authentication error');
  }
});

router.post('/logout', (req: Request, res: Response) => {
  clearSessionCookie(res, req);
  return res.json({ success: true });
});

router.get('/me', requireAuth, (req: Request, res: Response) => {
  return res.json({ user: req.user });
});

export default router;
