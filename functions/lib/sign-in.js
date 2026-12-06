import { HttpError, email, required, rpc, sha256 } from './core.js';
import { databaseSchema } from './environment.js';

export async function requestSignIn(env, input, waitUntil) {
  const address = email(input.email);
  const purpose = input.purpose || 'tickets';
  if (!['tickets', 'orders', 'transfer', 'checkout', 'invite', 'managed'].includes(purpose))
    throw new HttpError(400, 'Invalid sign-in request');
  let tokenHash = null;
  if (purpose === 'transfer') {
    if (typeof input.transferToken !== 'string' || !/^[\da-f-]{72}$/.test(input.transferToken))
      throw new HttpError(400, 'Open a valid ticket transfer invitation to sign in');
    tokenHash = await sha256(input.transferToken);
  }
  if (purpose === 'invite') {
    if (typeof input.inviteToken !== 'string' || !/^[a-f0-9]{64}$/.test(input.inviteToken))
      throw new HttpError(404, 'Invitation is no longer valid', 'INVITE_INVALID');
    tokenHash = await sha256(input.inviteToken);
  }
  databaseSchema(env);
  const delivery = deliverCode(env, address, purpose, tokenHash).catch(() => {
    console.error('Sign-in code delivery unavailable');
  });
  // Keep both response content and timing independent of address eligibility.
  if (waitUntil) waitUntil(delivery);
  else await delivery;
  return { sent: true };
}

async function deliverCode(env, address, purpose, tokenHash) {
  if (
    env.APP_ENV === 'staging' &&
    ['checkout', 'invite', 'managed'].includes(purpose) &&
    !(env.STAGING_EMAIL_ALLOWLIST || '').split(',').some((v) => v.trim().toLowerCase() === address)
  )
    return;
  const eligible = await rpc(env, 'request_sign_in', {
    p_email: address,
    p_purpose: purpose,
    p_token_hash: tokenHash,
  });
  if (eligible !== true) return;

  // Only request a code after database eligibility. Never
  // return privileged credentials or an authenticated session from this route.
  const key = required(env, 'SUPABASE_SERVICE_ROLE_KEY');
  const response = await fetch(`${required(env, 'SUPABASE_URL')}/auth/v1/otp`, {
    method: 'POST',
    headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: address, create_user: true }),
  });
  if (!response.ok && response.status !== 429)
    console.error('Sign-in code provider returned HTTP', response.status);
}

export async function verifyTicketCode(env, input) {
  const address = email(input.email);
  const invalid = () =>
    new HttpError(
      400,
      'Request a new code or check the code in your email.',
      'VERIFICATION_INVALID',
    );
  if (
    !['checkout', 'invite', 'managed'].includes(input.purpose) ||
    typeof input.code !== 'string' ||
    !/^\d{6}$/.test(input.code)
  )
    throw invalid();
  if (
    input.purpose === 'invite' &&
    (typeof input.inviteToken !== 'string' || !/^[a-f0-9]{64}$/.test(input.inviteToken))
  )
    throw invalid();
  const generation = await rpc(env, 'ticket_verification_attempt', {
    p_email: address,
    p_purpose: input.purpose,
    p_hash: input.purpose === 'invite' ? await sha256(input.inviteToken) : null,
  });
  if (!generation) throw invalid();
  let response;
  try {
    response = await fetch(required(env, 'SUPABASE_URL') + '/auth/v1/verify', {
      method: 'POST',
      headers: {
        apikey: required(env, 'SUPABASE_SERVICE_ROLE_KEY'),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ email: address, token: input.code, type: 'email' }),
    });
  } catch {
    // The provider may be unreachable. Restore only this generation's reserved attempt.
  }
  const result = await response?.json().catch(() => null);
  if (!response?.ok || !result?.access_token || !result?.refresh_token) {
    if (
      response &&
      [400, 401, 403, 422].includes(response.status) &&
      (['otp_expired', 'invalid_credentials'].includes(result?.error_code || result?.code) ||
        /^(token has expired or is invalid|invalid otp)$/i.test(
          result?.msg || result?.message || '',
        ))
    )
      throw invalid();
    await rpc(env, 'release_ticket_verification_attempt', {
      p_email: address,
      p_generation: generation,
    });
    if (response?.status === 429)
      throw new HttpError(
        429,
        'Too many verification requests. Try again shortly.',
        'RATE_LIMITED',
      );
    throw new HttpError(503, 'Email verification is temporarily unavailable. Try again shortly.');
  }
  await rpc(env, 'end_ticket_verification', { p_email: address, p_generation: generation });
  return { access_token: result.access_token, refresh_token: result.refresh_token };
}
