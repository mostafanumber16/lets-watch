(() => {
  const $ = id => document.getElementById(id);
  const qs = new URLSearchParams(location.search);
  const inviteRoom = qs.get("room");
  const cfg = window.FIREBASE_CONFIG;
  const setup = $("setup"), app = $("app"), setupError = $("setupError");
  const video = $("video");
  video.controls = false;
  let auth, db, uid, roomId, userName, localUrl = null;
  let participants = {}, ready = {}, messages = {};
  let applyingRemote = false, started = false, myReady = false, currentDuration = null;
  let unsubs = [];

  const setStatus = s => $("connection").textContent = s;
  const showError = s => setupError.textContent = s;
  const makeRoomId = () => {
    const bytes = new Uint8Array(24); crypto.getRandomValues(bytes);
    return [...bytes].map(x => x.toString(16).padStart(2,"0")).join("");
  };
  const clean = s => String(s || "").trim().slice(0,24);
  const roomRef = path => db.ref(`rooms/${roomId}/${path}`);

  function init() {
    if (!cfg || !cfg.apiKey || cfg.apiKey === "PASTE_API_KEY") {
      showError("تنظیم Firebase کامل نشده؛ فایل راهنما را دنبال کنید.");
      $("createRoom").disabled = true;
      return;
    }
    try {
      firebase.initializeApp(cfg);
      auth = firebase.auth(); db = firebase.database();
      auth.signInAnonymously().then(cred => {
        uid = cred.user.uid;
        setStatus("متصل به سرویس");
      }).catch(e => showError("ورود امن انجام نشد: " + e.message));
    } catch(e) { showError("خطا در راه‌اندازی Firebase: " + e.message); }
  }

  function showApp() {
    setup.classList.add("hidden"); app.classList.remove("hidden");
    $("roomLabel").textContent = roomId;
    $("copyInvite").onclick = async () => {
      const link = `${location.origin}${location.pathname}?room=${roomId}`;
      try { await navigator.clipboard.writeText(link); $("copyInvite").textContent = "کپی شد ✓"; }
      catch { prompt("این لینک دعوت را کپی کن:", link); }
    };
    listenRoom();
  }

  async function enterRoom(create) {
    userName = clean($("displayName").value);
    if (!userName) return showError("اول یک نام نمایشی وارد کن.");
    if (!uid) return showError("هنوز اتصال آماده نشده؛ چند ثانیه صبر کن.");
    roomId = create ? makeRoomId() : inviteRoom;
    if (!roomId || !/^[a-f0-9]{48}$/.test(roomId)) return showError("لینک اتاق معتبر نیست.");
    try {
      const ref = roomRef("participants");
      const snap = await ref.once("value");
      const existing = snap.val() || {};
      const activeOthers = Object.keys(existing).filter(k => k !== uid);
      if (activeOthers.length >= 2) return showError("این اتاق در حال حاضر ظرفیت ندارد.");
      await ref.child(uid).set({name:userName, joinedAt:firebase.database.ServerValue.TIMESTAMP});
      await ref.child(uid).onDisconnect().remove();
      await roomRef(`ready/${uid}`).onDisconnect().remove();
      if (create) history.replaceState({}, "", `${location.pathname}?room=${roomId}`);
      showApp();
    } catch(e) { showError("ورود به اتاق ناموفق بود: " + e.message); }
  }

  function listenRoom() {
    const p = roomRef("participants").on("value", s => {
      participants = s.val() || {};
      renderPeople();
      maybeStart();
    });
    const r = roomRef("ready").on("value", s => {
      ready = s.val() || {};
      renderReady();
      maybeStart();
    });
    const m = roomRef("messages").on("value", s => {
      messages = s.val() || {};
      renderMessages();
    });
    const st = roomRef("state").on("value", s => {
      const v = s.val(); if (!v || v.by === uid) return;
      applyState(v);
    });
    unsubs.push(() => roomRef("participants").off("value",p), () => roomRef("ready").off("value",r), () => roomRef("messages").off("value",m), () => roomRef("state").off("value",st));
  }

  function renderPeople() {
    const list = $("peopleList"); list.innerHTML = "";
    Object.entries(participants).forEach(([id,p]) => {
      const row = document.createElement("div"); row.className = "person";
      const name = document.createElement("span"); name.textContent = p.name || "کاربر";
      const state = document.createElement("span"); state.textContent = id === uid ? "شما" : "آنلاین";
      row.append(name,state); list.append(row);
    });
  }

  function renderReady() {
    const ids = Object.keys(participants);
    const count = ids.filter(id => !!(ready[id] && (ready[id].ready === true || ready[id] === true))).length;
    $("readyStatus").textContent = `${count} از ${ids.length} نفر آماده‌اند. هر دو باید فایل خودشان را انتخاب و تأیید کنند.`;
    $("readyButton").textContent = myReady ? "آمادگی ثبت شد ✓" : "من آماده‌ام";
    $("readyButton").disabled = !video.src || !currentDuration;
  }

  function maybeStart() {
    const ids = Object.keys(participants);
    const allReady = ids.length === 2 && ids.every(id => ready[id] && (ready[id].ready === true || ready[id] === true));
    if (!allReady || started) return;
    // One deterministic coordinator avoids two clients racing to publish "start".
    const coordinator = [...ids].sort()[0];
    if (uid !== coordinator) return;
    const durations = ids.map(id => Number(ready[id].duration)).filter(Number.isFinite);
    if (durations.length === 2 && Math.abs(durations[0] - durations[1]) > 1) {
      $("durationWarning").textContent = "مدت دو ویدیو بیش از یک ثانیه تفاوت دارد؛ فایل‌هایی با مدت یکسان انتخاب کنید.";
      return;
    }
    started = true;
    video.controls = true;
    roomRef("state").set({type:"start", time:0, by:uid, at:firebase.database.ServerValue.TIMESTAMP});
    video.play().catch(()=>{});
  }

  function renderMessages() {
    const box = $("messages"); box.innerHTML = "";
    Object.entries(messages).sort((a,b)=>(a[1].at||0)-(b[1].at||0)).forEach(([id,m]) => {
      const el = document.createElement("div"); el.className = "msg" + (m.uid === uid ? " mine" : "");
      const meta = document.createElement("div"); meta.className = "meta"; meta.textContent = `${m.name || "کاربر"} · ${new Date(m.at || Date.now()).toLocaleTimeString("fa-IR",{hour:"2-digit",minute:"2-digit"})}`;
      const body = document.createElement("div"); body.className = "body"; body.textContent = m.text || "";
      el.append(meta,body); box.append(el);
    });
    box.scrollTop = box.scrollHeight;
  }

  async function sendMessage(text) {
    text = String(text).trim().slice(0,1000); if (!text) return;
    await roomRef("messages").push({uid,name:userName,text,at:firebase.database.ServerValue.TIMESTAMP});
  }

  function sendState(type, time) {
    if (!started || applyingRemote) return;
    roomRef("state").set({type,time:Number(time)||0,by:uid,at:firebase.database.ServerValue.TIMESTAMP});
  }

  function applyState(s) {
    applyingRemote = true;
    if (s.type === "start") {
      started = true;
      video.controls = true;
      if (video.readyState >= 1) { video.currentTime = 0; video.play().catch(()=>{}); }
    } else if (s.type === "play") {
      if (Math.abs(video.currentTime - s.time) > 1.2) video.currentTime = s.time;
      video.play().catch(()=>{});
    } else if (s.type === "pause") {
      if (Math.abs(video.currentTime - s.time) > 1.2) video.currentTime = s.time;
      video.pause();
    } else if (s.type === "seek") {
      video.currentTime = s.time;
    }
    setTimeout(()=>applyingRemote=false,250);
  }

  $("createRoom").onclick = () => enterRoom(true);
  $("joinRoom").onclick = () => enterRoom(false);
  if (inviteRoom) { $("newRoomArea").classList.add("hidden"); $("joinRoomArea").classList.remove("hidden"); }
  $("fileInput").addEventListener("change", e => {
    const file = e.target.files && e.target.files[0]; if (!file) return;
    if (localUrl) URL.revokeObjectURL(localUrl);
    localUrl = URL.createObjectURL(file); video.src = localUrl;
    $("fileName").textContent = file.name;
    $("videoEmpty").classList.add("hidden");
    myReady = false; started = false;
    roomRef(`ready/${uid}`).remove().catch(()=>{});
    video.onloadedmetadata = () => {
      currentDuration = video.duration;
      $("readyButton").disabled = false;
      $("durationWarning").textContent = `مدت ویدیوی شما: ${Math.round(video.duration)} ثانیه. اگر مدت ویدیوی دو نفر متفاوت باشد، همگام‌سازی دقیق ممکن نیست.`;
      renderReady();
    };
  });
  $("readyButton").onclick = async () => {
    if (!video.src) return;
    myReady = true;
    await roomRef(`ready/${uid}`).set({ready:true, duration:currentDuration});
    renderReady();
  };
  $("chatForm").onsubmit = async e => {
    e.preventDefault();
    const input = $("chatInput"); const text = input.value; input.value = "";
    try { await sendMessage(text); } catch(err) { input.value = text; }
  };
  document.querySelectorAll("[data-emoji]").forEach(b => b.onclick = () => {
    $("chatInput").value += b.dataset.emoji; $("chatInput").focus();
  });
  document.querySelectorAll(".tab").forEach(b => b.onclick = () => {
    document.querySelectorAll(".tab").forEach(x=>x.classList.toggle("active",x===b));
    $("chatTab").classList.toggle("hidden",b.dataset.tab!=="chat");
    $("peopleTab").classList.toggle("hidden",b.dataset.tab!=="people");
  });
  video.addEventListener("play",()=>sendState("play",video.currentTime));
  video.addEventListener("pause",()=>sendState("pause",video.currentTime));
  video.addEventListener("seeked",()=>sendState("seek",video.currentTime));
  window.addEventListener("beforeunload",()=>unsubs.forEach(fn=>fn()));
  init();
})();