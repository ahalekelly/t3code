/**
 * When a spent Azure Speech key's quota refills. Azure's free tier answers 403 once its monthly
 * quota is spent and says in `Retry-After` how many seconds until it refills. Without the header,
 * this waits for the next 2nd at midnight UTC, a day past the month's start in any time zone, so
 * an early retry can't find the quota still spent and skip a whole month.
 */
export function azureQuotaRefill(retryAfter: string | undefined, now: Date): number {
  const seconds = Number(retryAfter);
  if (retryAfter !== undefined && Number.isFinite(seconds)) return now.getTime() + seconds * 1000;
  const thisMonth = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 2);
  return thisMonth > now.getTime()
    ? thisMonth
    : Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 2);
}
