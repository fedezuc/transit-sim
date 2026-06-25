// Europe/Berlin <-> UTC helpers. The picker is in Berlin wall-clock time; the API
// speaks UTC instants. We derive Berlin's offset (which flips at DST) via Intl so
// winter (+01) and summer (+02) windows both resolve correctly.
const TZ = 'Europe/Berlin';

const fmtParts = new Intl.DateTimeFormat('en-US', {
  timeZone: TZ, hour12: false,
  year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit',
});

// Minutes Berlin is ahead of UTC at the given instant.
function offsetMinutes(date) {
  const p = fmtParts.formatToParts(date).reduce((a, x) => ((a[x.type] = x.value), a), {});
  const asUTC = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  return (asUTC - date.getTime()) / 60000;
}

// Berlin wall time (Y, M[1-12], D, h, m) -> UTC Date.
export function berlinToUTC(y, mo, d, h, mi) {
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  let off = offsetMinutes(new Date(guess));
  let utc = guess - off * 60000;
  off = offsetMinutes(new Date(utc)); // re-check across a possible DST boundary
  return new Date(guess - off * 60000);
}

const fmtClock = new Intl.DateTimeFormat('en-GB', {
  timeZone: TZ, hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit',
});
const fmtHM = new Intl.DateTimeFormat('en-GB', {
  timeZone: TZ, hour12: false, hour: '2-digit', minute: '2-digit',
});
const fmtDate = new Intl.DateTimeFormat('en-GB', {
  timeZone: TZ, weekday: 'short', day: '2-digit', month: 'short', year: 'numeric',
});

export function fmtBerlinClock(epochSec) {
  return fmtClock.format(new Date(epochSec * 1000));
}
export function fmtBerlinHM(epochSec) {
  return fmtHM.format(new Date(epochSec * 1000));
}
export function fmtBerlinDate(epochSec) {
  return fmtDate.format(new Date(epochSec * 1000));
}
