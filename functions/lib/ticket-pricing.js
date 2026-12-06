import { HttpError } from './core.js';
export function checkTicketTotal(amount, recoveryCode) {
  if (!Number.isSafeInteger(amount) || amount < 0)
    throw new HttpError(503, 'Unable to verify ticket total.');
  if (amount > 0 && amount < 50)
    throw new HttpError(
      409,
      'A paid ticket order must total at least ¥50. Change the selection or discount.',
      recoveryCode,
    );
}
