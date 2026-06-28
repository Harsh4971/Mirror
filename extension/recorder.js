const BACKEND = "http://localhost:8000";

const startBtn = document.getElementById("start");
const stopBtn  = document.getElementById("stop");
const statusEl = document.getElementById("status");
const resultEl = document.getElementById("result");

let startTime = null, timerInterval = null;

// ── Timer (wall-clock anchored, survives tab switches) ────────────────────────

function formatTime(ms) {
  const s = Math.floor(ms / 1000);
  return String(Math.floor(s / 60)).padStart(2, "0") + ":" + String(s % 60).padStart(2, "0");
}

function updateTimer() {
  if (startTime === null) return;
  setStatus("● Recording  " + formatTime(Date.now() - startTime), true);
}

function onBeforeUnload(e) {
  e.preventDefault();
  e.returnValue = "";
}

document.addEventListener("visibilitychange", updateTimer);
window.addEventListener("focus", updateTimer);

function setStatus(text, recording = false) {
  statusEl.textContent = text;
  statusEl.className = recording ? "rec" : "";
}

// ── Capture controls ──────────────────────────────────────────────────────────

startBtn.addEventListener("click", async () => {
  // v1: capture the Google Meet tab only. If there isn't one, show a hint.
  const [meetTab] = await chrome.tabs.query({ url: "*://meet.google.com/*" });
  if (!meetTab) {
    setStatus("Open your Google Meet tab first, then click Start recording.");
    return;
  }

  startBtn.disabled = true;
  setStatus("Starting capture…");

  const resp = await chrome.runtime.sendMessage({
    type: "start-capture",
    targetTabId: meetTab.id,
  }).catch(() => null);

  if (!resp?.ok) {
    setStatus("Couldn't start capture: " + (resp?.error ?? "unknown error"));
    startBtn.disabled = false;
    return;
  }

  startTime = Date.now();
  timerInterval = setInterval(updateTimer, 250);
  window.addEventListener("beforeunload", onBeforeUnload);
  stopBtn.disabled = false;
  resultEl.classList.add("hidden");
  updateTimer();
});

stopBtn.addEventListener("click", () => {
  clearInterval(timerInterval);
  timerInterval = null;
  window.removeEventListener("beforeunload", onBeforeUnload);
  startTime = null;
  stopBtn.disabled = true;
  setStatus("Analyzing… transcribing and computing your recap");
  // Upload happens in the offscreen doc; result arrives via "upload-result" below.
  chrome.runtime.sendMessage({ type: "stop-capture" });
});

// The offscreen doc broadcasts this when the backend responds.
chrome.runtime.onMessage.addListener((msg) => {
  if (msg.type !== "upload-result") return;
  if (msg.error) {
    setStatus(msg.error);
  } else {
    renderRecap(msg.metrics);
    loadOverTime(msg.metrics).then(() => setStatus("Done."));
  }
  startBtn.disabled = false;
});

// ── Recap rendering (unchanged) ───────────────────────────────────────────────

function renderRecap(m) {
  document.getElementById("m-fillers").textContent = m.filler_count;
  const found = m.fillers_found || [];
  document.getElementById("m-fillers-list").textContent =
    found.length ? "caught: " + found.join(" · ") : "";
  document.getElementById("m-wpm").innerHTML = m.wpm + ' <small>wpm</small>';
  const dur = m.duration_sec || 0;
  const durText = dur >= 60 ? Math.round(dur / 60) + " min" : Math.round(dur) + " sec";
  document.getElementById("m-talk").innerHTML =
    Math.round(m.talk_share * 100) + '<small>% of ' + durText + '</small>';
  document.getElementById("m-transcript").textContent = m.transcript || "(no speech detected)";
  document.getElementById("vs-fillers").textContent = "";
  document.getElementById("vs-wpm").textContent = "";
  resultEl.classList.remove("hidden");
}

async function loadOverTime(latest) {
  let sessions = [];
  try {
    const res = await fetch(BACKEND + "/sessions");
    sessions = await res.json();
  } catch (err) { return; }

  renderBaseline(sessions.length);
  renderBars("bars-fillers", "lbl-fillers", sessions.map((s) => s.filler_count));
  renderBars("bars-wpm", "lbl-wpm", sessions.map((s) => s.wpm));
  renderHistory(sessions);
  if (latest) annotate(latest, sessions);
}

function renderBaseline(n) {
  const note = document.getElementById("baseline-note");
  if (n === 0) {
    note.textContent = "No sessions yet — record one above to begin.";
  } else if (n < 3) {
    note.textContent = "Building your baseline — " + n + " of 3 sessions. Once there are a few, "
      + "each session gets compared to your own normal.";
  } else {
    note.textContent = n + " sessions recorded. Each new session is compared to your own normal.";
  }
}

function renderBars(barsId, labelId, values) {
  const el = document.getElementById(barsId);
  el.innerHTML = "";
  const recent = values.slice(-12);
  const max = Math.max(...recent, 1);
  recent.forEach((v, i) => {
    const bar = document.createElement("div");
    bar.className = "bar" + (i === recent.length - 1 ? " last" : "");
    bar.style.height = Math.max((v / max) * 100, 4) + "%";
    bar.title = v;
    el.appendChild(bar);
  });
  document.getElementById(labelId).textContent =
    recent.length ? "latest: " + recent[recent.length - 1] : "";
}

function renderHistory(sessions) {
  const el = document.getElementById("history");
  el.innerHTML = "";
  const recent = [...sessions].reverse().slice(0, 8);
  recent.forEach((s) => {
    const row = document.createElement("div");
    row.className = "hrow";
    let when = s.created_at;
    try {
      when = new Date(s.created_at).toLocaleString([], {
        month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
      });
    } catch (e) {}
    const right = s.filler_count + " fillers · " + s.wpm + " wpm · "
      + Math.round(s.talk_share * 100) + "% talk";
    row.innerHTML = '<span class="when">' + when + '</span><span>' + right + '</span>';
    el.appendChild(row);
  });
}

function annotate(latest, sessions) {
  const prior = sessions.filter((s) => s.id !== latest.id);
  if (prior.length < 2) return;
  const avg = (arr) => arr.reduce((a, b) => a + b, 0) / arr.length;
  vsLine("vs-fillers", latest.filler_count, avg(prior.map((s) => s.filler_count)), false);
  vsLine("vs-wpm", latest.wpm, avg(prior.map((s) => s.wpm)), true);
}

// neutral = true means no "good/bad" colour (pace has no better direction)
function vsLine(id, value, base, neutral) {
  const el = document.getElementById(id);
  if (!el) return;
  const baseR = Math.round(base);
  const diff = value - base;
  if (Math.abs(diff) < Math.max(base * 0.08, 0.5)) {
    el.className = "vs flat";
    el.textContent = "about your usual (" + baseR + ")";
    return;
  }
  const up = diff > 0;
  el.className = "vs " + (neutral ? "flat" : (up ? "up" : "down"));
  el.textContent = (up ? "▲ +" : "▼ ") + Math.round(diff) + " vs your usual (" + baseR + ")";
}

loadOverTime(null);
