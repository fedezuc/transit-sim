// Backend client. In dev, API_BASE is empty so requests go to relative /api and
// the Vite proxy forwards them to localhost:8000. In a Pages build, set
// VITE_API_BASE to the hosted backend's origin (e.g. https://sim-api.example.com).
const API_BASE = (import.meta.env.VITE_API_BASE || '').replace(/\/$/, '');

export async function fetchWindow(fromISO, toISO, types, signal) {
  const params = new URLSearchParams({ from: fromISO, to: toISO });
  if (types && types.length) params.set('types', types.join(','));
  const res = await fetch(`${API_BASE}/api/window?${params}`, { signal });
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `HTTP ${res.status}`);
  return res.json();
}

// Lightweight liveness ping — keeps a scale-to-zero backend warm during an active
// session so loads stay fast. Best-effort: failures are ignored by the caller.
export async function pingHealth() {
  await fetch(`${API_BASE}/api/health`, { cache: 'no-store' });
}

export async function fetchNetwork() {
  const res = await fetch(`${API_BASE}/api/network`);
  if (!res.ok) throw new Error(`network HTTP ${res.status}`);
  return res.json();
}

export async function fetchStations() {
  const res = await fetch(`${API_BASE}/api/stations`);
  if (!res.ok) throw new Error(`stations HTTP ${res.status}`);
  return res.json();
}

export async function fetchRun(trafficType, runId, win) {
  let url = `${API_BASE}/api/run/${encodeURIComponent(trafficType)}/${encodeURIComponent(runId)}`;
  if (win && win.from && win.to) {
    url += `?from=${encodeURIComponent(win.from)}&to=${encodeURIComponent(win.to)}`;
  }
  const res = await fetch(url);
  if (!res.ok) throw new Error(`run HTTP ${res.status}`);
  return res.json();
}
