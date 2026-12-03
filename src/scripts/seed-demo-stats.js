// Tạo dữ liệu demo rải đều theo ngày cho màn Thống kê hệ thống (Admin). Chỉ dùng môi trường dev.
//   node src/scripts/seed-demo-stats.js          — tạo (từ chối nếu đã có user demo_*)
//   node src/scripts/seed-demo-stats.js --xoa    — xóa toàn bộ dữ liệu của user demo_*
// Tin nhắn demo là chuỗi giả dạng bản mã (không giải mã được), chỉ nằm trong phòng của user demo,
// hạn server 7 ngày như tin thật (Message.serverExpiresAt). User demo có mật khẩu ngẫu nhiên, không đăng nhập được.
const crypto = require('crypto');
const path = require('path');
const mongoose = require('mongoose');
require('dotenv').config({ path: path.join(__dirname, '../../.env') });

const User = require('../models/User');
const Room = require('../models/Room');
const Message = require('../models/Message');
const Post = require('../models/Post');
const PostComment = require('../models/PostComment');
const PostReaction = require('../models/PostReaction');
const PostReport = require('../models/PostReport');
const Report = require('../models/Report');
const { encryptReportContent } = require('../utils/crypto');

const DAY_MS = 24 * 60 * 60 * 1000;
const SO_NGAY = 90;
const TIEN_TO = 'demo_';
const HO = ['Nguyễn', 'Trần', 'Lê', 'Phạm', 'Hoàng', 'Vũ', 'Đặng', 'Bùi', 'Đỗ', 'Ngô'];
const TEN = ['An', 'Bình', 'Chi', 'Dũng', 'Giang', 'Hà', 'Hải', 'Hoa', 'Hùng', 'Khánh', 'Lan', 'Linh', 'Minh', 'Nam', 'Ngọc', 'Phúc', 'Quân', 'Sơn', 'Thảo', 'Trang', 'Tuấn', 'Vy', 'Yến', 'Long'];
const PHONG_CONG_KHAI = ['CLB Lập trình Web', 'Học nhóm Mạng máy tính', 'Hội yêu sách', 'Bóng đá cuối tuần', 'Thực tập IT 2026'];
const PHONG_RIENG = ['Nhóm bài tập lớn CSDL', 'Phòng trọ 12B'];
const MO_TA = {
  'CLB Lập trình Web': 'Chia sẻ kiến thức React, Node.js và kinh nghiệm làm dự án web',
  'Học nhóm Mạng máy tính': 'Trao đổi bài tập và ôn thi môn Mạng máy tính',
  'Hội yêu sách': 'Giới thiệu sách hay và lịch đọc sách hằng tháng',
  'Bóng đá cuối tuần': 'Hẹn lịch đá bóng sân trường vào cuối tuần',
  'Thực tập IT 2026': 'Thông tin tuyển thực tập sinh IT và kinh nghiệm phỏng vấn',
  'Nhóm bài tập lớn CSDL': 'Phân công và theo dõi tiến độ bài tập lớn Cơ sở dữ liệu',
  'Phòng trọ 12B': 'Thông báo chung của phòng trọ',
};
const BAI_VIET = [
  'Hôm nay học xong phần React Hooks, ai có tài liệu hay chia sẻ với mình nhé!',
  'Cuối tuần này có ai đi đá bóng sân trường không?',
  'Chia sẻ một mẹo nhỏ: dùng Git branch riêng cho từng tính năng để dễ review.',
  'Mình vừa hoàn thành bài tập lớn môn Mạng máy tính, nhẹ cả người.',
  'Có ai biết chỗ thực tập Node.js ở Hà Nội không ạ?',
  'Đọc xong cuốn "Clean Code", recommend cho mọi người.',
  'Thời tiết hôm nay đẹp quá, ra thư viện học thôi.',
  'Nhóm mình đang tìm thêm 1 bạn làm frontend cho đồ án.',
];
const BINH_LUAN = ['Hay quá!', 'Cảm ơn bạn đã chia sẻ', 'Mình cũng nghĩ vậy', 'Cho mình xin link với', 'Đồng ý 👍', 'Chúc mừng bạn nha'];
const CAM_XUC = ['like', 'love', 'care', 'haha', 'wow', 'sad', 'angry'];
const LY_DO = ['spam', 'scam', 'harassment', 'abuse', 'other'];

