// Small time helpers. The data is TIMESTAMP WITH TIME ZONE (UTC under the hood);
// we accept ISO instants on the wire and let DuckDB do the zone math.

// Validate + normalise an ISO instant to a DuckDB TIMESTAMPTZ literal body.
export function isoToLiteral(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) throw new Error(`bad timestamp: ${iso}`);
  return d.toISOString(); // always UTC 'Z'; DuckDB parses this as an instant
}

export function epochSec(iso) {
  return Math.floor(new Date(iso).getTime() / 1000);
}

// The set of YYYY-MM partitions a window can touch. CRITICAL: the `service_ym`
// and `ym` partitions are bucketed by the Berlin-LOCAL service/planned date, not
// UTC — a run active just after Berlin midnight near a month end lives in next
// month's partition even though the UTC instant is still in the old month. So we
// derive the month set in Europe/Berlin. A run active at t0 started no earlier
// than ~a day before, and its in-progress leg can end a few hours after t1, so we
// span the Berlin months of [t0-24h, t1+6h] and fill any gap between them.
const _ymFmt = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/Berlin',
  year: 'numeric',
  month: '2-digit',
});
function berlinYM(date) {
  return _ymFmt.format(date).slice(0, 7); // 'YYYY-MM'
}

export function monthsForWindow(t0Iso, t1Iso) {
  const start = new Date(new Date(t0Iso).getTime() - 24 * 3600 * 1000);
  const end = new Date(new Date(t1Iso).getTime() + 6 * 3600 * 1000);
  const endYM = berlinYM(end);
  let [y, m] = berlinYM(start).split('-').map(Number);
  const months = [];
  for (let guard = 0; guard < 60; guard++) {
    const ym = `${y}-${String(m).padStart(2, '0')}`;
    months.push(ym);
    if (ym === endYM) break;
    if (++m > 12) {
      m = 1;
      y++;
    }
  }
  return months;
}
