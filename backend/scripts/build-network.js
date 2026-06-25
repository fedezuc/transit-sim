// Precompute the simplified base-network cache so the first /api/network request
// is instant. Safe to run repeatedly; overwrites backend/cache/network.json.gz.
import { assertDataRoot } from '../src/config.js';
import { buildNetwork } from '../src/network.js';

assertDataRoot();
const t = Date.now();
const gz = await buildNetwork();
console.log(`built network cache: ${(gz.length / 1e6).toFixed(2)} MB gz in ${Date.now() - t}ms`);
process.exit(0);
