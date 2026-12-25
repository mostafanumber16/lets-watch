/* ============================================================
   Let's Watch — نسخهٔ بازطراحی‌شده
   ساختار دیتابیس (سازگار کامل با نسخهٔ قبل، بدون حذف هیچ داده‌ای):
   rooms/{roomId}/participants/{uid} = { name, joinedAt, online?, lastSeen?, fileSelected? }
   rooms/{roomId}/ready/{uid}        = { ready, duration, ts? }
   rooms/{roomId}/messages/{pushId}  = { uid, name, text, at }        (بدون تغییر)
   rooms/{roomId}/state              = { type, time, by, at, rate? }  (بدون تغییر + rate اختیاری)
   ============================================================ */
(() => {
  "use strict";

  /* ─────────── ابزارهای کوچک ─────────── */
  const $ = id => document.getElementById(id);
  const qs = new URLSearchParams(location.search);
  const inviteRoom = qs.get("room");
  const cfg = window.FIREBASE_CONFIG;
  const SV = () => firebase.database.ServerValue.TIMESTAMP;

  const FA = ["۰","۱","۲","۳","۴","۵","۶","۷","۸","۹"];
  const faNum = s => String(s).replace(/\d/g, d => FA[+d]);
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const fmtTime = sec => {
    if (!Number.isFinite(sec)) return "۰:۰۰";
    sec = Math.max(0, Math.floor(sec));
    const m = Math.floor(sec / 60), s = sec % 60;
    return faNum(`${m}:${String(s).padStart(2, "0")}`);
  };
  const EMOJI_RE = /^(?:[\p{Extended_Pictographic}\u200d\ufe0f\s]{1,20})$/u;

  function toast(text, kind = "", ms = 2600) {
    const el = document.createElement("div");
    el.className = `toast ${kind}`;
    el.textContent = text;
    $("toasts").appendChild(el);
    setTimeout(() => { el.style.opacity = "0"; el.style.transition = "opacity .3s"; }, ms - 300);
    setTimeout(() => el.remove(), ms);
  }

  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); return true; }
    catch (e) {
      try {
        const ta = document.createElement("textarea");
        ta.value = text; ta.style.position = "fixed"; ta.style.opacity = "0";
        document.body.appendChild(ta); ta.select();
        const ok = document.execCommand("copy");
        ta.remove(); return ok;
      } catch (e2) { return false; }
    }
  }

  /* ─────────── وضعیت سراسری ─────────── */
  let db = null;
  let uid = null;
  let roomId = null;
  let userName = "";
  let demoMode = false;

  let localUrl = null;        // آدرس محلی ویدیو (فقط روی همین دستگاه)
  let participants = {};      // uid -> {name, joinedAt, online, lastSeen, fileSelected}
  let ready = {};             // uid -> {ready, duration}
  let msgs = [];              // [{key, m}]
  let msgKeys = new Set();
  let playback = null;        // آخرین وضعیت پخش شناخته‌شده
  let srvOffset = 0;          // اختلاف ساعت سرور Firebase با دستگاه (ms)
  let started = false;        // آیا پخش مشترک آغاز شده؟
  let restoreApplied = false; // آیا پس از refresh به موقعیت برگشتیم؟
  let roomBound = false;
  let netOnline = false;
  let authReady = false;
  let enteringRoom = false;
  let heartTimer = null;
  let driftTimer = null;
  let pendingScroll = false;
  let leaveArmed = false;

  const video = $("video");

  /* ─────────── مراجع دیتابیس ─────────── */
  const roomRef = p => db.ref(`rooms/${roomId}${p ? "/" + p : ""}`);

  /* ─────────── نگاشت خطاها به پیام فارسی ─────────── */
  function faError(e) {
    const code = (e && (e.code || "")) + "";
    const msg = (e && (e.message || "")) + "";
    if (code.includes("unauthorized-domain"))
      return "دامنهٔ این صفحه در Firebase مجاز نیست. برای استفادهٔ واقعی از لینک GitHub Pages وارد شو، یا دامنه را در Firebase Console → Authentication → Settings → Authorized domains اضافه کن.";
    if (code.includes("operation-not-allowed"))
      return "ورود ناشناس در پروژهٔ Firebase فعال نیست: Console → Authentication → Sign-in method → Anonymous را فعال کن.";
    if (code.includes("network"))
      return "اتصال اینترنت برقرار نیست؛ بعداً دوباره تلاش کن.";
    if (code.includes("permission"))
      return "دسترسی به این اتاق داده نشد (ممکن است قوانین امنیتی Firebase محدودکننده باشد).";
    return msg.replace("Firebase: ", "").slice(0, 180) || "خطای نامشخص";
  }

  /* ════════════════════════════════════════════
     راه‌اندازی Firebase و احراز هویت ناشناس
     ════════════════════════════════════════════ */
  function initFirebase() {
    if (!cfg || !cfg.apiKey || cfg.apiKey === "PASTE_API_KEY") {
      entryFail("تنظیم Firebase انجام نشده است. فایل firebase-config.js را مطابق راهنما کامل کن.");
      return;
    }
    if (!window.firebase) {
      entryFail("کتابخانهٔ Firebase بارگذاری نشد؛ اتصال اینترنت را بررسی کن. (برای دیدن ظاهر برنامه، «حالت نمایشی» را باز کن)");
      return;
    }
    try {
      firebase.initializeApp(cfg);
      db = firebase.database();
      firebase.auth().onAuthStateChanged(user => {
        if (user) {
          uid = user.uid;
          authReady = true;
          updateConnectionUI();
          maybeAutoEnter();
        } else {
          authReady = false;
          updateConnectionUI();
        }
      });
      firebase.auth().signInAnonymously().catch(e => {
        entryFail("ورود امن ناموفق بود: " + faError(e));
      });
      db.ref(".info/connected").on("value", s => setNet(!!s.val()));
      // جبران اختلاف ساعت دستگاه با سرور — برای محاسبهٔ دقیق موقعیت پخش
      db.ref(".info/serverTimeOffset").on("value", s => { srvOffset = Number(s.val()) || 0; });
    } catch (e) {
      entryFail("خطا در راه‌اندازی Firebase: " + faError(e));
    }
  }

  function entryFail(msg) {
    $("entryError").textContent = msg;
    $("connText").textContent = "اتصال برقرار نشد";
    connDotClass("dot-bad");
    $("createRoom").disabled = true;
    $("joinRoom").disabled = true;
  }

  function connDotClass(c) {
    $("connDot").className = "dot " + c;
    $("connDot2").className = "dot " + c;
  }
  function updateConnectionUI() {
    const ready = authReady && netOnline;
    connDotClass(ready ? "dot-ok" : "dot-wait");
    if (ready) $("connText").textContent = "اتصال واقعی به Firebase برقرار است";
    else if (authReady) $("connText").textContent = "ورود امن انجام شد؛ در انتظار اتصال دیتابیس…";
    else $("connText").textContent = "در حال احراز هویت با Firebase…";
  }

  function withTimeout(promise, ms = 12000) {
    let timer;
    return Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("درخواست از Firebase بیش از حد طول کشید. اتصال دیتابیس یا قوانین دسترسی را بررسی کنید.")), ms);
      })
    ]).finally(() => clearTimeout(timer));
  }

  /* ════════════════════════════════════════════
     ورود به اتاق / ساخت اتاق
     ════════════════════════════════════════════ */
  const saved = {
    get name() { return localStorage.getItem("lw_name") || ""; },
    get room() { return localStorage.getItem("lw_room") || ""; },
    set(n, r) { localStorage.setItem("lw_name", n); if (r) localStorage.setItem("lw_room", r); },
    clearRoom() { localStorage.removeItem("lw_room"); }
  };

  function targetRoom(create) {
    if (create) {
      const bytes = new Uint8Array(24);
      crypto.getRandomValues(bytes);
      return [...bytes].map(x => x.toString(16).padStart(2, "0")).join("");
    }
    return inviteRoom || saved.room;
  }

  function maybeAutoEnter() {
    if (demoMode || !uid || roomBound) return;
    const t = inviteRoom || saved.room;
    if (!t) return; // هرگز بدون هدف، اتاق جدید نساز
    if (!saved.name || !netOnline) {
      if (!saved.name) $("displayName").value = "";
      return;
    }
    $("displayName").value = saved.name;
    enterRoom(false, t).catch(e => {
      $("entryError").textContent = "ورود مجدد ناموفق بود: " + faError(e);
    });
  }

  function activeIds(excludeMe) {
    return Object.entries(participants)
      .filter(([k, p]) => {
        if (excludeMe && k === uid) return false;
        return p && p.online !== false; // ورودی‌های قدیمی (بدون فیلد online) هم شمرده می‌شوند
      })
      .map(([k]) => k);
  }

  async function enterRoom(create, forcedRoom) {
    if (demoMode || enteringRoom) return;
    userName = ($("displayName").value || "").trim().slice(0, 24);
    if (!userName) { $("entryError").textContent = "اول یک نام نمایشی بنویس."; return; }
    if (!uid || !authReady) { $("entryError").textContent = "احراز هویت Firebase هنوز کامل نشده؛ چند ثانیه صبر کن."; return; }
    if (!netOnline) { $("entryError").textContent = "اتصال واقعی به دیتابیس برقرار نیست؛ وضعیت اتصال را بررسی کن و دوباره بزن."; updateConnectionUI(); return; }

    const r = forcedRoom || targetRoom(create);
    if (!r || !/^[a-f0-9]{48}$/.test(r)) {
      $("entryError").textContent = "لینک دعوت معتبر نیست.";
      return;
    }
    roomId = r;
    $("entryError").textContent = "در حال بررسی اتاق در Firebase…";
    enteringRoom = true;
    const joinButton = create ? $("createRoom") : $("joinRoom");
    const oldLabel = joinButton.textContent;
    joinButton.disabled = true;
    joinButton.textContent = "در حال اتصال…";

    try {
      const snap = await withTimeout(roomRef("participants").once("value"));
      participants = snap.val() || {};

      if (participants[uid]) {
        // ورود مجدد (refresh) — همان عضو قبلی، بدون ساخت عضو تکراری
        await withTimeout(roomRef(`participants/${uid}`).update({ name: userName, online: true, lastSeen: SV(), fileSelected: false }));
        await withTimeout(roomRef(`ready/${uid}`).remove()).catch(() => {});
      } else {
        const others = activeIds(true);
        if (others.length >= 2) {
          $("entryError").textContent = "این اتاق هم‌اکنون دو عضو فعال دارد و ظرفیتش پر است.";
          roomId = null;
          return;
        }
        const entry = { name: userName, joinedAt: Date.now(), online: true, lastSeen: Date.now(), fileSelected: false };
        await withTimeout(roomRef(`participants/${uid}`).set(entry));
      }

      saved.set(userName, roomId);
      if (create && !inviteRoom) history.replaceState({}, "", `${location.pathname}?room=${roomId}`);
      showApp();
      bindRoom();
    } catch (e) {
      const detail = (e && e.message && e.message.includes("بیش از حد طول کشید")) ? e.message : faError(e);
      $("entryError").textContent = "ورود به اتاق ناموفق بود: " + detail;
      roomId = null;
    } finally {
      enteringRoom = false;
      joinButton.disabled = false;
      joinButton.textContent = oldLabel;
    }
  }

  /* ════════════════════════════════════════════
     نمایش صفحهٔ اتاق و اتصال listenerها
     ════════════════════════════════════════════ */
  function showApp() {
    document.body.classList.remove("entry-mode");
    document.body.classList.add("app-mode");
    $("entry").classList.add("hidden");
    $("app").classList.remove("hidden");
    $("menuRoomId").textContent = roomId;
  }

  function bindRoom() {
    if (roomBound) return;
    roomBound = true;

    roomRef("participants").on("value", s => {
      participants = s.val() || {};
      renderReadyUI();
      renderMenuPeople();
      updateSessionChip();
    });

    roomRef("ready").on("value", s => {
      ready = s.val() || {};
      renderReadyUI();
      maybeStart();
    });

    roomRef("state").on("value", s => handleState(s.val()));

    // پیام‌ها: فقط ۳۰۰ پیام آخر برای مصرف اینترنت کم؛ تاریخچهٔ کامل در دیتابیس می‌ماند
    roomRef("messages").limitToLast(300).on("child_added", s => {
      if (msgKeys.has(s.key)) return;
      msgKeys.add(s.key);
      msgs.push({ key: s.key, m: s.val() || {} });
      appendMsg(msgs[msgs.length - 1]);
    });

    // بازیابی وضعیت پس از ورود (refresh / قطعی اینترنت)
    registerDisconnects();
    roomRef("state").once("value").then(s => {
      const v = s.val();
      if (v && v.type) {
        started = true;
        handleState(v);
        if (!fileSelected()) $("restoreHint").classList.remove("hidden");
        renderReadyUI();
      }
    }).catch(() => {});

    startHeartbeat();
    startDriftWatch();
  }

  function setNet(ok) {
    netOnline = ok;
    updateConnectionUI();
    if (ok && authReady) maybeAutoEnter();
    if (!roomBound) return;
    if (ok) {
      $("sessionState").textContent = "متصل به دیتابیس Firebase";
      registerDisconnects();
      // اتصال مجدد: نوشتن حضور + هم‌گام‌سازی مجدد
      roomRef(`participants/${uid}`).update({ online: true, lastSeen: SV() }).catch(() => {});
      roomRef("state").once("value").then(s => {
        const v = s.val();
        if (v && v.type) { started = true; handleState(v); }
      }).catch(() => {});
      if (performance.now() > 8000) toast("اتصال برقرار شد ✓", "ok", 1600);
    } else {
      $("sessionState").textContent = "اتصال دیتابیس قطع است — تلاش مجدد…";
    }
  }

  function registerDisconnects() {
    try {
      roomRef(`participants/${uid}`).onDisconnect().update({ online: false, lastSeen: SV() });
      roomRef(`ready/${uid}`).onDisconnect().remove();
    } catch (e) { /* نادیده */ }
  }

  function startHeartbeat() {
    if (heartTimer) clearInterval(heartTimer);
    heartTimer = setInterval(() => {
      if (demoMode || !netOnline || !roomBound) return;
      roomRef(`participants/${uid}`).update({ lastSeen: SV() }).catch(() => {});
    }, 45000);
  }

  /* ════════════════════════════════════════════
     چت زنده
     ════════════════════════════════════════════ */
  function appendMsg({ key, m }) {
    const box = $("messages");
    const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 80;

    const el = document.createElement("div");
    const mine = m.uid === uid;
    el.className = "msg" + (mine ? " mine" : "");

    const meta = document.createElement("div");
    meta.className = "meta";
    const t = m.at ? new Date(m.at) : new Date();
    meta.textContent = `${mine ? "تو" : (m.name || "کاربر")} · ${t.toLocaleTimeString("fa-IR", { hour: "2-digit", minute: "2-digit" })}`;

    const body = document.createElement("div");
    body.className = "body" + (EMOJI_RE.test((m.text || "").trim()) && (m.text || "").trim() ? " emoji-only" : "");
    body.textContent = m.text || "";

    el.append(meta, body);
    box.appendChild(el);

    if (!pendingScroll) {
      pendingScroll = true;
      requestAnimationFrame(() => {
        pendingScroll = false;
        const b = $("messages");
        if (nearBottom || mine) b.scrollTop = b.scrollHeight;
      });
    }
  }

  async function sendMessage(text) {
    text = (text || "").trim().slice(0, 1000);
    if (!text) return;
    try {
      if (demoMode) { demoEcho(text); return; }
      await roomRef("messages").push({ uid, name: userName, text, at: SV() });
    } catch (e) {
      $("chatInput").value = text;
      toast("ارسال پیام ناموفق بود؛ دوباره تلاش کن", "err");
    }
  }

  /* ════════════════════════════════════════════
     موتور همگام‌سازی پخش (ضدحلقه)
     فقط کنش‌های واقعی کاربر در دیتابیس نوشته می‌شوند؛
     رویدادهای برنامه‌ای ویدیو هرگز state نمی‌نویسند.
     ════════════════════════════════════════════ */
  const fileSelected = () => !!video.src && Number.isFinite(video.duration);

  function expectedPos() {
    if (!playback) return 0;
    const t = Number(playback.time) || 0;
    if (playback.type === "play" || playback.type === "start") {
      // پخش در جریان است: موقعیت = نقطهٔ شروع + زمانِ سپری‌شده از لحظهٔ ثبت روی سرور
      return t + Math.max(0, (Date.now() + srvOffset - (Number(playback.at) || 0)) / 1000);
    }
    return t;
  }

  function mirrorLocal(type, time) {
    playback = { type, time: Number(time) || 0, at: Date.now() + srvOffset, by: uid, rate: 1 };
  }

  function writeState(type, time, force = false) {
    if (demoMode) { demoSync(type, time); return; }
    if ((!started && !force) || !roomBound) return;
    mirrorLocal(type, time);
    roomRef("state").set({ type, time: Number(time) || 0, rate: 1, by: uid, at: SV() })
      .catch(e => toast("ثبت وضعیت پخش ناموفق بود", "err", 1800));
  }

  function handleState(v) {
    if (!v || !v.type) return;
    if (v.by === uid) {
      // نوشتهٔ خودم؛ کنش محلی انجام شده — فقط مرجع را با زمان دقیق سرور به‌روز کن
      if (!playback || playback.by !== uid || !Number(playback.at)) playback = v;
      updateSessionChip();
      return;
    }
    playback = v;
    started = true;

    const ready2 = fileSelected();
    if (v.type === "start") {
      if (ready2) { try { video.currentTime = expectedPos(); } catch (e) {} video.play().catch(() => {}); }
    } else if (v.type === "play") {
      if (ready2) {
        const exp = expectedPos();
        if (Math.abs(video.currentTime - exp) > 1.2) { try { video.currentTime = exp; } catch (e) {} }
        video.play().catch(() => {});
      }
    } else if (v.type === "pause") {
      if (ready2) {
        const exp = expectedPos();
        if (Math.abs(video.currentTime - exp) > 1.2) { try { video.currentTime = exp; } catch (e) {} }
        video.pause();
      }
    } else if (v.type === "seek") {
      if (ready2) { try { video.currentTime = expectedPos(); } catch (e) {} }
    }
    updateSessionChip();
    renderReadyUI();
  }

  // پایش رانش: هر ۴ ثانیه اگر اختلاف > ۱.۵ ثانیه بود، بی‌صدا اصلاح محلی (بدون نوشتن در دیتابیس)
  function startDriftWatch() {
    if (driftTimer) clearInterval(driftTimer);
    driftTimer = setInterval(() => {
      if (demoMode || !started || !playback) return;
      if ((playback.type !== "play" && playback.type !== "start") || video.paused || !fileSelected()) return;
      const exp = expectedPos();
      if (Math.abs(video.currentTime - exp) > 1.5) {
        try { video.currentTime = exp; } catch (e) {}
      }
    }, 4000);
  }

  /* ── کنش‌های کاربر روی کنترل‌ها ── */
  function doPlay() {
    if (!fileSelected()) { toast("اول ویدیو را از گوشی انتخاب کن"); return; }
    if (!started) { toast("پخش مشترک هنوز تأیید نشده؛ اول «من آماده‌ام» را بزن"); return; }
    writeState("play", video.currentTime);
    video.play().catch(() => {});
  }
  function doPause() {
    if (!fileSelected()) return;
    writeState("pause", video.currentTime);
    video.pause();
  }
  function doSeek(target) {
    if (!fileSelected()) return;
    if (!started) { toast("پخش مشترک هنوز شروع نشده"); return; }
    target = clamp(target, 0, video.duration || 0);
    try { video.currentTime = target; } catch (e) {}
    writeState("seek", target);
  }

  /* ════════════════════════════════════════════
     آمادگی و شروع دوطرفهٔ پخش
     ════════════════════════════════════════════ */
  function maybeStart() {
    if (demoMode) return;
    if (started || !roomBound) return;
    const act = activeIds(false);
    if (act.length !== 2) return;
    const allReady = act.every(id => ready[id] && ready[id].ready === true);
    if (!allReady) return;
    // هماهنگ‌کنندهٔ قطعی (کوچک‌ترین uid) فقط یک‌بار فرمان start را می‌نویسد
    const coordinator = [...act].sort()[0];
    if (uid !== coordinator) return;
    started = true;
    writeState("start", 0, true);
    if (fileSelected()) {
      try { video.currentTime = 0; } catch (e) {}
      video.play().catch(() => {});
    }
    renderReadyUI();
    updateSessionChip();
  }

  async function pressReady() {
    if (!fileSelected()) { toast("اول ویدیو را انتخاب کن"); return; }
    if (started) return;
    try {
      if (demoMode) { demoReadyMine(); return; }
      await roomRef(`ready/${uid}`).set({ ready: true, duration: Math.round(video.duration) || 0, ts: SV() });
      renderReadyUI();
    } catch (e) {
      toast("ثبت آمادگی ناموفق بود: " + faError(e), "err");
    }
  }
  $("readyBtn").addEventListener("click", pressReady);

  /* ════════════════════════════════════════════
     انتخاب فایل ویدیو (فقط محلی — بدون آپلود)
     ════════════════════════════════════════════ */
  $("fileInput").addEventListener("change", e => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    if (localUrl) URL.revokeObjectURL(localUrl);
    localUrl = URL.createObjectURL(file);
    video.src = localUrl;
    $("videoBox").classList.add("has-file");
    $("videoEmpty").classList.add("hidden");
    $("restoreHint").classList.add("hidden");
    $("fileName").textContent = file.name;

    restoreApplied = false;
    if (!demoMode && roomBound) {
      roomRef(`ready/${uid}`).remove().catch(() => {});
      roomRef(`participants/${uid}/fileSelected`).set(true).catch(() => {});
    }
    demoFilePicked();

    video.onloadedmetadata = () => {
      $("videoBox").classList.add("has-file");
      $("playBtn").disabled = false;
      $("backBtn").disabled = false;
      $("fwdBtn").disabled = false;
      $("seekBar").disabled = false;
      $("fsBtn").disabled = false;
      updateSeekUI();
      // پس از refresh در میانهٔ پخش: رفتن مستقیم به موقعیت جاری
      if (started && playback && !restoreApplied) {
        restoreApplied = true;
        applyCurrentPlayback();
      }
      checkDurationMismatch();
      renderReadyUI();
    };
  });

  function applyCurrentPlayback() {
    if (!playback) return;
    try {
      if (playback.type === "pause") { video.currentTime = playback.time; video.pause(); }
      else { video.currentTime = expectedPos(); if (playback.type !== "pause") video.play().catch(() => {}); }
    } catch (e) {}
  }

  let partnerDuration = null;
  let durationMismatch = false;
  function checkDurationMismatch() {
    durationMismatch = !!(partnerDuration && video.duration && Math.abs(partnerDuration - video.duration) > 1);
    return durationMismatch;
  }

  /* ════════════════════════════════════════════
     رابط کاربری: وضعیت‌ها، افراد، چیپ وضعیت
     ════════════════════════════════════════════ */
  function renderReadyUI() {
    const act = activeIds(false);
    const readyCount = act.filter(id => ready[id] && ready[id].ready === true).length;
    const myReady = !!(ready[uid] && ready[uid].ready === true);
    const bothFiles = act.every(id => participants[id] && participants[id].fileSelected) && act.length === 2;
    const otherId = act.find(id => id !== uid);
    if (otherId && ready[otherId] && Number.isFinite(Number(ready[otherId].duration)) && Number(ready[otherId].duration) > 0) {
      partnerDuration = Number(ready[otherId].duration);
      checkDurationMismatch();
    }
    if (fileSelected() && video.duration) checkDurationMismatch();

    $("readyCount").textContent = `از ${faNum(act.length)} نفر، ${faNum(Math.min(readyCount, act.length))} نفر آماده‌اند`;
    $("readyBtn").textContent = myReady ? "آمادگی ثبت شد ✓" : "من آماده‌ام";
    $("readyBtn").classList.toggle("done", myReady);
    $("readyBtn").disabled = myReady || !fileSelected() || started;

    if (started) {
      $("readyHint").textContent = "پخش مشترک فعال است؛ با کنترل‌های ویدیو پخش/توقف و جلو/عقب را برای هر دو نفر تغییر بده.";
    } else if (durationMismatch && fileSelected()) {
      $("readyHint").textContent = `مدت دو ویدیو حدود ${faNum(Math.round(Math.abs(partnerDuration - video.duration)))} ثانیه تفاوت دارد؛ پایان یکی زودتر تمام می‌شود ولی پخش همگام است. (مانع شروع نیست)`;
    } else if (act.length < 2) {
      $("readyHint").textContent = "در انتظار ورود نفر دوم با لینک دعوت…";
    } else if (!bothFiles) {
      $("readyHint").textContent = "هر دو نفر باید ویدیوی خودشان را از گوشی انتخاب کنند (نام و حجم فایل لازم نیست یکسان باشد).";
    } else if (readyCount < 2) {
      $("readyHint").textContent = "ویدیوها انتخاب شدند؛ هر دو نفر «من آماده‌ام» را بزنند تا پخش مشترک شروع شود.";
    } else {
      $("readyHint").textContent = "هر دو آماده‌اید! پخش مشترک در حال شروع است…";
    }
  }

  function updateSessionChip() {
    const el = $("sessionState");
    if (!netOnline) return; // متن قطعی توسط setNet نوشته می‌شود
    if (!started) {
      const act = activeIds(false);
      el.textContent = act.length < 2 ? "در انتظار کاربر دوم" : "در انتظار آمادگی دو نفر";
    } else if (!fileSelected()) {
      el.textContent = "پخش فعال — ویدیو را انتخاب کن";
    } else {
      el.textContent = video.paused ? "پخش متوقف" : "در حال پخش مشترک";
    }
  }

  function renderMenuPeople() {
    const box = $("menuPeople");
    box.innerHTML = "";
    const entries = Object.entries(participants);
    const hostId = entries.map(([k, p]) => [k, p && p.joinedAt || 0]).sort((a, b) => a[1] - b[1]).map(x => x[0])[0];
    entries.forEach(([id, p]) => {
      const row = document.createElement("div");
      row.className = "person";
      const name = document.createElement("span");
      name.className = "who";
      name.textContent = (p && p.name) || "کاربر";
      const tag = document.createElement("span");
      tag.className = "tag";
      if (id === uid) tag.textContent = "تو";
      else if (id === hostId) tag.textContent = "میزبان";
      else tag.textContent = (p && p.online !== false) ? "آنلاین" : "آفلاین";
      const v = document.createElement("span");
      v.className = "vtag";
      if (p && p.fileSelected) v.textContent = "ویدیو ✓";
      row.append(v, tag, name);
      box.appendChild(row);
    });
    const rd = Object.entries(ready).filter(([k, v]) => v && v.ready === true).map(([k]) => participants[k] && participants[k].name || "کاربر");
    if (rd.length) {
      const line = document.createElement("div");
      line.className = "tiny";
      line.textContent = "آماده: " + rd.join(" ، ");
      box.appendChild(line);
    }
  }

  /* ── کنترل‌های سفارشی ویدیو ── */
  function updateSeekUI() {
    if (!Number.isFinite(video.duration) || !video.duration) return;
    if (!seekDragging) $("seekBar").value = Math.round((video.currentTime / video.duration) * 1000);
    $("timeLabel").textContent = `${fmtTime(video.currentTime)} / ${fmtTime(video.duration)}`;
  }
  let seekDragging = false;
  video.addEventListener("timeupdate", updateSeekUI);
  video.addEventListener("progress", () => { /* بافر — بدون کنش */ });
  video.addEventListener("waiting", () => $("videoBuffer").classList.remove("hidden"));
  video.addEventListener("playing", () => { $("videoBuffer").classList.add("hidden"); updateSessionChip(); });
  video.addEventListener("canplay", () => $("videoBuffer").classList.add("hidden"));
  video.addEventListener("play", () => { $("playBtn").textContent = "⏸"; updateSessionChip(); });
  video.addEventListener("pause", () => { $("playBtn").textContent = "▶"; updateSessionChip(); });
  video.addEventListener("ended", () => {
    $("playBtn").textContent = "▶";
    if (started && !demoMode) writeState("pause", video.duration || 0);
    toast("ویدیو به پایان رسید");
  });

  $("playBtn").addEventListener("click", () => { video.paused ? doPlay() : doPause(); });
  $("backBtn").addEventListener("click", () => doSeek(video.currentTime - 10));
  $("fwdBtn").addEventListener("click", () => doSeek(video.currentTime + 10));
  $("seekBar").addEventListener("input", () => {
    seekDragging = true;
    if (Number.isFinite(video.duration) && video.duration) {
      const t = ($("seekBar").value / 1000) * video.duration;
      $("timeLabel").textContent = `${fmtTime(t)} / ${fmtTime(video.duration)}`;
    }
  });
  $("seekBar").addEventListener("change", () => {
    seekDragging = false;
    if (Number.isFinite(video.duration) && video.duration) {
      doSeek(($("seekBar").value / 1000) * video.duration);
    }
  });

  $("videoBox").addEventListener("click", e => {
    if (e.target.closest("label") || e.target.closest("button") || e.target.closest("input") || e.target.closest(".restore-hint")) return;
    if (!fileSelected() || !started) return;
    video.paused ? doPlay() : doPause();
  });

  $("fsBtn").addEventListener("click", async () => {
    try {
      if (!document.fullscreenElement) {
        await $("videoBox").requestFullscreen({ navigationUI: "hide" });
        try { if (screen.orientation && screen.orientation.lock) await screen.orientation.lock("landscape"); } catch (e) {}
      } else {
        await document.exitFullscreen();
      }
    } catch (e) { toast("مرورگر اجازهٔ تمام‌صفحه نداد", "err", 1800); }
  });

  document.addEventListener("fullscreenchange", () => {
    $("fsBtn").textContent = document.fullscreenElement ? "⛶✕" : "⛶";
  });

  /* ── چت: فرم و ایموجی ── */
  $("chatForm").addEventListener("submit", e => {
    e.preventDefault();
    const inp = $("chatInput");
    const t = inp.value;
    inp.value = "";
    sendMessage(t);
  });
  document.querySelectorAll("[data-emoji]").forEach(b => {
    b.addEventListener("click", () => {
      $("chatInput").value += b.dataset.emoji;
      $("chatInput").focus();
    });
  });

  /* ════════════════════════════════════════════
     منوی سه‌نقطه‌ای
     ════════════════════════════════════════════ */
  function openMenu() { renderMenuPeople(); $("nameEdit").value = userName; $("menu").classList.remove("hidden"); $("menuBackdrop").classList.remove("hidden"); }
  function closeMenu() { $("menu").classList.add("hidden"); $("menuBackdrop").classList.add("hidden"); leaveArmed = false; $("menuLeave").textContent = "خروج از اتاق"; }
  $("menuBtn").addEventListener("click", openMenu);
  $("menuClose").addEventListener("click", closeMenu);
  $("menuBackdrop").addEventListener("click", closeMenu);

  // شناسهٔ اتاق را از وضعیت فعلی یا ذخیرهٔ محلی پیدا می‌کنیم؛ هرگز null را وارد لینک نمی‌کنیم.
  async function getShareableRoomId() {
    if (demoMode || !db || !uid) return null;
    const valid = value => typeof value === "string" && /^[a-f0-9]{48}$/.test(value);
    const candidates = [...new Set([roomId, saved.room, inviteRoom].filter(valid))];
    for (const id of candidates) {
      try {
        const snap = await withTimeout(db.ref(`rooms/${id}/participants/${uid}`).once("value"));
        if (snap.exists()) return id; // فقط اتاقی که این کاربر واقعاً عضو آن است
      } catch (e) {
        console.warn("Could not verify invite room", e);
        return null;
      }
    }
    return null;
  }

  $("menuCopyId").addEventListener("click", async () => {
    const id = await getShareableRoomId();
    if (!id) { toast("شناسهٔ اتاق پیدا نشد؛ یک‌بار از صفحهٔ ورود دوباره وارد روم شو.", "err", 3200); return; }
    (await copyText(id)) ? toast("شناسهٔ اتاق کپی شد", "ok", 1500) : prompt("شناسهٔ اتاق را کپی کن:", id);
  });
  $("menuCopyInvite").addEventListener("click", async () => {
    const id = await getShareableRoomId();
    if (!id) { toast("روم فعلی تأیید نشد؛ لینک دعوت ساخته نشد. از صفحهٔ ورود دوباره وارد همان روم شو.", "err", 3800); return; }
    const link = `${location.origin}${location.pathname}?room=${encodeURIComponent(id)}`;
    (await copyText(link)) ? toast("لینک دعوت کپی شد ✓ برای دوستت بفرست", "ok") : prompt("این لینک دعوت را کپی کن:", link);
  });

  $("menuSaveName").addEventListener("click", async () => {
    const n = ($("nameEdit").value || "").trim().slice(0, 24);
    if (!n) { toast("نام نمی‌تواند خالی باشد", "err"); return; }
    userName = n;
    saved.set(n, roomId);
    if (!demoMode) await roomRef(`participants/${uid}/name`).set(n).catch(() => toast("ذخیرهٔ نام ناموفق بود", "err"));
    toast("نام تو به «" + n + "» تغییر کرد", "ok", 1800);
    closeMenu();
  });

  $("menuLandscape").addEventListener("click", async () => {
    try {
      if (!document.fullscreenElement) await document.documentElement.requestFullscreen({ navigationUI: "hide" });
      if (screen.orientation && screen.orientation.lock) await screen.orientation.lock("landscape");
      toast("حالت افقی فعال شد", "ok");
      closeMenu();
    } catch (e) {
      toast("مرورگر اجازهٔ قفل جهت نداد؛ گوشی را دستی بچرخان", "", 2200);
    }
  });

  $("menuResync").addEventListener("click", async () => {
    if (demoMode) { toast("در حالت نمایشی همیشه همگام است :)", "ok"); return; }
    try {
      const s = await roomRef("state").once("value");
      const v = s.val();
      if (v && v.type) {
        playback = v;
        started = true;
        applyCurrentPlayback();
        toast("به وضعیت فعلی دوستت همگام شدی ✓", "ok");
      } else {
        toast("پخشی در جریان نیست", "", 1800);
      }
    } catch (e) { toast("همگام‌سازی ناموفق بود", "err"); }
    closeMenu();
  });

  $("menuLeave").addEventListener("click", async () => {
    if (!leaveArmed) {
      leaveArmed = true;
      $("menuLeave").textContent = "مطمئنی؟ دوباره بزن تا خارج شوی";
      setTimeout(() => { leaveArmed = false; $("menuLeave").textContent = "خروج از اتاق"; }, 4000);
      return;
    }
    try {
      if (!demoMode) {
        roomRef(`participants/${uid}`).onDisconnect().cancel();
        roomRef(`ready/${uid}`).onDisconnect().cancel();
        await roomRef(`ready/${uid}`).remove().catch(() => {});
        await roomRef(`participants/${uid}`).remove().catch(() => {});
      }
      saved.clearRoom();
      location.href = location.pathname;
    } catch (e) { toast("خروج ناموفق بود", "err"); }
  });

  /* ════════════════════════════════════════════
     بنر چرخاندن گوشی (فقط حالت عمودی)
     ════════════════════════════════════════════ */
  const mq = matchMedia("(orientation: portrait)");
  function checkRotate() {
    const show = mq.matches && document.body.classList.contains("app-mode") && !localStorage.getItem("lw_rot_off");
    $("rotateHint").classList.toggle("hidden", !show);
  }
  $("rotateDismiss").addEventListener("click", () => { localStorage.setItem("lw_rot_off", "1"); checkRotate(); });
  mq.addEventListener ? mq.addEventListener("change", checkRotate) : mq.addListener(checkRotate);
  setInterval(checkRotate, 1200);

  /* ════════════════════════════════════════════
     صفحهٔ ورود: دکمه‌ها
     ════════════════════════════════════════════ */
  $("createRoom").addEventListener("click", () => enterRoom(true));
  $("joinRoom").addEventListener("click", () => enterRoom(false));

  if (inviteRoom) {
    $("createRoom").classList.add("hidden");
    $("joinRoom").classList.remove("hidden");
    $("joinBanner").classList.remove("hidden");
  }

  /* ════════════════════════════════════════════
     حالت نمایشی — بدون هیچ اتصال واقعی، فقط برای دیدن ظاهر
     ════════════════════════════════════════════ */
  const demo = { partnerUid: "demo-partner-0000000000000000000000000000" };

  $("demoBtn").addEventListener("click", () => {
    demoMode = true;
    userName = ($("displayName").value || "").trim().slice(0, 24) || "کاربر نمایشی";
    roomId = "demo";
    $("menuRoomId").textContent = "demo (نمایشی)";
    showApp();
    roomBound = true;
    connDotClass("dot-ok");
    $("connText").textContent = "حالت نمایشی";
    participants = {};
    setTimeout(() => {
      participants[demo.partnerUid] = { name: "دوست نمایشی", joinedAt: 1, online: true, fileSelected: false };
      renderMenuPeople(); renderReadyUI(); updateSessionChip();
      demoSay("سلام! من دوست نمایشی هستم 🙂 اینجا فقط ظاهر برنامه را می‌بینی؛ چیز واقعی ارسال نمی‌شود.");
    }, 800);
    setTimeout(() => { if (participants[demo.partnerUid]) { participants[demo.partnerUid].fileSelected = true; renderMenuPeople(); renderReadyUI(); } }, 3200);
    setTimeout(() => demoReady(), 5200);
  });

  function demoSay(text) {
    const m = { uid: demo.partnerUid, name: "دوست نمایشی", text, at: Date.now() };
    msgs.push({ key: "d" + Date.now(), m });
    appendMsg(msgs[msgs.length - 1]);
  }
  function demoEcho(text) { setTimeout(() => demoSay(text), 1200); }

  function demoReady() {
    if (!participants[demo.partnerUid]) return;
    ready[demo.partnerUid] = { ready: true, duration: 120 };
    renderReadyUI();
  }
  function demoReadyMine() {
    ready[uid] = { ready: true, duration: Math.round(video.duration) || 0 };
    renderReadyUI();
  }
  function demoFilePicked() {
    if (!demoMode) return;
    let tries = 0;
    const iv = setInterval(() => {
      tries++;
      if (started) { clearInterval(iv); restoreApplied = true; applyCurrentPlayback(); return; }
      if (fileSelected() && ready[demo.partnerUid] && ready[demo.partnerUid].ready) {
        clearInterval(iv);
        setTimeout(() => {
          started = true;
          handleState({ type: "start", time: 0, by: demo.partnerUid, at: Date.now() + srvOffset });
          demoSay("(نمایشی) دوستت پخش مشترک را شروع کرد 🍿");
          renderReadyUI(); updateSessionChip();
        }, 600);
      }
      if (tries > 40) clearInterval(iv);
    }, 300);
  }
  function demoSync(type, time) {
    mirrorLocal(type, time);
    const label = type === "play" ? "پخش را شروع کرد" : type === "pause" ? "پخش را متوقف کرد" : type === "seek" ? "ویدیو را جابه‌جا کرد" : "شروع کرد";
    setTimeout(() => demoSay("(نمایشی) دوستت " + label), 700);
  }

  /* ─────────── شروع ─────────── */
  $("displayName").value = saved.name;
  initFirebase();
  checkRotate();
})();
