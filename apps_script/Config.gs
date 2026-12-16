/**
 * All tunable settings live here.
 * After changing POLL_INTERVAL_MINUTES, run `setup` again to recreate the trigger.
 */
const CONFIG = {
  BASE_URL: 'https://rf4game.com',
  CATEGORY: 'records',
  // Region used by the single-page debug helper `testFetch`.
  REGION: 'GL',
  // Regions collected on every poll. Remove entries to collect fewer.
  REGIONS: ['GL', 'RU', 'DE', 'US', 'FR', 'CN', 'PL', 'KR', 'JP', 'EN', 'ID'],
  // GL keeps using the `records` tab of this spreadsheet. Every other region gets
  // its own spreadsheet named "<prefix> <REGION>" (a spreadsheet caps at 10M cells).
  REGION_SPREADSHEET_PREFIX: 'RF4 Weekly Records',

  // Apps Script only accepts 1, 5, 10, 15 or 30 for minute-based triggers.
  POLL_INTERVAL_MINUTES: 10,

  // Weeks of records kept per region, counting the current week; older weeks (and
  // runs rows older than that span) are deleted daily by pruneOldWeeks at PRUNE_HOUR.
  // Must be >= 2: poll reads the previous week to skip stale rows after the reset.
  RETENTION_WEEKS: 4,
  PRUNE_HOUR: 4,

  // Weekly board resets every Monday 03:00 at GMT+8.
  TIMEZONE: 'Asia/Taipei',
  RESET_UTC_OFFSET_HOURS: 8,
  RESET_WEEKDAY: 1, // 0 = Sunday, 1 = Monday
  RESET_HOUR: 3,

  USER_AGENT:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
    '(KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
  // The challenge page sets cookies via a 1s setTimeout; the server rejects
  // the answer if it arrives sooner than that.
  CHALLENGE_WAIT_MS: 1200,
  MAX_ATTEMPTS: 3,
  // Parallel fetch rounds; each round retries redirected regions with a larger hash pool.
  // Rounds take ~1s each; a session reset (see FRUITLESS_ROUNDS_BEFORE_RESET) uses some up.
  MAX_FETCH_ROUNDS: 8,

  SHEETS: {
    RECORDS: 'records',
    RUNS: 'runs',
    TEST: 'test_GL',
  },
};
