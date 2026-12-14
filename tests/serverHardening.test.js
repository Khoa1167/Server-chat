process.env.JWT_SECRET ||= 'test-only-placeholder-jwt-secret';
process.env.ENCRYPTION_KEY ||= '0'.repeat(64);

const assert = require('node:assert/strict');
const test = require('node:test');
const User = require('../src/models/User');
const DeviceMailbox = require('../src/models/DeviceMailbox');
const authService = require('../src/services/auth.service');
const { pullMailbox, acknowledgeMailbox } = require('../src/services/deviceMailbox.service');
const { getRoomMessages } = require('../src/services/rooms.service');
const { encryptPII, decryptPII } = require('../src/utils/crypto');

const JWK = JSON.stringify({ kty: 'RSA', n: 'abc', e: 'AQAB' });
const SIGNING_JWK = JSON.stringify({ kty: 'EC', crv: 'P-256', x: 'x', y: 'y' });

test('không đăng ký được deviceId đang thuộc tài khoản khác', async (t) => {
  t.mock.method(User, 'exists', async () => ({ _id: 'other-user' }));
  await assert.rejects(
    authService.registerOrRenewDevice({ _id: 'u1', devices: [] }, { deviceId: 'dev_victim_device_1', publicKey: JWK, signingPublicKey: SIGNING_JWK, currentPassword: 'x' }),
    { statusCode: 409 },
  );
});

test('deviceId sai định dạng bị từ chối trước khi chạm DB', async (t) => {
  const exists = t.mock.method(User, 'exists', async () => null);
  for (const deviceId of [{ $ne: 1 }, 'short', 'has space in id']) {
    await assert.rejects(
      authService.registerOrRenewDevice({ _id: 'u1', devices: [] }, { deviceId, publicKey: JWK, signingPublicKey: SIGNING_JWK, currentPassword: 'x' }),
      { statusCode: 400 },
    );
  }
  assert.equal(exists.mock.calls.length, 0);
});

test('mailbox chỉ đọc và xóa bản ghi của đúng (user, thiết bị)', async (t) => {
  const socket = { data: { user: { _id: 'u1' }, deviceId: 'dev_shared_id_123' } };
  const find = t.mock.method(DeviceMailbox, 'find', () => ({ sort: () => ({ limit: () => ({ lean: async () => [] }) }) }));
  const del = t.mock.method(DeviceMailbox, 'deleteOne', async () => {});

  await pullMailbox(socket, {});
  await acknowledgeMailbox(socket, '507f1f77bcf86cd799439011');
  await acknowledgeMailbox(socket, { $ne: null });

  assert.equal(find.mock.calls[0].arguments[0].recipientUser, 'u1');
  assert.equal(find.mock.calls[0].arguments[0].recipientDeviceId, 'dev_shared_id_123');
  assert.equal(del.mock.calls.length, 1);
  assert.equal(del.mock.calls[0].arguments[0].recipientUser, 'u1');
});

test('lịch sử tin nhắn từ chối limit/before không hợp lệ', async () => {
  for (const params of [{ limit: 0 }, { limit: 1000000 }, { limit: 'abc' }, { limit: 30, before: 'not-a-date' }]) {
    await assert.rejects(getRoomMessages('507f1f77bcf86cd799439011', 'u1', params), { statusCode: 400 });
  }
});

test('mã hóa PII luôn ra ciphertext, kể cả giá trị trông giống ciphertext', () => {
  const lookalike = `k1:${'a'.repeat(24)}:${'b'.repeat(32)}:cc`;
  const encrypted = encryptPII(lookalike);
  assert.notEqual(encrypted, lookalike);
  assert.equal(decryptPII(encrypted), lookalike);
});

const crypto = require('crypto');
const Room = require('../src/models/Room');
const SenderKeyDistribution = require('../src/models/SenderKeyDistribution');
const { senderKeyDistributionBytes, distributeSenderKey } = require('../src/services/rooms.service');

