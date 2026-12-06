// Anchor the countdown to the reservation timestamp returned by the database.
export function reservationClock(serverTime = Date.now(), readElapsed = () => performance.now()) {
  const started = readElapsed();
  return { now: () => serverTime + readElapsed() - started };
}
