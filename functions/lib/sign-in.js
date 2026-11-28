import { HttpError, email, required, rpc, sha256 } from './core.js';
import { databaseSchema } from './environment.js';
import { isBootstrapAdmin } from './admin-bootstrap.js';

export async function requestSignIn(env, input, waitUntil) {
  const address = email(input.email);
  const purpose = input.purpose || 'tickets';
  if (!['tickets', 'orders', 'transfer', 'admin'].includes(purpose))
    throw new HttpError(400, 'Invalid sign-in request');
  let tokenHash = null;
  if (purpose === 'transfer') {
    if (typeof input.transferToken !== 'string' || !/^[\da-f-]{72}$/.test(input.transferToken))
      throw new HttpError(400, 'Open a valid ticket transfer invitation to sign in');
    tokenHash = await sha256(input.transferToken);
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
  const eligible =
    (purpose === 'admin' && isBootstrapAdmin(env, address)) ||
    (await rpc(env, 'request_sign_in', {
      p_email: address,
      p_purpose: purpose,
      p_token_hash: tokenHash,
    }));
  if (eligible !== true) return;

  // Only request a code after database or bootstrap-list eligibility. Never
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