test('dữ liệu ký Sender Key khớp đúng định dạng client (crypto/senderKeySignature.test.js)', () => {
  const bytes = senderKeyDistributionBytes({ roomId: 'room-1', epoch: 3, senderDeviceId: 'dev_sender', encryptedKeys: { dev_b: 'wrapB', dev_a: 'wrapA' } });
  assert.equal(bytes.toString('utf8'), JSON.stringify(['chat:v2:skd', 'room-1', 3, 'dev_sender', [['dev_a', 'wrapA'], ['dev_b', 'wrapB']]]));
});

test('server chỉ lưu bản phân phối Sender Key có chữ ký hợp lệ của đúng thiết bị gửi', async (t) => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const signingPublicKey = JSON.stringify(publicKey.export({ format: 'jwk' }));
  const roomId = '507f1f77bcf86cd799439011';
  const user = { _id: 'u1', devices: [{ deviceId: 'dev_sender', isRevoked: false, signingPublicKey }] };
  t.mock.method(Room, 'findById', async () => ({ _id: roomId, members: ['u1'] }));
  const upsert = t.mock.method(SenderKeyDistribution, 'findOneAndUpdate', async (_filter, update) => ({ toObject: () => update }));
  const body = { epoch: 0, senderDeviceId: 'dev_sender', encryptedKeys: { dev_b: 'wrapB' } };
  const sign = (data) => crypto.sign('sha256', senderKeyDistributionBytes({ roomId, ...data }), { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64');

  await assert.rejects(distributeSenderKey(roomId, user, { ...body, signature: sign({ ...body, epoch: 1 }) }), { statusCode: 400 });
  await assert.rejects(distributeSenderKey(roomId, user, { ...body, signature: 'AAAA' }), { statusCode: 400 });
  assert.equal(upsert.mock.calls.length, 0);

  const saved = await distributeSenderKey(roomId, user, { ...body, signature: sign(body) });
  assert.equal(upsert.mock.calls.length, 1);
  assert.equal(saved.senderSigningPublicKey, signingPublicKey);
});

test('tạo DM mới báo room:added cho cả người mở lẫn đối phương', async (t) => {
  const Friendship = require('../src/models/Friendship');
  const Block = require('../src/models/Block');
  const { getDmRoom } = require('../src/services/friends.service');
  t.mock.method(Block, 'exists', async () => null);
  t.mock.method(Friendship, 'findOne', async () => ({ _id: 'f1' }));
  t.mock.method(Room, 'findOne', async () => null);
  t.mock.method(Room, 'create', async (data) => ({
    ...data, _id: 'dm1',
    populate: async () => {},
    toObject: () => ({ _id: 'dm1', members: [] }),
  }));
  const emitted = [];
  const joined = [];
  const io = {
    in: (room) => ({ socketsJoin: (target) => joined.push([room, target]) }),
    to: (room) => ({ emit: (event) => emitted.push([room, event]) }),
  };

  await getDmRoom('alice', 'bob', io);

  assert.deepEqual(emitted, [['user:alice', 'room:added'], ['user:bob', 'room:added']]);
  assert.deepEqual(joined, [['user:alice', 'dm1'], ['user:bob', 'dm1']]);
});

test('đăng xuất xóa hẳn thiết bị hiện tại để giải phóng chỗ', async (t) => {
  const pull = t.mock.method(User, 'updateOne', async () => ({}));
  t.mock.method(Room, 'find', () => ({ select: async () => [] }));
  t.mock.method(require('../src/models/PushSubscription'), 'deleteOne', async () => ({}));
  const user = { _id: '507f1f77bcf86cd799439011', devices: [{ deviceId: 'dev_a' }, { deviceId: 'dev_b' }] };

  await authService.logout(user, 'dev_a', null);
  assert.deepEqual(pull.mock.calls[0].arguments, [{ _id: user._id }, { $pull: { devices: { deviceId: 'dev_a' } } }]);

  await authService.logout(user, 'dev_unknown', null);
  await authService.logout(user, undefined, null);
  assert.equal(pull.mock.calls.length, 1);
});
