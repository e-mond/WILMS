import { NextResponse } from 'next/server';
import { loginSchema } from '@/features/authentication/login.schema';
import { authenticateCredentials } from '@/lib/auth/authenticate';
import { rejectInvalidCsrf, setCsrfCookie } from '@/lib/auth/csrf-server';
import { getSessionCookieOptions, SESSION_COOKIE_NAME } from '@/lib/auth/cookies';
import { toAuthSession } from '@/lib/auth/session';

export async function POST(request: Request) {
  const csrfFailure = await rejectInvalidCsrf(request);
  if (csrfFailure) {
    return csrfFailure;
  }

  let body: unknown;

  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ message: 'Invalid request body.' }, { status: 422 });
  }

  const parsed = loginSchema.safeParse(body);

  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0]?.message ?? 'Please check your login details.';
    return NextResponse.json({ message: firstIssue }, { status: 422 });
  }

  const authResult = await authenticateCredentials(parsed.data);

  if (!authResult) {
    return NextResponse.json({ message: 'Invalid email or password.' }, { status: 401 });
  }

  if (authResult.type === 'otp_required') {
    return NextResponse.json({
      requiresOtp: true,
      challengeId: authResult.challengeId,
      message: authResult.message,
    });
  }

  const session = toAuthSession(authResult.session);
  const response = NextResponse.json({
    user: session.user,
    expiresAt: session.expiresAt,
    mustCompleteOnboarding: authResult.mustCompleteOnboarding ?? false,
  });

  response.cookies.set(
    SESSION_COOKIE_NAME,
    authResult.sessionToken,
    getSessionCookieOptions(),
  );
  setCsrfCookie(response);

  return response;
}
