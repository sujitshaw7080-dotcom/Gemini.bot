const crypto = require('crypto');
const { v4: uuidv4 } = require('uuid');

function generateId() {
  return uuidv4();
}

function nowISO() {
  return new Date().toISOString();
}

function periodIdFromDate(date = new Date()) {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  const h = String(date.getUTCHours()).padStart(2, '0');
  const min = String(date.getUTCMinutes()).padStart(2, '0');
  return `${y}${m}${d}-${h}${min}`;
}

function sha256(input) {
  return crypto.createHash('sha256').update(String(input)).digest('hex');
}

function constantTimeEqual(a, b) {
  const bufA = Buffer.from(String(a));
  const bufB = Buffer.from(String(b));
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function randomSeed() {
  return crypto.randomBytes(32).toString('hex');
}

function seededRandom(seed) {
  // Simple deterministic PRNG from seed string
  let h = 0;
  for (let i = 0; i < seed.length; i++) {
    h = Math.imul(31, h) + seed.charCodeAt(i) | 0;
  }
  return () => {
    h = Math.imul(h ^ (h >>> 16), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
  };
}

function safeJsonParse(str, fallback = null) {
  try {
    return JSON.parse(str);
  } catch {
    return fallback;
  }
}

module.exports = {
  generateId,
  nowISO,
  periodIdFromDate,
  sha256,
  constantTimeEqual,
  randomSeed,
  seededRandom,
  safeJsonParse
};
