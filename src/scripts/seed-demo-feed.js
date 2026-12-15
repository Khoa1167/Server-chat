// Tạo bài viết mẫu cho Bảng tin, đăng dưới tên các tài khoản thử đã là bạn của nhau.
//   node src/scripts/seed-demo-feed.js [--nick user1,user2,admin]   — tạo (từ chối nếu đã có)
//   node src/scripts/seed-demo-feed.js --xoa                        — xóa đúng các bài đã tạo
const path = require('path');
const mongoose = require('mongoose');
require('dotenv').config({ path: path.join(__dirname, '../../.env') });

const User = require('../models/User');
const Post = require('../models/Post');
const PostComment = require('../models/PostComment');
const PostReaction = require('../models/PostReaction');

const DANH_DAU = 'demo_feed_';
const GIO_MS = 60 * 60 * 1000;

// [tác giả, số giờ trước, nội dung, bình luận [tác giả, nội dung], cảm xúc [người, loại]]
const BAI_VIET = [
  [0, 118, 'Vừa chốt xong đề cương đồ án tốt nghiệp. Mục tiêu: một mạng xã hội mà tin nhắn chỉ người trong cuộc đọc được.', [[1, 'Nghe hay đấy, cần người thử nghiệm thì gọi mình nhé.']], [[1, 'like'], [2, 'love']]],
  [1, 110, 'Có ai còn giữ tài liệu môn Mạng máy tính không? Mình cần ôn lại phần TCP trước khi làm phần gọi video.', [[0, 'Mình còn slide của thầy, tối gửi cho.'], [2, 'Phần WebRTC nên đọc thêm về STUN và TURN nữa.']], [[0, 'like']]],
  [2, 96, 'Thông báo: nhóm học tập họp lúc 8 giờ sáng thứ Bảy ở phòng 302. Mọi người nhớ mang máy tính.', [[1, 'Đã rõ, mình sẽ có mặt.']], [[0, 'like'], [1, 'like']]],
  [0, 88, 'Hôm nay học được một điều: khóa riêng của người dùng không bao giờ nên rời khỏi thiết bị. Nghe đơn giản mà làm mới thấy nhiều việc.', [[2, 'Chuẩn. Phần sao lưu và khôi phục mới là chỗ khó.']], [[1, 'wow'], [2, 'like']]],
  [1, 72, 'Thử gọi video giữa laptop và điện thoại lần đầu, hình lên rồi mà tiếng chưa có. Mai xem tiếp.', [[0, 'Kiểm tra tường lửa xem, mình từng bị y như vậy.']], [[0, 'haha'], [2, 'care']]],
  [2, 60, 'Mẹo nhỏ khi viết báo cáo: chụp ảnh giao diện sau cùng, vì giao diện đổi liên tục trong lúc làm.', [[0, 'Giá mà mình biết sớm hơn.'], [1, 'Đồng ý, mình vừa phải chụp lại cả chương 3.']], [[0, 'haha'], [1, 'like']]],
  [0, 47, 'Tính năng bình chọn trong nhóm chat đã chạy. Nhóm mình vừa dùng nó để chốt lịch họp.', [[1, 'Tiện thật, khỏi phải đếm tin nhắn.']], [[1, 'love'], [2, 'like']]],
  [1, 36, 'Cuối tuần này ai rảnh thì ghé thư viện ôn bài chung nhé. Mình giữ chỗ ở tầng 2.', [[2, 'Chiều thứ Bảy mình qua.']], [[0, 'like'], [2, 'like']]],
  [2, 27, 'Đã bật xác thực hai bước cho tài khoản. Mất thêm vài giây mỗi lần đăng nhập nhưng yên tâm hơn nhiều.', [[0, 'Mình dùng Passkey, còn nhanh hơn gõ mật khẩu.']], [[0, 'like'], [1, 'wow']]],
  [0, 18, 'Slide bảo vệ xong bản đầu. Năm phút mà muốn nói đủ mọi thứ thì đúng là thử thách.', [[1, 'Cắt bớt chữ, để hình nói thay.'], [2, 'Tập nói thử vài lần với đồng hồ bấm giờ là quen.']], [[1, 'care'], [2, 'like']]],
  [1, 9, 'Trợ lý Ivy vừa tìm giúp mình một tin nhắn cũ chỉ bằng một câu lệnh. Đỡ phải cuộn mỏi tay.', [[0, 'Thử bảo nó soạn tin hộ nữa xem.']], [[0, 'love'], [2, 'wow']]],
  [2, 3, 'Chúc cả nhóm bảo vệ đồ án thành công. Bình tĩnh, tự tin, nói chậm thôi nhé!', [[0, 'Cảm ơn nhiều!'], [1, 'Cùng cố gắng nào.']], [[0, 'love'], [1, 'love']]],
];

