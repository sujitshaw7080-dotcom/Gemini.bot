async function createRound(gameType = 'COLOR', durationSec = null) {
  await ensureSchema();
  const cfg = await getConfig();
  const now = new Date();
  const durSec = Number(durationSec) || Number(cfg && cfg.round_duration_sec) || 60;
  const betSec = Math.max(10, Math.floor(durSec * 0.85));
  const duration = durSec * 1000;
  const betting = betSec * 1000;

  const opensAt = now;
  const locksAt = new Date(now.getTime() + betting);
  const settlesAt = new Date(now.getTime() + duration);

  const seed = randomSeed();
  const seedHash = sha256(seed);

  // FIXED: Generates a unique ID using a random suffix to prevent UNIQUE constraint crashes
  const uniqueSuffix = Math.random().toString(36).slice(2, 6).toUpperCase();
  const periodId = periodIdFromDate(now) + '-' + gameType.charAt(0) + durSec + '-' + uniqueSuffix;

  const id = generateId();
  const numberSet = safeJsonParse(cfg.number_set, ['0','1','2','3','4','5','6','7','8','9']);
  const totalPerNumber = {};
  numberSet.forEach((n) => { totalPerNumber[n] = 0; });

  await db.run(
    `INSERT INTO rounds (
      id, period_id, game_type, status, opens_at, locks_at, settles_at,
      total_red, total_green, total_violet, total_big, total_small, total_per_number, seed_hash, duration_sec
    ) VALUES (?, ?, ?, 'OPEN', ?, ?, ?, 0, 0, 0, 0, 0, ?, ?, ?)`,
    [
      id, periodId, gameType,
      opensAt.toISOString(), locksAt.toISOString(), settlesAt.toISOString(),
      JSON.stringify(totalPerNumber), seedHash, durSec
    ]
  );

  return { id, periodId, gameType, opensAt, locksAt, settlesAt, seedHash, seed, durationSec: durSec };
}
