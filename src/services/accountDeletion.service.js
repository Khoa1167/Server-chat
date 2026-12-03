const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const User = require('../models/User');
const AccountRecovery = require('../models/AccountRecovery');
const Room = require('../models/Room');
const Friendship = require('../models/Friendship');
const Block = require('../models/Block');
const Notification = require('../models/Notification');
const LoginHistory = require('../models/LoginHistory');
const PasskeyCredential = require('../models/PasskeyCredential');
const AiConversation = require('../models/AiConversation');
const AiMessage = require('../models/AiMessage');
const AiPermission = require('../models/AiPermission');
const AppError = require('../utils/AppError');
const { decryptPII, hashBlindIndexAllKeys } = require('../utils/crypto');
// require nguyên module (không destructure) — cùng lý do với roomsService ở dưới, giữ mock được trong test.
const cloudinary = require('../config/cloudinary');
const { generateOTP, hashOTP, assertCurrentPassword } = require('./auth.service');
const { checkLock, recordFailure, checkRateWindow } = require('../utils/rateLimiter');
const { normalizeEmail, isValidEmail } = require('../validators/auth.validator');
// require nguyên module (không destructure) để test mock được roomsService.leaveRoom — destructure
// sẽ chụp cứng reference gốc lúc require, mock sau đó trên module.exports không có tác dụng.
const roomsService = require('./rooms.service');
const { sendAccountDeletionScheduledEmail, sendAccountRecoveryOTPEmail } = require('../config/mailer');
const { removeUserPushSubscriptions } = require('./pushSubscriptions.service');

const GRACE_PERIOD_MS = 14 * 24 * 60 * 60 * 1000;
const RECOVERY_OTP_TTL_MS = 10 * 60 * 1000;
const MAX_RECOVERY_ATTEMPTS = 5;
const NS_RECOVERY_IP = 'account-recovery-ip';
const NS_RECOVERY_EMAIL = 'account-recovery-email';
const NS_RECOVERY_VERIFY_IP = 'account-recovery-verify-ip';
const NS_DAILY_OTP_BUDGET = 'daily-otp-budget';
const DAILY_OTP_BUDGET_MAX = 200;
const DAY_MS = 24 * 60 * 60 * 1000;

// Chuẩn hóa email đầu vào; trả null nếu không phải email hợp lệ.
function parseEmail(email) {
  if (typeof email !== 'string') return null;
  const lower = normalizeEmail(email);
  return isValidEmail(lower) ? lower : null;
}

async function requestAccountDeletion(currentUser, { currentPassword } = {}, io = null) {
  if (typeof currentPassword !== 'string') {
    throw new AppError('Thiếu mật khẩu xác nhận', 400);
  }
  const user = await User.findById(currentUser._id);
  if (!user) throw new AppError('Mật khẩu không đúng', 401);
  await assertCurrentPassword(user, currentPassword);

  user.pendingDeletionAt = new Date(Date.now() + GRACE_PERIOD_MS);
  // Thu hồi toàn bộ device token — đăng xuất khắp nơi ngay, giống hành vi đổi mật khẩu.
  user.devices = [];
  await user.save();
  await removeUserPushSubscriptions(user._id);
  io?.in(`user:${user._id}`).disconnectSockets(true);

  const email = decryptPII(user.email);
  if (email) {
    sendAccountDeletionScheduledEmail(email).catch(() => {});
  }

  return { pendingDeletionAt: user.pendingDeletionAt };
}

async function requestAccountRecovery(email, ip = 'unknown') {
  const lowerEmail = parseEmail(email);
  if (!lowerEmail) throw new AppError('Email không hợp lệ', 400);

  const ipLock = await checkLock(NS_RECOVERY_IP, ip);
  if (ipLock.locked) throw new AppError(`Bạn đã yêu cầu quá nhiều lần. Thử lại sau ${ipLock.waitMinutes} phút.`, 429);
  await recordFailure(NS_RECOVERY_IP, ip);
  const emailLock = await checkLock(NS_RECOVERY_EMAIL, lowerEmail);
  if (emailLock.locked) throw new AppError(`Email này đã yêu cầu quá nhiều lần. Thử lại sau ${emailLock.waitMinutes} phút.`, 429);
  await recordFailure(NS_RECOVERY_EMAIL, lowerEmail, { maxAttempts: 3 });

  const user = await User.findOne({ emailHash: { $in: hashBlindIndexAllKeys(lowerEmail) } });
  const genericResponse = { message: 'Nếu email này có tài khoản đang chờ xóa, mã khôi phục đã được gửi.' };
  // Không lộ email nào tồn tại/đang chờ xóa — luôn trả cùng message, giống tinh thần chống dò
  // email trong forgotPassword().
  if (!user || !user.pendingDeletionAt) {
    return genericResponse;
  }

  const budget = await checkRateWindow(NS_DAILY_OTP_BUDGET, 'global', { maxCount: DAILY_OTP_BUDGET_MAX, windowMs: DAY_MS });
  if (budget.limited) throw new AppError('Hệ thống tạm ngừng gửi email OTP hôm nay, vui lòng thử lại vào ngày mai.', 503);

  const otp = generateOTP();
  // Không reset attempts khi xin mã mới, tránh vòng "xin mã → đoán 5 lần" vô hạn.
  await AccountRecovery.findOneAndUpdate(
    { userId: user._id },
    { $set: { otp: hashOTP(otp), expiresAt: new Date(Date.now() + RECOVERY_OTP_TTL_MS) }, $setOnInsert: { attempts: 0 } },
    { upsert: true }
  );
  const realEmail = decryptPII(user.email);
  if (realEmail) sendAccountRecoveryOTPEmail(realEmail, otp).catch(() => {});

  return genericResponse;
}