const rand = (a, b) => a + Math.floor(Math.random() * (b - a + 1));
const pick = arr => arr[rand(0, arr.length - 1)];
const sample = (arr, n) => [...arr].sort(() => Math.random() - 0.5).slice(0, n);
// Thời điểm ngẫu nhiên trong ngày i trước (0 = hôm nay), giờ 7h–23h, không vượt quá hiện tại
const trongNgay = (i, now) => {
  const d = new Date(now.getTime() - i * DAY_MS);
  d.setHours(rand(7, 22), rand(0, 59), rand(0, 59), 0);
  return d > now ? new Date(now.getTime() - rand(1, 3600) * 1000) : d;
};
// Hệ số hoạt động: tăng dần về gần đây, cuối tuần thấp hơn
const heSo = (i, now) => {
  const thu = new Date(now.getTime() - i * DAY_MS).getDay();
  return (0.45 + 0.55 * (1 - i / SO_NGAY)) * (thu === 0 || thu === 6 ? 0.6 : 1);
};
const banMaGia = () => crypto.randomBytes(rand(24, 96)).toString('base64');

// Tạo doc qua model (đủ default + validate) rồi ghi thẳng collection để giữ createdAt lùi ngày
async function ghi(Model, docs) {
  if (!docs.length) return [];
  const objs = [];
  for (const doc of docs) {
    const m = new Model(doc);
    await m.validate();
    objs.push({ ...m.toObject({ depopulate: true }), createdAt: doc.createdAt, updatedAt: doc.createdAt });
  }
  await Model.collection.insertMany(objs, { ordered: false });
  return objs;
}

async function xoa() {
  const ids = (await User.find({ username: new RegExp(`^${TIEN_TO}`) }).select('_id').lean()).map(u => u._id);
  if (!ids.length) return console.log('Không có dữ liệu demo nào.');
  const rooms = (await Room.find({ createdBy: { $in: ids } }).select('_id').lean()).map(r => r._id);
  const posts = (await Post.find({ author: { $in: ids } }).select('_id').lean()).map(p => p._id);
  const kq = await Promise.all([
    Message.deleteMany({ $or: [{ sender: { $in: ids } }, { room: { $in: rooms } }] }),
    Report.deleteMany({ $or: [{ reporter: { $in: ids } }, { roomId: { $in: rooms } }] }),
    PostReport.deleteMany({ $or: [{ reporter: { $in: ids } }, { post: { $in: posts } }] }),
    PostReaction.deleteMany({ $or: [{ user: { $in: ids } }, { post: { $in: posts } }] }),
    PostComment.deleteMany({ $or: [{ author: { $in: ids } }, { post: { $in: posts } }] }),
    Post.deleteMany({ _id: { $in: posts } }),
    Room.deleteMany({ _id: { $in: rooms } }),
  ]);
  await User.deleteMany({ _id: { $in: ids } });
  console.log(`Đã xóa ${ids.length} user demo, ${rooms.length} phòng, ${kq[0].deletedCount} tin nhắn, ${posts.length} bài viết.`);
}

