const BACKEND = "http://localhost:8000/upload";

const startBtn = document.getElementById("start");
const stopBtn = document.getElementById("stop");
const statusEl = document.getElementById("status");
const resultEl = document.getElementById("result");

let mediaRecorder, chunks = [], stream;

function setStatus(text, recording = false) {
  statusEl.textContent = text;
  statusEl.className = recording ? "rec" : "";
}

startBtn.addEventListener("click", async () => {
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (err) {
    setStatus("Microphone permission was denied. Allow the mic and try again.");
    return;
  }
  chunks = [];
  mediaRecorder = new MediaRecorder(stream, { mimeType: "audio/webm" });
  mediaRecorder.ondataavailable = (e) => { if (e.data.size > 0) chunks.push(e.data); };
  mediaRecorder.onstop = handleStop;
  mediaRecorder.start();

  startBtn.disabled = true;
  stopBtn.disabled = false;
  resultEl.classList.add("hidden");
  setStatus("● Recording… speak normally, then stop when your meeting ends.", true);
});

stopBtn.addEventListener("click", () => {
  stopBtn.disabled = true;
  setStatus("Finishing recording…");
  mediaRecorder.stop();
});

async function handleStop() {
  stream.getTracks().forEach((t) => t.stop());
  const blob = new Blob(chunks, { type: "audio/webm" });
  setStatus("Analyzing… (transcribing and computing your recap)");

  try {
    const form = new FormData();
    form.append("audio", blob, "session.webm");
    const res = await fetch(BACKEND, { method: "POST", body: form });
    if (!res.ok) {
      const msg = await res.text();
      setStatus("Backend error: " + msg.slice(0, 200));
      startBtn.disabled = false;
      return;
    }
    render(await res.json());
    setStatus("Done.");
  } catch (err) {
    setStatus("Couldn't reach the backend. Is it running at localhost:8000?");
  }
  startBtn.disabled = false;
}

function render(m) {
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
  resultEl.classList.remove("hidden");
}
