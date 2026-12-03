process.env.ENCRYPTION_KEY ||= '0'.repeat(64);
process.env.REPORT_ENCRYPTION_KEY ||= '1'.repeat(64);

const assert = require('node:assert/strict');
const test = require('node:test');
const Report = require('../src/models/Report');
const User = require('../src/models/User');
const { resolveReport } = require('../src/services/report.service');

const REPORT = 'cccccccccccccccccccccccc';
const REPORTER = 'dddddddddddddddddddddddd';
const DAY = 24 * 60 * 60 * 1000;

const mockReporter = (t, score) => {
  const reporter = { reportTrustScore: score, saves: 0, async save() { this.saves += 1; } };
  t.mock.method(User, 'findById', async () => reporter);
  return reporter;
};

test('dismissing a pending report deducts trust once and sets a 30-day TTL', async (t) => {
  const reporter = mockReporter(t, 100);
  t.mock.method(Report, 'findOneAndUpdate', async (filter, update) => {
    assert.deepEqual(filter, { _id: REPORT, status: 'pending' });
    assert.equal(update.status, 'dismissed');
    assert.ok(Math.abs(update.expiresAt.getTime() - Date.now() - 30 * DAY) < 5000);
    return { _id: REPORT, reporter: REPORTER, status: 'dismissed' };
  });

  const report = await resolveReport(REPORT, 'dismissed');

  assert.equal(report.status, 'dismissed');
  assert.equal(reporter.reportTrustScore, 90);
  assert.equal(reporter.saves, 1);
});

test('already resolved report returns 409 and leaves trust score untouched', async (t) => {
  const reporter = mockReporter(t, 100);
  t.mock.method(Report, 'findOneAndUpdate', async () => null);
  t.mock.method(Report, 'exists', async () => ({ _id: REPORT }));

  await assert.rejects(resolveReport(REPORT, 'dismissed'), { statusCode: 409 });
  assert.equal(reporter.saves, 0);
  assert.equal(User.findById.mock.callCount(), 0);
});

test('unknown report returns 404', async (t) => {
  t.mock.method(Report, 'findOneAndUpdate', async () => null);
  t.mock.method(Report, 'exists', async () => null);

  await assert.rejects(resolveReport(REPORT, 'reviewed'), { statusCode: 404 });
});

test('malformed report id returns 404 without querying the database', async (t) => {
  const findOneAndUpdate = t.mock.method(Report, 'findOneAndUpdate', async () => null);

  await assert.rejects(resolveReport('not-an-id', 'reviewed'), { statusCode: 404 });
  assert.equal(findOneAndUpdate.mock.callCount(), 0);
});

test('concurrent resolutions adjust trust score only once', async (t) => {
  const reporter = mockReporter(t, 100);
  let claimed = false;
  t.mock.method(Report, 'findOneAndUpdate', async () => {
    if (claimed) return null;
    claimed = true;
    return { _id: REPORT, reporter: REPORTER, status: 'dismissed' };
  });
  t.mock.method(Report, 'exists', async () => ({ _id: REPORT }));

  const results = await Promise.allSettled([
    resolveReport(REPORT, 'dismissed'),
    resolveReport(REPORT, 'dismissed'),
  ]);

  assert.deepEqual(results.map(r => r.status).sort(), ['fulfilled', 'rejected']);
  assert.equal(results.find(r => r.status === 'rejected').reason.statusCode, 409);
  assert.equal(reporter.reportTrustScore, 90);
  assert.equal(reporter.saves, 1);
});
