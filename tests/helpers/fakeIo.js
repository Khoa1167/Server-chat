// Giả lập io/socket.to theo room `user:<id>` cho test socket handler.
module.exports = function fakeIo(sockets) {
  const inRoom = (room) => sockets.filter((s) => `user:${s.data.user._id}` === room);
  sockets.forEach((socket) => {
    socket.to = (room) => ({ emit: (event, payload) => inRoom(room).filter((s) => s !== socket).forEach((s) => s.emit(event, payload)) });
  });
  return {
    to: (room) => ({ emit: (event, payload) => inRoom(room).forEach((s) => s.emit(event, payload)) }),
    in: (room) => ({ fetchSockets: async () => inRoom(room) }),
  };
};
