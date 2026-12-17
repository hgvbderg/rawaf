const path = require("path");
const express = require("express");
const http = require("http");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static(path.join(__dirname, "public")));

const rooms = new Map();
const lastMsgTime = new Map();
const lastPlayerTime = new Map();

function sanitizeRoomCode(raw) {
  return String(raw || "")
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, "")
    .slice(0, 16);
}

function getOrCreateRoom(roomId) {
  const cleanId = sanitizeRoomCode(roomId) || "GENERAL";
  if (!rooms.has(cleanId)) {
    rooms.set(cleanId, {
      id: cleanId,
      createdAt: Date.now(),
      isPlaying: false,
      currentTime: 0,
      trackUrl: "",
      updatedAt: Date.now(),
      users: new Map()
    });
  }
  return rooms.get(cleanId);
}

function getEffectiveTime(room) {
  if (!room.isPlaying) return room.currentTime || 0;
  const elapsedSec = Math.max(0, (Date.now() - (room.updatedAt || Date.now())) / 1000);
  return (room.currentTime || 0) + elapsedSec;
}

io.on("connection", (socket) => {
  let currentRoomId = null;
  let currentName = "ضيف";

  socket.on("join_room", ({ roomCode, sender } = {}) => {
    const cleanCode = sanitizeRoomCode(roomCode);
    if (!cleanCode) return;

    if (currentRoomId && rooms.has(currentRoomId)) {
      const prevRoom = rooms.get(currentRoomId);
      prevRoom.users.delete(socket.id);
      socket.leave(currentRoomId);
      io.to(currentRoomId).emit("room_users", { count: prevRoom.users.size });
    }

    currentRoomId = cleanCode;
    currentName = typeof sender === "string" && sender.trim() ? sender.trim().slice(0, 24) : "ضيف";

    const room = getOrCreateRoom(currentRoomId);
    room.users.set(socket.id, currentName);
    socket.join(currentRoomId);

    socket.emit("joined_room", {
      roomCode: currentRoomId,
      createdAt: room.createdAt,
      state: {
        isPlaying: room.isPlaying,
        currentTime: getEffectiveTime(room),
        trackUrl: room.trackUrl
      }
    });

    io.to(currentRoomId).emit("room_users", { count: room.users.size });
    io.to(currentRoomId).emit("system_message", {
      text: `انضم ${currentName} إلى الروم`,
      time: new Date().toLocaleTimeString("ar-SA", { hour: "2-digit", minute: "2-digit" })
    });
  });

  socket.on("chat_message", (data) => {
    if (!currentRoomId || !rooms.has(currentRoomId)) return;

    const now = Date.now();
    const prev = lastMsgTime.get(socket.id) || 0;
    if (now - prev < 500) return;
    lastMsgTime.set(socket.id, now);

    const text = typeof data?.text === "string" ? data.text.trim().slice(0, 400) : "";
    const sender = typeof data?.sender === "string" && data.sender.trim()
      ? data.sender.trim().slice(0, 24)
      : currentName;
    if (!text) return;
    currentName = sender;

    io.to(currentRoomId).emit("chat_message", {
      id: `${now}-${socket.id.slice(0, 4)}`,
      sender,
      text,
      time: new Date().toLocaleTimeString("ar-SA", { hour: "2-digit", minute: "2-digit" })
    });
  });

  socket.on("player_action", (payload) => {
    if (!currentRoomId || !rooms.has(currentRoomId)) return;
    if (!payload || typeof payload !== "object") return;

    const now = Date.now();
    const prev = lastPlayerTime.get(socket.id) || 0;
    if (now - prev < 200) return;
    lastPlayerTime.set(socket.id, now);

    const room = rooms.get(currentRoomId);
    if (typeof payload.trackUrl === "string") {
      room.trackUrl = payload.trackUrl.trim().slice(0, 500);
    }
    if (typeof payload.isPlaying === "boolean") {
      room.isPlaying = payload.isPlaying;
    }
    if (typeof payload.currentTime === "number" && !Number.isNaN(payload.currentTime)) {
      room.currentTime = Math.max(0, payload.currentTime);
    }
    room.updatedAt = now;

    socket.to(currentRoomId).emit("sync_state", {
      isPlaying: room.isPlaying,
      currentTime: room.currentTime,
      trackUrl: room.trackUrl
    });
  });

  socket.on("request_sync", () => {
    if (!currentRoomId || !rooms.has(currentRoomId)) return;
    const room = rooms.get(currentRoomId);
    socket.emit("sync_state", {
      isPlaying: room.isPlaying,
      currentTime: getEffectiveTime(room),
      trackUrl: room.trackUrl
    });
  });

  socket.on("disconnect", () => {
    lastMsgTime.delete(socket.id);
    lastPlayerTime.delete(socket.id);
    if (currentRoomId && rooms.has(currentRoomId)) {
      const room = rooms.get(currentRoomId);
      const leavingName = room.users.get(socket.id) || currentName;
      room.users.delete(socket.id);
      io.to(currentRoomId).emit("room_users", { count: room.users.size });
      io.to(currentRoomId).emit("system_message", {
        text: `غادر ${leavingName} الروم`,
        time: new Date().toLocaleTimeString("ar-SA", { hour: "2-digit", minute: "2-digit" })
      });

      if (room.users.size === 0) {
        setTimeout(() => {
          const current = rooms.get(currentRoomId);
          if (current && current.users.size === 0) {
            rooms.delete(currentRoomId);
          }
        }, 5 * 60 * 1000);
      }
    }
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`Server running at http://localhost:${PORT}`);
});