async function tao() {
  if (await User.exists({ username: new RegExp(`^${TIEN_TO}`) })) {
    throw new Error('Đã có dữ liệu demo. Chạy với --xoa trước nếu muốn tạo lại.');
  }
  const now = new Date();

  // 1. User: ngày tạo rải trong 90 ngày, càng gần đây càng nhiều người đăng ký
  const users = [];
  for (let k = 0; k < TEN.length; k++) {
    const so = String(k + 1).padStart(2, '0');
    const u = await User.create({
      username: `${TIEN_TO}${so}`,
      nickname: `${pick(HO)} ${TEN[k]}`,
      email: `demo${so}@example.test`,
      password: crypto.randomBytes(18).toString('base64url'),
      lastSeen: new Date(now.getTime() - (k % 3 === 0 ? rand(10, 1200) * 60 * 1000 : rand(1, 6) * DAY_MS)),
    });
    const ngay = Math.floor(SO_NGAY * Math.pow(Math.random(), 0.7));
    const createdAt = trongNgay(Math.max(ngay, 1), now);
    await User.collection.updateOne({ _id: u._id }, { $set: { createdAt, updatedAt: createdAt } });
    users.push({ _id: u._id, createdAt });
  }
  const sau = (u, d) => d > u.createdAt; // user chỉ hoạt động sau ngày tạo

  // 2. Phòng: 5 nhóm công khai, 2 nhóm riêng tư, 6 phòng 1-1
  const roomDocs = [];
  const taoPhong = (name, isPrivate, members, isDM = false) => {
    const createdAt = new Date(Math.max(...members.map(m => m.createdAt.getTime())) + 3600 * 1000);
    roomDocs.push({
      name: isDM ? '' : name, isPrivate, isDM, members: members.map(m => m._id),
      admins: isDM ? [] : [members[0]._id], createdBy: members[0]._id,
      joinPolicy: isPrivate ? 'approval' : pick(['open', 'approval']),
      description: isDM ? '' : MO_TA[name] || '', createdAt: createdAt > now ? now : createdAt,
    });
  };
  PHONG_CONG_KHAI.forEach(name => taoPhong(name, false, sample(users, rand(6, 14))));
  PHONG_RIENG.forEach(name => taoPhong(name, true, sample(users, rand(3, 5))));
  for (let k = 0; k < 6; k++) taoPhong('', true, sample(users, 2), true);
  const rooms = await ghi(Room, roomDocs);

  // 3. Tin nhắn: chỉ 7 ngày gần nhất (server giữ bản mã 7 ngày), hạn xóa như tin thật
  const msgDocs = [];
  rooms.forEach((room, r) => {
    const sl = room.isDM ? 3 : room.isPrivate ? 6 : 12 - r;
    for (let i = 6; i >= 0; i--) {
      for (let n = 0; n < Math.round(sl * heSo(i, now) * (0.6 + Math.random())); n++) {
        const createdAt = trongNgay(i, now);
        if (createdAt < room.createdAt) continue;
        msgDocs.push({ content: banMaGia(), clientMsgId: crypto.randomUUID(), sender: pick(room.members), room: room._id, createdAt, serverExpiresAt: new Date(createdAt.getTime() + 7 * DAY_MS) });
      }
    }
  });
  const msgs = await ghi(Message, msgDocs);
  for (const room of rooms) {
    const last = msgs.filter(m => String(m.room) === String(room._id)).sort((a, b) => b.createdAt - a.createdAt)[0];
    if (last) await Room.collection.updateOne({ _id: room._id }, { $set: { lastMessage: last._id } });
  }

  // 4. Bài viết, bình luận, cảm xúc: rải đều 90 ngày
  const postDocs = [];
  for (let i = SO_NGAY - 1; i >= 0; i--) {
    for (let n = 0; n < Math.round(3 * heSo(i, now) * Math.random() + 0.3); n++) {
      const createdAt = trongNgay(i, now);
      const author = pick(users.filter(u => sau(u, createdAt)));
      if (!author) continue;
      postDocs.push({ author: author._id, clientId: crypto.randomUUID(), content: pick(BAI_VIET), audience: pick(['public', 'public', 'friends']), status: 'active', createdAt });
    }
  }
  const posts = await ghi(Post, postDocs);
  const cmtDocs = [];
  const reactDocs = [];
  posts.forEach(p => {
    for (let n = 0; n < rand(0, 3); n++) {
      const createdAt = new Date(Math.min(p.createdAt.getTime() + rand(5, 600) * 60 * 1000, now.getTime()));
      cmtDocs.push({ post: p._id, author: pick(users)._id, clientId: crypto.randomUUID(), content: pick(BINH_LUAN), createdAt });
    }
    sample(users, rand(0, 6)).forEach(u => reactDocs.push({ post: p._id, user: u._id, kind: pick(CAM_XUC), createdAt: p.createdAt }));
  });
  await ghi(PostComment, cmtDocs);
  await ghi(PostReaction, reactDocs);

  // 5. Báo cáo: vài báo cáo bài viết + tin nhắn, phần lớn đã xử lý
  const reportPostDocs = sample(posts, 6).map((p, k) => ({
    reporter: pick(users.filter(u => String(u._id) !== String(p.author)))._id, post: p._id, reason: pick(LY_DO),
    status: k < 2 ? 'pending' : pick(['removed', 'dismissed']), createdAt: new Date(p.createdAt.getTime() + 3600 * 1000),
  }));
  await ghi(PostReport, reportPostDocs);
  const reportMsgDocs = sample(msgs, 4).map((m, k) => {
    const room = rooms.find(r => String(r._id) === String(m.room));
    const reporter = room.members.find(id => String(id) !== String(m.sender));
    return reporter && {
      reporter, reportedUser: m.sender, messageId: m._id, roomId: room._id, reason: pick(LY_DO),
      decryptedContent: encryptReportContent('Nội dung tin nhắn mẫu bị báo cáo (dữ liệu demo)'),
      ciphertextHash: crypto.createHash('sha256').update(m.content).digest('hex'),
      status: k < 2 ? 'pending' : pick(['reviewed', 'dismissed']), createdAt: new Date(m.createdAt.getTime() + 600 * 1000),
    };
  }).filter(Boolean);
  await ghi(Report, reportMsgDocs);

  console.log(`Đã tạo: ${users.length} user, ${rooms.length} phòng (${PHONG_CONG_KHAI.length} công khai), ${msgs.length} tin nhắn (7 ngày), `
    + `${posts.length} bài viết, ${cmtDocs.length} bình luận, ${reactDocs.length} cảm xúc, ${reportPostDocs.length + reportMsgDocs.length} báo cáo.`);
}

(async () => {
  try {
    await mongoose.connect(process.env.MONGO_URI || 'mongodb://localhost:27017/chatapp');
    await (process.argv.includes('--xoa') ? xoa() : tao());
  } catch (err) {
    console.error('Lỗi:', err.message);
    process.exitCode = 1;
  } finally {
    await mongoose.disconnect();
  }
})();
