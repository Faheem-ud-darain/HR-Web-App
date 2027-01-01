import { timeoutSignal } from '@/lib/fetchRetry';
import { adminUpsertByField } from '@/lib/pbAdmin';
import { verifyGoogleLinkState } from '@/lib/serverAuth';
import { popupResponse } from '@/lib/googlePopup';

const GOOGLE_INTEGRATION_COLLECTION = 'hr_google_integrations';

export const runtime = 'edge';
export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const code = searchParams.get('code');
  const stateRaw = searchParams.get('state');
  const error = searchParams.get('error');

  if (error || !code || !stateRaw) {
    return popupResponse({ type: 'GOOGLE_AUTH_ERROR', error: error || 'Missing code or state' });
  }

  // Who this link is for comes ONLY from the signed state the portal issued to the signed-in person. A plain {"email": ...} (what this used to
  // accept) lets anyone link their own Google account to somebody else's profile.
  const linkEmail = await verifyGoogleLinkState(stateRaw);
  if (!linkEmail) {
    return popupResponse({ type: 'GOOGLE_AUTH_ERROR', error: 'This link request is not valid or has expired. Please start again from your profile page.' });
  }

  const clientId = process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID || '';
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET || '';
  const redirectUri = `${new URL(request.url).origin}/api/auth/google/callback`;

  try {
    // 1. Exchange auth code for tokens
    const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      signal: timeoutSignal(15000),
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: redirectUri,
        grant_type: 'authorization_code',
      }),
    });

    const tokenData = await tokenRes.json();
    if (!tokenRes.ok) {
      throw new Error(tokenData.error_description || 'Token exchange failed');
    }

    // 2. Fetch user profile from Google
    const userRes = await fetch('https://www.googleapis.com/oauth2/v2/userinfo', {
      headers: { Authorization: `Bearer ${tokenData.access_token}` },
      signal: timeoutSignal(15000),
    });
    const userData = await userRes.json();

    const targetEmail = linkEmail;

    // 3. Store Google integration overlay payload server side in PocketBase KV
    const kvValue = {
      connectedEmail: userData.email,
      connectedAt: new Date().toISOString(),
      tokens: {
        accessToken: tokenData.access_token,
        refreshToken: tokenData.refresh_token,
        expiresAt: Date.now() + tokenData.expires_in * 1000,
      },
      syncCalendar: true,
      useFor2FA: true,
      useForPasswordReset: true,
    };

    // Save via the server-only PocketBase admin (superuser) connection —
    // this used to be a raw, unauthenticated fetch straight to
    // hr_delcargo_store's public REST endpoint, meaning anyone on the
    // internet could read (and overwrite) every employee's Google OAuth
    // access/refresh tokens by listing that collection directly. See plan
    // 012's hr_delcargo_store investigation notes for the full context —
    // this route was the single worst exposure found there. Plan 027 moved
    // this off hr_delcargo_store entirely, onto its own admin-only
    // hr_google_integrations collection (one row per email, not a shared
    // KV table anyone could enumerate).
    const emailKey = String(targetEmail).toLowerCase();
    // adminUpsertByField itself checks for an existing row and PATCHes it,
    // or POSTs a new one — no need to duplicate that check here.
    await adminUpsertByField(GOOGLE_INTEGRATION_COLLECTION, 'email', emailKey, kvValue);

    return popupResponse({ type: 'GOOGLE_AUTH_SUCCESS', email: String(userData.email || '') });
  } catch (err) {
    console.error('[google/callback] error:', err);
    return popupResponse({ type: 'GOOGLE_AUTH_ERROR', error: 'Could not link the Google account. Please try again.' });
  }
}
