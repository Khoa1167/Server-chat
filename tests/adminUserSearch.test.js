process.env.ENCRYPTION_KEY ||= '0'.repeat(64);

const assert = require('node:assert/strict');
const test = require('node:test');
const { buildUserSearchFilter } = require('../src/services/admin.service');
const { hashBlindIndexAllKeys } = require('../src/utils/crypto');

test('tìm người dùng: rỗng thì không lọc, userId khớp chính xác kể cả khi dán link hồ sơ', () => {
  assert.deepEqual(buildUserSearchFilter(undefined), {});
  assert.deepEqual(buildUserSearchFilter('   '), {});
  const id = '6b2013aea8af98fb7b935077';
  assert.deepEqual(buildUserSearchFilter(id), { _id: id });
  assert.deepEqual(buildUserSearchFilter(`https://app.test/?add-friend=${id}`), { _id: id });
});

test('tìm người dùng: email đầy đủ tra qua blind index, không phân biệt hoa thường', () => {
  assert.deepEqual(buildUserSearchFilter(' Demo05@Example.test '), { emailHash: { $in: hashBlindIndexAllKeys('demo05@example.test') } });
});

test('tìm người dùng: chuỗi thường khớp một phần nickname hoặc username, ký tự regex được thoát', () => {
  const pattern = { $regex: 'demo_05', $options: 'i' };
  assert.deepEqual(buildUserSearchFilter('demo_05'), { $or: [{ nickname: pattern }, { username: pattern }] });
  assert.equal(buildUserSearchFilter('a.*b').$or[0].nickname.$regex, 'a\\.\\*b');
  assert.equal(buildUserSearchFilter('demo@').$or.length, 2);
});
