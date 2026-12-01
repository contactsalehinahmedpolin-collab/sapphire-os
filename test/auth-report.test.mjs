import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  digestToken,
  hashPassword,
  verifyPassword,
} from '../src/auth.mjs';
import {
  deterministicSummary,
  reportCsv,
  reportRange,
} from '../src/reports.mjs';

test('password hashes are salted scrypt records and reject incorrect credentials', () => {
  const password = 'A strong test password 8472!';
  const first = hashPassword(password);
  const second = hashPassword(password);

  assert.match(first, /^scrypt\$[A-Za-z0-9_-]+\$[A-Za-z0-9_-]+$/);
  assert.notEqual(first, second);
  assert.equal(first.includes(password), false);
  assert.equal(verifyPassword(password, first), true);
  assert.equal(verifyPassword('wrong password', first), false);
  assert.equal(verifyPassword(password, 'malformed'), false);
});

test('session token digests are deterministic SHA-256 hex values', () => {
  const digest = digestToken('session-token-8472');
  assert.match(digest, /^[a-f0-9]{64}$/);
  assert.equal(digest, digestToken('session-token-8472'));
  assert.notEqual(digest, digestToken('session-token-8473'));
});

test('report ranges use UTC date boundaries for daily, Monday-based weekly, and monthly periods', () => {
  assert.deepEqual(reportRange('daily', '2024-02-29'), {
    start: '2024-02-29',
    end: '2024-02-29',
  });
  assert.deepEqual(reportRange('weekly', '2026-07-22'), {
    start: '2026-07-20',
    end: '2026-07-26',
  });
  assert.deepEqual(reportRange('monthly', '2024-02-14'), {
    start: '2024-02-01',
    end: '2024-02-29',
  });
  assert.throws(() => reportRange('quarterly', '2026-07-20'), /Unsupported report period/);
  assert.throws(() => reportRange('daily', '20-07-2026'), /Invalid report anchor date/);
});

test('deterministic summaries and CSV exports are stable offline representations', () => {
  const metrics = {
    period: { start: '2026-07-20', end: '2026-07-20' },
    tasks: {
      total: 4,
      completed: 2,
      active: 1,
      blocked: 1,
      overdue: 1,
      createdDuringPeriod: 2,
      completedDuringPeriod: 1,
      completionRate: 50,
    },
    activityCount: 3,
    dailyUpdates: 2,
    dailyUpdateContributors: 2,
    departments: [{ name: 'Engineering, Product', total: 4, completed: 2, blocked: 1, overdue: 1 }],
    contributors: [],
    blockers: [{ title: 'Blocked "launch"', ownerName: 'Rayhan' }],
    projectsAtRisk: [{ name: 'Sapphire OS' }],
  };
  const summary = deterministicSummary('daily', metrics);
  assert.match(summary, /1 task completed and 2 created/);
  assert.match(summary, /Sapphire OS is at risk/);
  assert.match(summary, /Blocked "launch" \(Rayhan\)/);

  const csv = reportCsv({
    title: 'Daily test',
    periodStart: '2026-07-20',
    periodEnd: '2026-07-20',
    source: 'deterministic',
    summary,
    metrics,
  });
  assert.match(csv, /"Engineering, Product"/);
  assert.match(csv, /Blocked ""launch""/);
  assert.match(csv, /\r\n/);
});
