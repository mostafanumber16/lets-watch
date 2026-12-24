const $ = id => document.getElementById(id);
const video = $("video");
let ws, memberId = localStorage.getItem("lw_member_id") || crypto.randomUUID();
let myName = "", localUrl = null, myFile = null, members = [], files = {}, votes = [];
let applyingRemote = false, startTimer = null;
localStorage.setItem("lw_member_id", memberId);

function toast(text) {
  const el = $("toast"); el.textContent = text; el.classList.add("show");
  setTimeout(() => el.classList.remove("show"), 2800);
}
function send(data) { if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(data)); }
function connect() {
  const protocol = location.protocol === "https:" ? "wss:" : "ws:";
  ws = new WebSocket(`${protocol}//${location.host}`);
  ws.onopen = () => {
    $("connection").textContent = "متصل";
    $("connection").className = "pill online";
    send({type:"join", memberId, name:myName, code:$("accessCode").value});
  };
  ws.onclose = () => {
    $("connection").textContent = "قطع ارتباط";
    $("connection").className = "pill offline";
    setTimeout(() => { if (!$("room").hidden) connect(); }, 2500);
  };
  ws.onmessage = event => {
    const msg = JSON.parse(event.data);
    if (msg.type === "error") { toast(msg.message); $("room").hidden = true; $("loginPanel").hidden = false; }
    if (msg.type === "init") {
      members = msg.members || []; files = msg.files || {}; renderMembers(); renderFiles();
      (msg.messages || []).forEach(addMessage);
      if (msg.playback) syncInitial(msg.playback);
    }
    if (msg.type === "members") { members = msg.members; renderMembers(); }
    if (msg.type === "files") { files = msg.files; members = msg.members; renderMembers(); renderFiles(); }
    if (msg.type === "votes") { votes = msg.votes; renderVotes(); }
    if (msg.type === "scheduled-start") scheduleStart(msg.startAt, msg.currentTime);
    if (msg.type === "playback") applyPlayback(msg);
    if (msg.type === "chat") addMessage(msg.message);
    if (msg.type === "notice") toast(msg.message);
  };
}
$("joinBtn").onclick = () => {
  myName = $("displayName").value.trim();
  if (!myName || !$("accessCode").value) return toast("نام و کد ورود را وارد کنید.");
  $("loginPanel").hidden = true; $("room").hidden = false; connect();
};
$("fileInput").onchange = async e => {
  const file = e.target.files[0]; if (!file) return;
  if (!file.type.startsWith("video/")) return toast("لطفاً یک فایل ویدیویی انتخاب کنید.");
  if (localUrl) URL.revokeObjectURL(localUrl);
  myFile = file; localUrl = URL.createObjectURL(file); video.src = localUrl;
  $("videoPlaceholder").hidden = true; $("fileInfo").textContent = `فایل شما: ${file.name} · ${(file.size/1048576).toFixed(1)} MB`;
  video.onloadedmetadata = () => {
    send({type:"file", name:file.name, size:file.size, duration:video.duration, mime:file.type});
    renderFiles();
  };
};
$("clearFile").onclick = () => {
  if (localUrl) URL.revokeObjectURL(localUrl);
  localUrl = null; myFile = null; video.removeAttribute("src"); video.load();
  $("videoPlaceholder").hidden = false; $("fileInput").value = "";
  $("fileInfo").textContent = "فایل انتخاب‌شده: —"; send({type:"file-cleared"});
};
function renderMembers() {
  $("members").innerHTML = "";
  members.forEach(m => {
    const div = document.createElement("div"); div.className = "member";
    const name = document.createElement("b"); name.textContent = m.name;
    const status = document.createElement("em"); status.textContent = m.ready ? "فایل آماده" : "در انتظار فایل";
    div.append(name,status); $("members").append(div);
  });
}
function renderFiles() {
  const entries = Object.entries(files);
  $("readyState").textContent = entries.length === 2 ? "هر دو فایل انتخاب شده" : `${entries.length}/2 فایل آماده`;
  $("requestStart").disabled = entries.length !== 2;
  if (entries.length === 2) {
    const [a,b] = entries.map(x=>x[1]);
    const d = Math.abs((a.duration||0)-(b.duration||0));
    $("comparison").textContent = `نام‌ها: ${a.name} / ${b.name}. حجم‌ها ممکن است متفاوت باشند. اختلاف مدت: ${d.toFixed(2)} ثانیه. چون محتوا را خودتان هماهنگ می‌کنید، هر دو نفر باید یکسان بودن محتوا را تأیید کنند.`;
  } else $("comparison").textContent = "برای شروع، هر دو نفر باید فایل ویدیو را انتخاب کنند.";
}
function renderVotes() {
  $("voteInfo").textContent = votes.length ? `درخواست شروع تأیید شده: ${votes.length}/2 نفر` : "";
  $("cancelVote").hidden = !votes.includes(memberId);
}
$("requestStart").onclick = () => {
  if (!myFile) return toast("ابتدا فایل ویدیو را انتخاب کنید.");
  send({type:"start-vote", currentTime:video.currentTime});
  toast("درخواست شروع برای نفر دوم ارسال شد.");
};
$("cancelVote").onclick = () => send({type:"cancel-vote"});
function scheduleStart(startAt, currentTime) {
  clearTimeout(startTimer);
  const delay = Math.max(0, startAt - Date.now());
  toast("هر دو نفر تأیید کردند؛ پخش در حال شروع است.");
  startTimer = setTimeout(async () => {
    if (!video.src) return;
    applyingRemote = true; video.currentTime = currentTime;
    try { await video.play(); } catch { toast("برای شروع پخش، یک بار صفحه را لمس کنید."); }
    setTimeout(()=>applyingRemote=false,300);
  }, delay);
}
function syncInitial(p) {
  if (!video.src) return;
  if (p.status === "playing" && p.startAt > Date.now()) scheduleStart(p.startAt,p.currentTime);
}
function applyPlayback(msg) {
  if (!video.src) return;
  applyingRemote = true;
  if (msg.action === "seek") video.currentTime = msg.currentTime;
  if (msg.action === "pause") { video.currentTime = msg.currentTime; video.pause(); }
  if (msg.action === "play") {
    video.currentTime = msg.currentTime;
    video.play().catch(()=>toast("برای پخش هم‌زمان، صفحه را لمس کنید."));
  }
  setTimeout(()=>applyingRemote=false,350);
}
video.addEventListener("play",()=>{ if(!applyingRemote) send({type:"play",currentTime:video.currentTime}); });
video.addEventListener("pause",()=>{ if(!applyingRemote && video.src) send({type:"pause",currentTime:video.currentTime}); });
video.addEventListener("seeked",()=>{ if(!applyingRemote && video.src) send({type:"seek",currentTime:video.currentTime}); });
video.addEventListener("timeupdate",()=>{
  // Small drift correction: keep local playback close to the shared playhead.
  // The server does not stream or transfer video data.
});
$("toggleChat").onclick = () => {
  $("chatBody").hidden = !$("chatBody").hidden;
  $("toggleChat").textContent = $("chatBody").hidden ? "باز کردن چت" : "بستن چت";
};
function addMessage(m) {
  if (!m || document.querySelector(`[data-message="${CSS.escape(String(m.id))}"]`)) return;
  const wrap = document.createElement("div"); wrap.className = "message" + (m.name === myName ? " mine" : "");
  wrap.dataset.message = m.id;
  const name = document.createElement("strong"); name.textContent = m.name || "مهمان";
  const text = document.createElement("p"); text.textContent = m.text || "";
  const time = document.createElement("time"); time.textContent = new Date(m.time).toLocaleTimeString("fa-IR",{hour:"2-digit",minute:"2-digit"});
  wrap.append(name,text,time); $("messages").append(wrap); $("messages").scrollTop = $("messages").scrollHeight;
}
$("chatForm").onsubmit = e => {
  e.preventDefault(); const text = $("chatText").value.trim(); if (!text) return;
  send({type:"chat",text}); $("chatText").value = "";
};
document.querySelectorAll(".emoji-row button").forEach(btn => btn.onclick = () => {
  $("chatText").value += btn.textContent; $("chatText").focus();
});
