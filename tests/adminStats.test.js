process.env.ENCRYPTION_KEY ||= '0'.repeat(64);

const assert = require('node:assert/strict');
const test = require('node:test');
const User = require('../src/models/User');
const Room = require('../src/models/Room');
const Message = require('../src/models/Message');
const Post = require('../src/models/Post');
const PostComment = require('../src/models/PostComment');
const Report = require('../src/models/Report');
const PostReport = require('../src/models/PostReport');
const { getStats, listPublicRooms, chuanSoNgay, cacNgay, dayDu } = require('../src/services/admin.service');

test('chuanSoNgay chỉ nhận 7/30/90, còn lại về 30', () => {
  assert.equal(chuanSoNgay('7'), 7);
  assert.equal(chuanSoNgay(90), 90);
  assert.equal(chuanSoNgay('365'), 30);
  assert.equal(chuanSoNgay(undefined), 30);
  assert.equal(chuanSoNgay('abc'), 30);
});

test('cacNgay theo giờ Việt Nam, kết thúc ở hôm nay', () => {
  // 2026-11-29 18:30 UTC = 2026-11-30 01:30 giờ VN → hôm nay là 30/11
  const keys = cacNgay(3, new Date('2026-11-29T18:30:00Z'));
  assert.deepEqual(keys, ['2026-11-28', '2026-11-29', '2026-11-30']);
});

test('dayDu lấp ngày trống bằng 0, giữ đúng thứ tự', () => {
  const series = dayDu(['2026-11-01', '2026-11-02', '2026-11-03'], [{ _id: '2026-11-03', count: 4 }, { _id: '2026-11-01', count: 2 }]);
  assert.deepEqual(series, [{ ngay: '2026-11-01', so: 2 }, { ngay: '2026-11-02', so: 0 }, { ngay: '2026-11-03', so: 4 }]);
});

test('getStats cộng đúng tổng, hôm nay, báo cáo chờ và chỉ lấy phòng nhóm cho top', async (t) => {
  const now = new Date('2026-11-29T05:00:00Z');
  const pipelines = [];
  t.mock.method(User, 'aggregate', async () => [{ _id: '2026-11-28', count: 3 }]);
  t.mock.method(Post, 'aggregate', async () => [{ _id: '2026-11-29', count: 5 }]);
  t.mock.method(Message, 'aggregate', async (pipeline) => {
    pipelines.push(pipeline);
    return pipeline.some(stage => stage.$lookup)
      ? [{ _id: 'r1', count: 9, name: 'Nhóm A', isPrivate: false, memberCount: 4 }]
      : [{ _id: '2026-11-27', count: 10 }, { _id: '2026-11-29', count: 7 }];
  });
  t.mock.method(User, 'countDocuments', async (filter) => (filter?.lastSeen ? 2 : 50));
  t.mock.method(Room, 'countDocuments', async (filter) => (filter.isDM ? 6 : filter.isPrivate === false ? 3 : 8));
  t.mock.method(PostComment, 'countDocuments', async () => 11);
  t.mock.method(Report, 'countDocuments', async () => 1);
  t.mock.method(PostReport, 'countDocuments', async () => 2);

  const kq = await getStats({ days: '30' }, now);

  assert.equal(kq.days, 30);
  assert.equal(kq.series.users.length, 30);
  assert.equal(kq.messageDays, 7);
  assert.equal(kq.series.messages.length, 7); // tin nhắn luôn 7 ngày dù chọn 30
  assert.equal(kq.series.messages.at(-1).ngay, '2026-11-29');
  assert.deepEqual(kq.totals, {
    users: 50, newUsers: 3, active24h: 2, groupRooms: 8, publicRooms: 3, dmRooms: 6,
    messages: 17, messagesToday: 7, posts: 5, comments: 11, pendingReports: 3,
  });
  assert.deepEqual(kq.topRooms, [{ _id: 'r1', name: 'Nhóm A', isPrivate: false, memberCount: 4, messages: 9 }]);
  // tin nhắn hệ thống không tính, top phòng bỏ phòng 1-1
  assert.ok(pipelines.every(p => p[0].$match.type.$ne === 'system'));
  assert.ok(pipelines.some(p => p.some(stage => stage.$match?.['room.isDM'] === false)));
});

test('listPublicRooms chỉ lấy phòng nhóm công khai và thoát ký tự regex', async (t) => {
  let filterFind;
  const chain = {
    select() { return this; }, populate() { return this; }, sort() { return this; },
    skip() { return this; }, limit() { return this; },
    lean: async () => [{ _id: 'r1', name: 'A.B', members: [{ _id: 'u1' }, { _id: 'u2' }], admins: ['u1'], pendingRequests: [], lastMessage: null, createdAt: new Date() }],
  };
  t.mock.method(Room, 'find', (filter) => { filterFind = filter; return chain; });
  t.mock.method(Room, 'countDocuments', async () => 1);

  const kq = await listPublicRooms({ q: ' A.B ', page: 1 });

  assert.equal(filterFind.isDM, false);
  assert.equal(filterFind.isPrivate, false);
  assert.equal(filterFind.name.$regex, 'A\\.B');
  assert.equal(kq.rooms[0].memberCount, 2);
  assert.equal(kq.rooms[0].adminCount, 1);
  assert.equal(kq.total, 1);
});
