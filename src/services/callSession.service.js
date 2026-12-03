// Trạng thái cuộc gọi 1-1: ai đang gọi ai, đang đổ chuông hay đã nhận.
// ponytail: lưu trong RAM một process như presenceStore; chuyển sang Redis khi chạy nhiều instance.
const RING_TIMEOUT_MS = 60 * 1000;
const sessions = new Map(); // userId -> session, hai đầu cùng trỏ một object

function endSession(session) {
  if (sessions.get(session.callerId) === session) sessions.delete(session.callerId);
  if (sessions.get(session.receiverId) === session) sessions.delete(session.receiverId);
}

function getSession(userId, now = Date.now()) {
  const session = sessions.get(String(userId));
  if (session?.state === 'ringing' && session.expiresAt <= now) {
    endSession(session);
    return null;
  }
  return session || null;
}

function startCall(callerId, receiverId, now = Date.now()) {
  if (String(callerId) === String(receiverId) || getSession(callerId, now) || getSession(receiverId, now)) return null;
  const session = { callerId: String(callerId), receiverId: String(receiverId), state: 'ringing', expiresAt: now + RING_TIMEOUT_MS };
  sessions.set(session.callerId, session);
  sessions.set(session.receiverId, session);
  return session;
}

function sessionBetween(userId, peerId, now = Date.now()) {
  const session = getSession(userId, now);
  const peer = String(peerId);
  return session && (session.callerId === peer || session.receiverId === peer) ? session : null;
}

function acceptCall(receiverId, callerId, now = Date.now()) {
  const session = sessionBetween(receiverId, callerId, now);
  if (!session || session.state !== 'ringing' || session.receiverId !== String(receiverId)) return null;
  session.state = 'active';
  return session;
}

function rejectCall(receiverId, callerId, now = Date.now()) {
  const session = sessionBetween(receiverId, callerId, now);
  if (!session || session.state !== 'ringing' || session.receiverId !== String(receiverId)) return null;
  endSession(session);
  return session;
}

function endCallBetween(userId, peerId, now = Date.now()) {
  const session = sessionBetween(userId, peerId, now);
  if (session) endSession(session);
  return session;
}

function endCallsOf(userId, now = Date.now()) {
  const session = getSession(userId, now);
  if (session) endSession(session);
  return session;
}

const peerOf = (session, userId) => (session.callerId === String(userId) ? session.receiverId : session.callerId);

module.exports = {
  RING_TIMEOUT_MS, startCall, acceptCall, rejectCall, sessionBetween, endCallBetween, endCallsOf, peerOf,
  _reset: () => sessions.clear(),
};
