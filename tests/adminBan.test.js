process.env.ENCRYPTION_KEY ||= '0'.repeat(64);

const assert = require('node:assert/strict');
const test = require('node:test');
const User = require('../src/models/User');
const { banUser } = require('../src/services/admin.service');

const TARGET = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const ADMIN = 'bbbbbbbbbbbbbbbbbbbbbbbb';

const fakeSocket = (userId, actions) => ({
  data: { user: { _id: userId } },
  emit(event) { actions.push(`${userId}:emit:${event}`); },
  disconnect(close) { actions.push(`${userId}:disconnect:${close}`); },
});

test('ban saves first, then notifies and disconnects only the target sockets', async (t) => {
  const actions = [];
  t.mock.method(User, 'findById', async () => ({
    _id: TARGET,
    role: 'user',
    save: async function () { actions.push(`save:${this.isBanned}`); },
  }));
  const sockets = [fakeSocket(TARGET, actions), fakeSocket(ADMIN, actions), fakeSocket(TARGET, actions)];

  await banUser(TARGET, ADMIN, { fetchSockets: async () => sockets });

  assert.deepEqual(actions, [
    'save:true',
    `${TARGET}:emit:account:banned`, `${TARGET}:disconnect:true`,
    `${TARGET}:emit:account:banned`, `${TARGET}:disconnect:true`,
  ]);
});

test('failed ban does not touch any socket', async (t) => {
  let fetched = false;
  const io = { fetchSockets: async () => { fetched = true; return []; } };

  await assert.rejects(banUser(ADMIN, ADMIN, io), { statusCode: 400 });

  t.mock.method(User, 'findById', async () => null);
  await assert.rejects(banUser(TARGET, ADMIN, io), { statusCode: 404 });

  User.findById.mock.mockImplementation(async () => ({ _id: TARGET, role: 'admin', save: async () => {} }));
  await assert.rejects(banUser(TARGET, ADMIN, io), { statusCode: 400 });

  assert.equal(fetched, false);
});

test('failed save does not disconnect sockets', async (t) => {
  let fetched = false;
  t.mock.method(User, 'findById', async () => ({
    _id: TARGET, role: 'user', save: async () => { throw new Error('db down'); },
  }));

  await assert.rejects(banUser(TARGET, ADMIN, { fetchSockets: async () => { fetched = true; return []; } }), /db down/);
  assert.equal(fetched, false);
});