async function verifyAccountRecovery(email, otp, ip = 'unknown') {
  const lowerEmail = parseEmail(email);
  if (!lowerEmail || typeof otp !== 'string' || !/^\d{6}$/.test(otp.trim())) {
    throw new AppError('Thiếu email hoặc mã OTP', 400);
  }
  const ipLimit = await checkRateWindow(NS_RECOVERY_VERIFY_IP, ip, { maxCount: 20, windowMs: 15 * 60 * 1000 });
  if (ipLimit.limited) throw new AppError('Bạn đã thử quá nhiều lần, vui lòng thử lại sau.', 429);
  const user = await User.findOne({ emailHash: { $in: hashBlindIndexAllKeys(lowerEmail) } });
  if (!user || !user.pendingDeletionAt) {
    throw new AppError('Không tìm thấy yêu cầu khôi phục', 400);
  }

  // Giữ chỗ 1 lượt thử bằng $inc atomic trước khi so khớp, request song song không vượt được giới hạn.
  const record = await AccountRecovery.findOneAndUpdate(
    { userId: user._id, attempts: { $lt: MAX_RECOVERY_ATTEMPTS }, expiresAt: { $gt: new Date() } },
    { $inc: { attempts: 1 } },
    { new: true }
  );
  if (!record) {
    throw new AppError('Mã OTP đã hết hạn hoặc đã nhập sai quá nhiều lần, vui lòng yêu cầu lại', 400);
  }

  if (record.otp !== hashOTP(otp.trim())) {
    throw new AppError(`Mã OTP không chính xác, còn ${MAX_RECOVERY_ATTEMPTS - record.attempts} lần thử`, 400);
  }

  user.pendingDeletionAt = null;
  await user.save();
  await AccountRecovery.deleteOne({ _id: record._id });
  return { message: 'Đã khôi phục tài khoản, hãy đăng nhập lại' };
}

async function purgeOneAccount(user, io) {
  await require('./posts.service').purgeUser(user._id, io);
  const rooms = await Room.find({ members: user._id });
  for (const room of rooms) {
    // DM giữ nguyên members — getDMPartner() (client) cần tìm thấy đối phương trong room.members
    // để hiện placeholder "Người dùng đã xóa"; tombstone User doc ở dưới là đủ, không cần đụng room.
    if (room.isDM) continue;
    // Tái dùng nguyên hàm rời nhóm đã có — tự chuyển quyền chủ phòng/xóa phòng rỗng, tự dọn call SFU.
    await roomsService.leaveRoom(room._id, user._id, null, io).catch(() => {});
  }

  await Promise.all([
    Friendship.deleteMany({ $or: [{ sender: user._id }, { receiver: user._id }] }),
    Block.deleteMany({ $or: [{ blocker: user._id }, { blocked: user._id }] }),
    // Giữ notification người khác nhận có fromUser=user._id — lịch sử của họ, không phải của người bị purge.
    Notification.deleteMany({ user: user._id }),
    LoginHistory.deleteMany({ user: user._id }),
    PasskeyCredential.deleteMany({ user: user._id }),
    AiConversation.deleteMany({ owner: user._id }),
    AiMessage.deleteMany({ owner: user._id }),
    AiPermission.deleteMany({ user: user._id }),
    removeUserPushSubscriptions(user._id),
  ]);

  if (user.avatar) cloudinary.deleteCloudinaryImage(user.avatar);
  if (user.cover) cloudinary.deleteCloudinaryImage(user.cover);

  user.nickname = 'Người dùng đã xóa';
  user.username = `deleted-${user._id}`; // giải phóng username gốc cho người khác đăng ký lại
  user.email = '';
  user.emailHash = undefined;
  user.phone = '';
  user.phoneHash = '';
  user.dateOfBirth = '';
  user.gender = '';
  user.bio = '';
  user.avatar = '';
  user.cover = '';
  // Mật khẩu ngẫu nhiên không ai biết — không thể đăng nhập dù có bypass check isDeleted/pendingDeletionAt ở nơi khác.
  user.password = await bcrypt.hash(crypto.randomUUID(), 12);
  user.devices = [];
  user.totpEnabled = false;
  user.totpSecret = '';
  user.totpPendingSecret = '';
  user.totpRecoveryCodes = [];
  user.aiSettings = {
    enabled: false,
    voiceConsent: false,
    shareAiConversationHistory: false,
    storeAiHistory: false,
    syncAiHistory: false,
    enableAiMemory: false,
    policyId: null,
    decidedAt: null,
  };
  user.isDeleted = true;
  user.pendingDeletionAt = null;
  await user.save();
}

async function purgeExpiredAccountDeletions(io) {
  const dueUsers = await User.find({ pendingDeletionAt: { $lte: new Date() }, isDeleted: false });
  for (const user of dueUsers) {
    await purgeOneAccount(user, io).catch(err => console.error('[AccountDeletion] Purge lỗi:', user._id, err));
  }
}

module.exports = {
  requestAccountDeletion,
  requestAccountRecovery,
  verifyAccountRecovery,
  purgeExpiredAccountDeletions,
};
