const Friendship = require('../../models/Friendship');
const { checkRateWindow } = require('../../utils/rateLimiter');
const sendSocketError = require('../../utils/sendSocketError');
const { isBlocked } = require('../../services/blocks.service');
const { verifyActionToken } = require('../../services/aiPermission.service');
const calls = require('../../services/callSession.service');

// Chặn spam/quấy rối cuộc gọi: tối đa 5 yêu cầu gọi / 30 giây, cộng dồn qua mọi socket/tab của
// cùng người gọi — phòng khi caller/receiver đã là bạn bè (qua check bên dưới) vẫn spam gọi liên tục.
const NS_CALL_REQUEST = 'call-request';
const NS_CALL_SIGNAL = 'call-signal';
const NS_AI_CALL_TOKEN = 'ai-call-token';
const AI_CALL_ACTIONS = { audio: 'start_audio_call', video: 'start_video_call' };
const MAX_SIGNAL_CHARS = 16 * 1024;
const MAX_CANDIDATE_CHARS = 4 * 1024;

// Cuộc gọi do trợ lý bắt đầu: token đúng người nhận, đúng loại gọi, quyền còn bật và chỉ dùng một lần.
async function isAiCallAllowed(userId, receiverId, type, token) {
  const action = AI_CALL_ACTIONS[type];
  if (!action) return false;
  const payload = await verifyActionToken(token, { userId, action, receiverId });
  if (!payload?.jti) return false;
  const used = await checkRateWindow(NS_AI_CALL_TOKEN, `${userId}:${payload.jti}`, { maxCount: 1, windowMs: 120000 });
  return !used.limited;
}

async function canSignal(userId, targetId) {
  if (typeof targetId !== 'string' || !targetId || await isBlocked(userId, targetId)) return false;
  return Boolean(await Friendship.exists({
    status: 'accepted',
    $or: [
      { sender: userId, receiver: targetId },
      { sender: targetId, receiver: userId },
    ],
  }));
}

// Payload signalling là object JSON nhỏ (SDP/ICE); chặn payload rác hoặc quá lớn.
function isSmallObject(value, maxChars) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  try { return JSON.stringify(value).length <= maxChars; } catch { return false; }
}

module.exports = function registerCallHandlers(io, socket) {
  const userId = socket.user._id;
  const uIdStr = userId.toString();
  const toUser = (id) => io.to(`user:${id}`);
  const signalAllowed = async () => !(await checkRateWindow(NS_CALL_SIGNAL, uIdStr, { maxCount: 200, windowMs: 10000 })).limited;

  socket.on('call:request', async ({ receiverId, signalData, type, aiActionToken } = {}) => {
    try {
      if (!AI_CALL_ACTIONS[type] || !isSmallObject(signalData, MAX_SIGNAL_CHARS)) {
        socket.emit('call:failed', { receiverId, reason: 'invalid' });
        return;
      }
      // Bảo mật: chỉ cho gọi giữa 2 người đã là bạn bè (accepted) — chặn user lạ spam
      // call:request tới bất kỳ receiverId nào để quấy rối/DoS giao diện nạn nhân.
      if (!await canSignal(userId, receiverId)) {
        socket.emit('call:failed', { receiverId, reason: 'not_allowed' });
        return;
      }
      if (aiActionToken !== undefined && !await isAiCallAllowed(userId, receiverId, type, aiActionToken)) {
        socket.emit('call:failed', { receiverId, reason: 'ai_not_allowed' });
        return;
      }

      const callLimit = await checkRateWindow(NS_CALL_REQUEST, uIdStr, { maxCount: 5, windowMs: 30000 });
      if (callLimit.limited) {
        socket.emit('call:failed', { receiverId, reason: 'rate_limited' });
        return;
      }

      if ((await io.in(`user:${receiverId}`).fetchSockets()).length === 0) {
        socket.emit('call:failed', { receiverId, reason: 'offline' });
        return;
      }
      if (!calls.startCall(uIdStr, receiverId)) {
        socket.emit('call:failed', { receiverId, reason: 'busy' });
        return;
      }

      const callerInfo = {
        _id: socket.user._id,
        username: socket.user.username,
        nickname: socket.user.nickname,
        avatar: socket.user.avatar
      };
      toUser(receiverId).emit('call:request', { caller: callerInfo, signalData, type });
    } catch (err) {
      sendSocketError(socket, err);
    }
  });

  socket.on('call:accept', async ({ callerId, signalData } = {}) => {
    try {
      if (!isSmallObject(signalData, MAX_SIGNAL_CHARS) || !await canSignal(userId, callerId)) return;
      if (!calls.acceptCall(uIdStr, callerId)) return;
      toUser(callerId).emit('call:accept', { receiverId: socket.user._id, signalData });
      socket.to(`user:${uIdStr}`).emit('call:resolved', { callerId });
    } catch (err) {
      sendSocketError(socket, err);
    }
  });

  socket.on('call:reject', async ({ callerId } = {}) => {
    try {
      if (!await canSignal(userId, callerId)) return;
      if (!calls.rejectCall(uIdStr, callerId)) return;
      toUser(callerId).emit('call:reject', { receiverId: socket.user._id });
      socket.to(`user:${uIdStr}`).emit('call:resolved', { callerId });
    } catch (err) {
      sendSocketError(socket, err);
    }
  });

  socket.on('call:ice-candidate', async ({ targetId, candidate } = {}) => {
    try {
      if (!isSmallObject(candidate, MAX_CANDIDATE_CHARS) || !calls.sessionBetween(uIdStr, targetId)) return;
      if (!await signalAllowed() || !await canSignal(userId, targetId)) return;
      toUser(targetId).emit('call:ice-candidate', { senderId: socket.user._id, candidate });
    } catch (err) {
      sendSocketError(socket, err);
    }
  });

  socket.on('call:screen-share', async ({ targetId, sharing } = {}) => {
    try {
      if (typeof sharing !== 'boolean' || calls.sessionBetween(uIdStr, targetId)?.state !== 'active') return;
      if (!await signalAllowed() || !await canSignal(userId, targetId)) return;
      toUser(targetId).emit('call:screen-share', { senderId: socket.user._id, sharing });
    } catch (err) {
      sendSocketError(socket, err);
    }
  });

  socket.on('call:end', async ({ targetId } = {}) => {
    try {
      if (!calls.endCallBetween(uIdStr, targetId)) return;
      toUser(targetId).emit('call:end', { senderId: socket.user._id });
    } catch (err) {
      sendSocketError(socket, err);
    }
  });

  // Mất kết nối ở thiết bị cuối cùng thì kết thúc cuộc gọi để đối phương không bị treo.
  socket.on('disconnect', async () => {
    try {
      if ((await io.in(`user:${uIdStr}`).fetchSockets()).length > 0) return;
      const session = calls.endCallsOf(uIdStr);
      if (session) toUser(calls.peerOf(session, uIdStr)).emit('call:end', { senderId: socket.user._id });
    } catch (err) {
      sendSocketError(socket, err);
    }
  });
};
