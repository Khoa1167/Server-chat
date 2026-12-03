// Placeholder khóa cho test: socket handler require aiPermission.service → jwtKeys.js và auth.service → crypto.js.
process.env.JWT_SECRET ||= 'test-only-placeholder-jwt-secret';
process.env.ENCRYPTION_KEY ||= '0'.repeat(64);

const assert = require('node:assert/strict');
const test = require('node:test');
const registerCallHandlers = require('../src/socket/handlers/call.handler');
const Block = require('../src/models/Block');
const Friendship = require('../src/models/Friendship');
const calls = require('../src/services/callSession.service');
const fakeIo = require('./helpers/fakeIo');

function mockSocket(id, user) {
  const handlers = new Map();
  const emitted = [];
  return {
    id,
    user,
    data: { user },
    emitted,
    on(event, handler) { handlers.set(event, handler); },
    emit(event, payload) { emitted.push({ event, payload }); },
    trigger(event, payload) { return handlers.get(event)(payload); },
  };
}

function allowFriends(t) {
  t.mock.method(Block, 'exists', async () => null);
  t.mock.method(Friendship, 'exists', async () => ({ _id: 'friendship' }));
}

test('accepting on one receiver device resolves ringing on its other devices', async (t) => {
  calls._reset();
  allowFriends(t);
  const caller = mockSocket('caller-tab', { _id: 'caller' });
  const acceptingDevice = mockSocket('receiver-phone', { _id: 'receiver' });
  const otherReceiverDevice = mockSocket('receiver-laptop', { _id: 'receiver' });
  const io = fakeIo([caller, acceptingDevice, otherReceiverDevice]);
  registerCallHandlers(io, caller);
  registerCallHandlers(io, acceptingDevice);

  await caller.trigger('call:request', { receiverId: 'receiver', signalData: { type: 'offer' }, type: 'audio' });
  assert.equal(otherReceiverDevice.emitted[0].event, 'call:request');
  otherReceiverDevice.emitted.length = 0;
  acceptingDevice.emitted.length = 0;

  await acceptingDevice.trigger('call:accept', { callerId: 'caller', signalData: { type: 'answer' } });
  assert.deepEqual(caller.emitted, [{
    event: 'call:accept',
    payload: { receiverId: 'receiver', signalData: { type: 'answer' } },
  }]);
  assert.deepEqual(otherReceiverDevice.emitted, [{ event: 'call:resolved', payload: { callerId: 'caller' } }]);
  assert.deepEqual(acceptingDevice.emitted, []);
});

test('rejecting ends the ringing call and resolves other receiver devices', async (t) => {
  calls._reset();
  allowFriends(t);
  const caller = mockSocket('caller-tab', { _id: 'caller' });
  const receiver = mockSocket('receiver-phone', { _id: 'receiver' });
  const otherReceiverDevice = mockSocket('receiver-laptop', { _id: 'receiver' });
  const io = fakeIo([caller, receiver, otherReceiverDevice]);
  registerCallHandlers(io, caller);
  registerCallHandlers(io, receiver);

  await caller.trigger('call:request', { receiverId: 'receiver', signalData: {}, type: 'video' });
  otherReceiverDevice.emitted.length = 0;
  await receiver.trigger('call:reject', { callerId: 'caller' });
  assert.deepEqual(caller.emitted, [{ event: 'call:reject', payload: { receiverId: 'receiver' } }]);
  assert.deepEqual(otherReceiverDevice.emitted, [{ event: 'call:resolved', payload: { callerId: 'caller' } }]);
  assert.equal(calls.sessionBetween('caller', 'receiver'), null);
});

test('a third user cannot ring or hijack someone already in a call', async (t) => {
  calls._reset();
  allowFriends(t);
  const caller = mockSocket('caller-tab', { _id: 'caller' });
  const receiver = mockSocket('receiver-tab', { _id: 'receiver' });
  const intruder = mockSocket('intruder-tab', { _id: 'intruder' });
  const io = fakeIo([caller, receiver, intruder]);
  [caller, receiver, intruder].forEach((s) => registerCallHandlers(io, s));

  await caller.trigger('call:request', { receiverId: 'receiver', signalData: {}, type: 'audio' });
  await receiver.trigger('call:accept', { callerId: 'caller', signalData: {} });
  receiver.emitted.length = 0;
  caller.emitted.length = 0;

  await intruder.trigger('call:request', { receiverId: 'receiver', signalData: {}, type: 'audio' });
  assert.deepEqual(intruder.emitted, [{ event: 'call:failed', payload: { receiverId: 'receiver', reason: 'busy' } }]);
  await intruder.trigger('call:end', { targetId: 'receiver' });
  await intruder.trigger('call:ice-candidate', { targetId: 'receiver', candidate: { candidate: 'x' } });
  await intruder.trigger('call:accept', { callerId: 'receiver', signalData: {} });
  assert.deepEqual(receiver.emitted, []);
});

test('signalling payloads are validated before relay', async (t) => {
  calls._reset();
  allowFriends(t);
  const caller = mockSocket('caller-tab', { _id: 'caller' });
  const receiver = mockSocket('receiver-tab', { _id: 'receiver' });
  const io = fakeIo([caller, receiver]);
  registerCallHandlers(io, caller);

  await caller.trigger('call:request', { receiverId: 'receiver', signalData: { sdp: 'x'.repeat(20000) }, type: 'audio' });
  await caller.trigger('call:request', { receiverId: 'receiver', signalData: {}, type: 'hologram' });
  assert.deepEqual(receiver.emitted, []);
  assert.deepEqual(caller.emitted.map((e) => e.payload.reason), ['invalid', 'invalid']);
});

test('screen-share state only relays boolean values during an active call', async (t) => {
  calls._reset();
  allowFriends(t);
  const sender = mockSocket('sender-tab', { _id: 'sender' });
  const receiver = mockSocket('receiver-tab', { _id: 'receiver' });
  const io = fakeIo([sender, receiver]);
  registerCallHandlers(io, sender);
  registerCallHandlers(io, receiver);

  await sender.trigger('call:screen-share', { targetId: 'receiver', sharing: true });
  assert.deepEqual(receiver.emitted, []);

  await sender.trigger('call:request', { receiverId: 'receiver', signalData: {}, type: 'video' });
  await receiver.trigger('call:accept', { callerId: 'sender', signalData: {} });
  receiver.emitted.length = 0;

  await sender.trigger('call:screen-share', { targetId: 'receiver', sharing: 'yes' });
  assert.deepEqual(receiver.emitted, []);

  await sender.trigger('call:screen-share', { targetId: 'receiver', sharing: true });
  assert.deepEqual(receiver.emitted, [{
    event: 'call:screen-share',
    payload: { senderId: 'sender', sharing: true },
  }]);
});

test('ringing expires after the timeout so the users are no longer busy', () => {
  calls._reset();
  const now = 1_000_000;
  assert.ok(calls.startCall('a', 'b', now));
  assert.equal(calls.startCall('c', 'b', now + 1000), null);
  assert.ok(calls.startCall('c', 'b', now + calls.RING_TIMEOUT_MS));
});
