import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { USE_MOCK_SERVICES } from '@/config/api';
import { rejectInvalidCsrf } from '@/lib/auth/csrf-server';
import { getClearSessionCookieOptions, SESSION_COOKIE_NAME } from '@/lib/auth/cookies';

async function resolveSessionToken(request: Request): Promise<string | undefined> {
  const cookieStore = await cookies();
  const cookieToken = cookieStore.get(SESSION_COOKIE_NAME)?.value?.trim();
  if (cookieToken) {
    return cookieToken;
  }

  const authHeader = request.headers.get('authorization');
  if (authHeader?.startsWith('Bearer ')) {
    const bearer = authHeader.slice('Bearer '.length).trim();
    return bearer || undefined;
  }

  return undefined;
}

async function revokeServerSession(request: Request, sessionToken: string): Promise<void> {
  if (USE_MOCK_SERVICES) {
    return;
  }

  const mode = process.env.WILMS_API_MODE?.trim().toLowerCase();
  const upstream = process.env.WILMS_API_UPSTREAM?.trim().replace(/\/$/, '');

  if ((mode === 'proxy' || (!mode && upstream)) && upstream) {
    await fetch(`${upstream}/auth/logout`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${sessionToken}`,
      },
      cache: 'no-store',
    });
    return;
  }

  const { handleWilmsFetchRequest } = await import('@wilms/domain');
  const forwarded = new Request(request.url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${sessionToken}`,
    },
  });
  await handleWilmsFetchRequest(forwarded, { expressPath: '/auth/logout' });
}

export async function POST(request: Request) {
  const csrfFailure = await rejectInvalidCsrf(request);
  if (csrfFailure) {
    return csrfFailure;
  }

  const sessionToken = await resolveSessionToken(request);
  if (sessionToken) {
    try {
      await revokeServerSession(request, sessionToken);
    } catch {
      // Always clear the client cookie even if the token was already expired/revoked.
    }
  }

  const response = NextResponse.json({ success: true });
  response.cookies.set(SESSION_COOKIE_NAME, '', getClearSessionCookieOptions());
  return response;
}
