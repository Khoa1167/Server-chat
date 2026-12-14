const mongoose = require('mongoose');
const User = require('../models/User');
const AppError = require('../utils/AppError');
const { hashBlindIndexAllKeys } = require('../utils/crypto');
const { isValidEmail, normalizeEmail } = require('../validators/auth.validator');

const PAGE_SIZE = 20;

// Bộ lọc tìm người dùng: userId (kể cả dán link hồ sơ), email đầy đủ (qua blind index vì email đã mã hóa),
// còn lại khớp một phần nickname hoặc username.
function buildUserSearchFilter(q) {
  const trimmed = typeof q === 'string' ? q.trim() : '';
  if (!trimmed) return {};
  const idMatch = trimmed.match(/[0-9a-fA-F]{24}/);
  if (idMatch && mongoose.Types.ObjectId.isValid(idMatch[0])) return { _id: idMatch[0] };
  const email = normalizeEmail(trimmed);
  if (isValidEmail(email)) return { emailHash: { $in: hashBlindIndexAllKeys(email) } };
  const pattern = { $regex: trimmed.replace(/[-[\]{}()*+?.,\\^$|#\s]/g, '\\$&'), $options: 'i' };
  return { $or: [{ nickname: pattern }, { username: pattern }] };
}

async function listUsers({ q, page }) {
  const filter = buildUserSearchFilter(q);

  const [users, total] = await Promise.all([
    User.find(filter)
      .select('username nickname email avatar role isOnline isBanned createdAt')
      .sort({ createdAt: -1 })
      .skip((page - 1) * PAGE_SIZE)
      .limit(PAGE_SIZE),
    User.countDocuments(filter),
  ]);

  return { users, total, page, pageSize: PAGE_SIZE };
}

// Khóa tài khoản: lưu DB trước, rồi báo và ngắt mọi socket đang mở của user đó.
async function banUser(targetId, actingUserId, io) {
  if (targetId === actingUserId) {
    throw new AppError('Không thể tự khóa tài khoản của chính mình', 400);
  }

  const target = await User.findById(targetId);
  if (!target) throw new AppError('Không tìm thấy người dùng', 404);
  if (target.role === 'admin') {
    throw new AppError('Không thể khóa tài khoản quản trị viên khác', 400);
  }

  target.isBanned = true;
  await target.save();

  if (io) {
    const sockets = await io.fetchSockets();
    sockets
      .filter(socket => socket.data.user?._id.toString() === target._id.toString())
      .forEach((socket) => {
        socket.emit('account:banned');
        socket.disconnect(true);
      });
  }
  return target;
}

async function unbanUser(targetId) {
  const target = await User.findById(targetId);
  if (!target) throw new AppError('Không tìm thấy người dùng', 404);

  target.isBanned = false;
  await target.save();
  return target;
}

// ─── Thống kê hệ thống (chỉ đếm — không đọc nội dung tin nhắn E2EE) ───────────
const TZ = 'Asia/Ho_Chi_Minh';
const SO_NGAY_HOP_LE = [7, 30, 90];
const DAY_MS = 24 * 60 * 60 * 1000;
const NGAY_GIU_TIN = 7; // server chỉ giữ bản mã tin nhắn 7 ngày (Message.serverExpiresAt) → thống kê tin nhắn luôn 7 ngày
const fmtNgay = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });

const chuanSoNgay = value => (SO_NGAY_HOP_LE.includes(Number(value)) ? Number(value) : 30);
// Các ngày 'YYYY-MM-DD' theo giờ Việt Nam, cũ → mới, kết thúc ở hôm nay
const cacNgay = (days, now = new Date()) =>
  Array.from({ length: days }, (_, i) => fmtNgay.format(new Date(now.getTime() - (days - 1 - i) * DAY_MS)));
const dauNgay = key => new Date(`${key}T00:00:00+07:00`);
// Ghép kết quả $group theo ngày vào đủ dãy ngày (ngày không có dữ liệu = 0)
const dayDu = (keys, rows) => {
  const map = new Map(rows.map(row => [row._id, row.count]));
  return keys.map(ngay => ({ ngay, so: map.get(ngay) || 0 }));
};
const demTheoNgay = (Model, match, from) => Model.aggregate([
  { $match: { ...match, createdAt: { $gte: from } } },
  { $group: { _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt', timezone: TZ } }, count: { $sum: 1 } } },
]);
const tong = series => series.reduce((sum, item) => sum + item.so, 0);

async function getStats({ days }, now = new Date()) {
  // require trong hàm: tránh nạp model không cần cho listUsers/ban (và dễ mock trong test)
  const Room = require('../models/Room');
  const Message = require('../models/Message');
  const Post = require('../models/Post');
  const PostComment = require('../models/PostComment');
  const Report = require('../models/Report');
  const PostReport = require('../models/PostReport');

  const soNgay = chuanSoNgay(days);
  const keys = cacNgay(soNgay, now);
  const from = dauNgay(keys[0]);
  const keysTin = cacNgay(NGAY_GIU_TIN, now);
  const fromTin = dauNgay(keysTin[0]);
  const tinNhan = { type: { $ne: 'system' } };

  const [userRows, msgRows, postRows, tongUser, hoatDong24h, nhom, congKhai, motMot, binhLuan, baoCaoTin, baoCaoBai, topRows] = await Promise.all([
    demTheoNgay(User, {}, from),
    demTheoNgay(Message, tinNhan, fromTin),
    demTheoNgay(Post, { status: 'active' }, from),
    User.countDocuments(),
    User.countDocuments({ lastSeen: { $gte: new Date(now.getTime() - DAY_MS) } }),
    Room.countDocuments({ isDM: false }),
    Room.countDocuments({ isDM: false, isPrivate: false }),
    Room.countDocuments({ isDM: true }),
    PostComment.countDocuments({ createdAt: { $gte: from } }),
    Report.countDocuments({ status: 'pending' }),
    PostReport.countDocuments({ status: 'pending' }),
    Message.aggregate([
      { $match: { ...tinNhan, createdAt: { $gte: fromTin } } },
      { $group: { _id: '$room', count: { $sum: 1 } } },
      { $sort: { count: -1 } },
      { $limit: 50 },
      { $lookup: { from: Room.collection.name, localField: '_id', foreignField: '_id', as: 'room' } },
      { $unwind: '$room' },
      { $match: { 'room.isDM': false } },
      { $limit: 5 },
      { $project: { _id: 1, count: 1, name: '$room.name', isPrivate: '$room.isPrivate', memberCount: { $size: { $ifNull: ['$room.members', []] } } } },
    ]),
  ]);

  const series = { users: dayDu(keys, userRows), messages: dayDu(keysTin, msgRows), posts: dayDu(keys, postRows) };
  return {
    days: soNgay,
    messageDays: NGAY_GIU_TIN,
    series,
    totals: {
      users: tongUser,
      newUsers: tong(series.users),
      active24h: hoatDong24h,
      groupRooms: nhom,
      publicRooms: congKhai,
      dmRooms: motMot,
      messages: tong(series.messages),
      messagesToday: series.messages.at(-1).so,
      posts: tong(series.posts),
      comments: binhLuan,
      pendingReports: baoCaoTin + baoCaoBai,
    },
    topRooms: topRows.map(row => ({ _id: row._id, name: row.name, isPrivate: row.isPrivate, memberCount: row.memberCount, messages: row.count })),
  };
}

// ─── Phòng trò chuyện công khai (nhóm, isPrivate=false) — admin hệ thống CHỈ XEM ──
async function listPublicRooms({ q, page }) {
  const Room = require('../models/Room');
  const filter = { isDM: false, isPrivate: false };
  if (q && q.trim()) filter.name = { $regex: q.trim().replace(/[-[\]{}()*+?.,\\^$|#\s]/g, '\\$&'), $options: 'i' };
  const [rows, total] = await Promise.all([
    Room.find(filter)
      .select('name avatar description joinPolicy members admins createdBy pendingRequests lastMessage createdAt')
      .populate('createdBy', 'username nickname avatar')
      .populate('members', 'username nickname avatar')
      .populate('lastMessage', 'createdAt')
      .sort({ createdAt: -1 })
      .skip((page - 1) * PAGE_SIZE)
      .limit(PAGE_SIZE)
      .lean(),
    Room.countDocuments(filter),
  ]);
  const rooms = rows.map(room => ({
    _id: room._id,
    name: room.name,
    avatar: room.avatar,
    description: room.description,
    joinPolicy: room.joinPolicy,
    createdBy: room.createdBy,
    members: room.members,
    memberCount: room.members.length,
    adminCount: (room.admins || []).length,
    pendingCount: (room.pendingRequests || []).length,
    lastActivityAt: room.lastMessage?.createdAt || null,
    createdAt: room.createdAt,
  }));
  return { rooms, total, page, pageSize: PAGE_SIZE };
}

module.exports = { listUsers, buildUserSearchFilter, banUser, unbanUser, getStats, listPublicRooms, chuanSoNgay, cacNgay, dayDu };
