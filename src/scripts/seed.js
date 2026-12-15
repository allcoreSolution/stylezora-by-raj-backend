import fs from 'fs';
import { buildSeedDatabase } from '../data/seedData.js';

const FILE = new URL('../../data.json', import.meta.url);
const isReset = process.argv.includes('--reset');

const seedData = buildSeedDatabase();

if (isReset || !fs.existsSync(FILE)) {
  fs.writeFileSync(FILE, JSON.stringify(seedData, null, 2));
  console.log(isReset ? 'Reset and seeded backend/data.json' : 'Created and seeded backend/data.json');
} else {
  const existing = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  let updated = false;
  for (const [key, val] of Object.entries(seedData)) {
    if (existing[key] === undefined || (Array.isArray(val) && Array.isArray(existing[key]) && existing[key].length === 0 && val.length > 0)) {
      existing[key] = val;
      updated = true;
    }
  }
  fs.writeFileSync(FILE, JSON.stringify(existing, null, 2));
  console.log(updated ? 'Backfilled missing seed collections in backend/data.json' : 'backend/data.json already seeded');
}