// Tạo doc qua model (đủ default + validate) rồi ghi thẳng collection để giữ createdAt lùi ngày
async function ghi(Model, docs) {
  const objs = [];
  for (const doc of docs) {
    const m = new Model(doc);
    await m.validate();
    objs.push({ ...m.toObject({ depopulate: true }), createdAt: doc.createdAt, updatedAt: doc.createdAt });
  }
  if (objs.length) await Model.collection.insertMany(objs, { ordered: true });
  return objs;
}

async function xoa() {
  const posts = (await Post.find({ clientId: new RegExp(`^${DANH_DAU}`) }).select('_id').lean()).map(p => p._id);
  const [r, c, p] = await Promise.all([
    PostReaction.deleteMany({ post: { $in: posts } }),
    PostComment.deleteMany({ post: { $in: posts } }),
    Post.deleteMany({ _id: { $in: posts } }),
  ]);
  console.log(`Đã xóa: ${p.deletedCount} bài viết, ${c.deletedCount} bình luận, ${r.deletedCount} cảm xúc.`);
}

async function tao() {
  if (await Post.exists({ clientId: new RegExp(`^${DANH_DAU}`) })) throw new Error('Đã có bài viết mẫu. Chạy với --xoa trước nếu muốn tạo lại.');
  const i = process.argv.indexOf('--nick');
  const nicks = (i > -1 ? process.argv[i + 1] : 'user1,user2,admin').split(',');
  const found = await User.find({ nickname: { $in: nicks }, isDeleted: { $ne: true } }).select('nickname').lean();
  const users = nicks.map(n => found.find(u => u.nickname === n)).filter(Boolean);
  if (users.length < 2) throw new Error(`Cần ít nhất 2 tài khoản trong: ${nicks.join(', ')}`);
  const cua = k => users[k % users.length]._id;
  const now = Date.now();

  // _id sinh theo thời gian đăng vì bảng tin sắp xếp theo _id
  const posts = await ghi(Post, BAI_VIET.map(([tacGia, gio, content], k) => {
    const createdAt = new Date(now - gio * GIO_MS);
    return { _id: mongoose.Types.ObjectId.createFromTime(Math.floor(createdAt.getTime() / 1000)), author: cua(tacGia), clientId: `${DANH_DAU}${k}`, content, audience: 'friends', status: 'active', createdAt };
  }));
  const cmts = [];
  const reacts = [];
  BAI_VIET.forEach(([tacGia, , , binhLuan, camXuc], k) => {
    const post = posts[k];
    binhLuan.filter(([a]) => String(cua(a)) !== String(cua(tacGia))).forEach(([a, content], n) => cmts.push({
      post: post._id, author: cua(a), clientId: `${DANH_DAU}${k}_${n}`, content,
      createdAt: new Date(Math.min(post.createdAt.getTime() + (n + 1) * 25 * 60 * 1000, now)),
    }));
    new Map(camXuc.filter(([a]) => String(cua(a)) !== String(cua(tacGia))).map(([a, kind]) => [String(cua(a)), kind]))
      .forEach((kind, user) => reacts.push({ post: post._id, user, kind, createdAt: post.createdAt }));
  });
  await ghi(PostComment, cmts);
  await ghi(PostReaction, reacts);
  console.log(`Đã tạo cho ${users.map(u => u.nickname).join(', ')}: ${posts.length} bài viết, ${cmts.length} bình luận, ${reacts.length} cảm xúc.`);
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
