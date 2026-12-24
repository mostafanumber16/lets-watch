const express = require("express");
const http = require("http");
const WebSocket = require("ws");
const fs = require("fs");
const path = require("path");

const PORT = process.env.PORT || 3000;
const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || "";
const CHAT_ID = process.env.TELEGRAM_CHAT_ID || "";
const ACCESS_CODE = process.env.ACCESS_CODE || "change-this-code";
const PUBLIC_URL = process.env.PUBLIC_URL || "";
const HISTORY_FILE = path.join(__dirname, "messages.json");

const app = express();
app.use(express.json({ limit: "32kb" }));
app.use(express.static(path.join(__dirname, "public")));

function readHistory() {
  try { return JSON.parse(fs.readFileSync(HISTORY_FILE, "utf8")); }
  catch { return []; }
}
let history = readHistory();
function saveMessage(message) {
  history.push(message);
  if (history.length > 2000) history = history.slice(-2000);
  fs.writeFileSync(HISTORY_FILE, JSON.stringify(history, null, 2));
}
function safeText(value, max = 500) {
  return String(value || "").replace(/[<>]/g, "").trim().slice(0, max);
}
async function telegramSend(text) {
  if (!BOT_TOKEN || !CHAT_ID) return;
  const response = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ chat_id: CHAT_ID, text })
  });
  const data = await response.json();
  if (!data.ok) throw new Error(data.description || "Telegram send failed");
}
const server = http.createServer(app);
const wss = new WebSocket.Server({ server });
const clients = new Map();
let state = {
  members: {},
  files: {},
  startVotes: {},
  playback: { status: "paused", currentTime: 0, startAt: 0, updatedAt: Date.now() }
};

function send(ws, data) {
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(data));
}
function broadcast(data) {
  for (const ws of wss.clients) send(ws, data);
}
function publicMembers() {
  return Object.values(state.members).map(({ id, name, ready }) => ({ id, name, ready }));
}
function snapshot(ws) {
  send(ws, { type: "init", members: publicMembers(), files: state.files, playback: state.playback, messages: history.slice(-200) });
}
function memberCount() { return Object.keys(state.members).length; }
function resetVotes() { state.startVotes = {}; }

wss.on("connection", (ws) => {
  let memberId = null;
  ws.on("message", async raw => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return; }
    if (msg.type === "join") {
      const code = safeText(msg.code, 100);
      if (code !== ACCESS_CODE) { send(ws, { type: "error", message: "کد ورود اشتباه است." }); ws.close(); return; }
      if (memberCount() >= 2) {
        const existing = Object.keys(state.members);
        if (!existing.includes(msg.memberId)) { send(ws, { type: "error", message: "ظرفیت دو نفره تکمیل است." }); ws.close(); return; }
      }
      memberId = safeText(msg.memberId, 80) || `member-${Date.now()}`;
      const name = safeText(msg.name, 32) || "Guest";
      clients.set(memberId, ws);
      state.members[memberId] = { id: memberId, name, ready: false };
      snapshot(ws);
      broadcast({ type: "members", members: publicMembers() });
      return;
    }
    if (!memberId || !state.members[memberId]) return;

    if (msg.type === "profile") {
      state.members[memberId].name = safeText(msg.name, 32) || "Guest";
      broadcast({ type: "members", members: publicMembers() });
    }

    if (msg.type === "file") {
      state.files[memberId] = {
        name: safeText(msg.name, 120),
        size: Number(msg.size) || 0,
        duration: Number(msg.duration) || 0,
        type: safeText(msg.mime, 80)
      };
      state.members[memberId].ready = true;
      resetVotes();
      broadcast({ type: "files", files: state.files, members: publicMembers() });
    }

    if (msg.type === "file-cleared") {
      delete state.files[memberId];
      state.members[memberId].ready = false;
      resetVotes();
      broadcast({ type: "files", files: state.files, members: publicMembers() });
    }

    if (msg.type === "start-vote") {
      if (Object.keys(state.files).length < 2) {
        send(ws, { type: "notice", message: "هر دو نفر باید ابتدا فایل ویدیو را انتخاب کنند." });
        return;
      }
      state.startVotes[memberId] = true;
      broadcast({ type: "votes", votes: Object.keys(state.startVotes), members: publicMembers() });
      if (Object.keys(state.startVotes).length >= 2) {
        const startAt = Date.now() + 3000;
        state.playback = { status: "playing", currentTime: Number(msg.currentTime) || 0, startAt, updatedAt: Date.now() };
        broadcast({ type: "scheduled-start", startAt, currentTime: state.playback.currentTime });
        resetVotes();
      }
    }

    if (msg.type === "cancel-vote") {
      resetVotes();
      broadcast({ type: "votes", votes: [], members: publicMembers() });
    }

    if (["play", "pause", "seek"].includes(msg.type)) {
      const currentTime = Math.max(0, Number(msg.currentTime) || 0);
      state.playback = { status: msg.type === "play" ? "playing" : msg.type === "pause" ? "paused" : state.playback.status,
        currentTime, startAt: 0, updatedAt: Date.now() };
      broadcast({ type: "playback", action: msg.type, currentTime, by: memberId });
    }

    if (msg.type === "chat") {
      const text = safeText(msg.text, 500);
      if (!text) return;
      const item = { id: `${Date.now()}-${Math.random().toString(16).slice(2)}`, name: state.members[memberId].name, text, time: Date.now(), source: "site" };
      saveMessage(item);
      broadcast({ type: "chat", message: item });
      try { await telegramSend(`${item.name}: ${item.text}`); }
      catch (e) { send(ws, { type: "notice", message: "پیام در سایت ثبت شد، اما ارسال تلگرام ناموفق بود." }); }
    }
  });

  ws.on("close", () => {
    if (!memberId) return;
    clients.delete(memberId);
    delete state.members[memberId];
    resetVotes();
    broadcast({ type: "members", members: publicMembers() });
    broadcast({ type: "votes", votes: [], members: publicMembers() });
  });
});

app.get("/api/config", (req, res) => res.json({ telegramConfigured: !!(BOT_TOKEN && CHAT_ID) }));
app.get("/api/history", (req, res) => res.json(history.slice(-200)));

let telegramOffset = 0;
async function pollTelegram() {
  if (!BOT_TOKEN || !CHAT_ID) return;
  try {
    const url = `https://api.telegram.org/bot${BOT_TOKEN}/getUpdates?offset=${telegramOffset}&timeout=20&allowed_updates=%5B%22message%22%5D`;
    const response = await fetch(url);
    const data = await response.json();
    if (!data.ok) return;
    for (const update of data.result || []) {
      telegramOffset = update.update_id + 1;
      const m = update.message;
      if (!m || String(m.chat.id) !== String(CHAT_ID) || !m.text || m.from?.is_bot) continue;
      const name = safeText([m.from.first_name, m.from.last_name].filter(Boolean).join(" ") || m.from.username || "Telegram", 32);
      const item = { id: `tg-${m.message_id}`, name, text: safeText(m.text, 500), time: (m.date || Math.floor(Date.now()/1000))*1000, source: "telegram" };
      saveMessage(item);
      broadcast({ type: "chat", message: item });
    }
  } catch (e) {
    console.error("Telegram polling:", e.message);
  }
}
if (BOT_TOKEN && CHAT_ID) {
  console.log("Telegram chat bridge enabled.");
  (async function loop() { while (true) { await pollTelegram(); await new Promise(r => setTimeout(r, 1000)); } })();
} else {
  console.log("Telegram bridge not configured yet. Set TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID.");
}

server.listen(PORT, () => console.log(`Let's Watch running on port ${PORT}`));
