const DeviceMailbox = require('../models/DeviceMailbox');
const User = require('../models/User');

async function recipientDevices(memberIds, excludedDeviceId) {
  const users = await User.find({ _id: { $in: memberIds } }).select('devices');
  return users.flatMap(user => user.devices
    .filter(device => !device.isRevoked && device.tokenHash && device.deviceId !== excludedDeviceId)
    .map(device => ({ recipientUser: user._id, recipientDeviceId: device.deviceId })));
}

async function queueRoomEvent(io, memberIds, excludedDeviceId, event, payload) {
  const recipients = await recipientDevices(memberIds, excludedDeviceId);
  if (!recipients.length) return;
  const entries = await DeviceMailbox.insertMany(recipients.map(recipient => ({ ...recipient, event, payload })));
  entries.forEach(entry => {
    io.to(`device:${entry.recipientUser}:${entry.recipientDeviceId}`)
      .emit('mailbox:event', { id: entry._id.toString(), event, payload });
  });
}

const ownerFilter = socket => ({ recipientUser: socket.data.user._id, recipientDeviceId: socket.data.deviceId });

function mailboxPageLimit(limit) {
  const value = Number(limit);
  return Number.isInteger(value) && value > 0 ? Math.min(value, 100) : 100;
}

async function pullMailbox(socket, { cursor, limit } = {}) {
  const query = { ...ownerFilter(socket), expiresAt: { $gt: new Date() } };
  if (cursor) {
    if (typeof cursor !== 'object' || typeof cursor.id !== 'string' || !/^[a-f\d]{24}$/i.test(cursor.id)) {
      throw new Error('Mailbox cursor không hợp lệ');
    }
    const createdAt = new Date(cursor.createdAt);
    if (Number.isNaN(createdAt.getTime())) throw new Error('Mailbox cursor không hợp lệ');
    query.$or = [
      { createdAt: { $gt: createdAt } },
      { createdAt, _id: { $gt: cursor.id } },
    ];
  }
  const pageSize = mailboxPageLimit(limit);
  const records = await DeviceMailbox.find(query).sort({ createdAt: 1, _id: 1 }).limit(pageSize + 1).lean();
  const entries = records.slice(0, pageSize);
  const last = entries.at(-1);
  return {
    entries: entries.map(entry => ({ id: entry._id.toString(), event: entry.event, payload: entry.payload })),
    hasMore: records.length > pageSize,
    nextCursor: records.length > pageSize && last ? { createdAt: last.createdAt.toISOString(), id: last._id.toString() } : null,
  };
}

async function acknowledgeMailbox(socket, id) {
  if (typeof id !== 'string' || !/^[a-f\d]{24}$/i.test(id)) return;
  await DeviceMailbox.deleteOne({ _id: id, ...ownerFilter(socket) });
}

module.exports = { queueRoomEvent, pullMailbox, acknowledgeMailbox };
