// Mirror. — offscreen document
// Lives in the background; survives recorder-tab switches and reloads.
// Owns two MediaRecorders (mic + tab), the AudioContext playback loop,
// and the backend upload. Communicates with the SW via chrome.runtime messaging.

const BACKEND = "http://localhost:8000";

let micRecorder = null, tabRecorder = null;
let micChunks = [], tabChunks = [];
let micStream = null, tabStream = null;
let audioCtx = null;

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.target !== "offscreen") return;

  if (msg.type === "start") {
    startCapture(msg.streamId)
      .then(() => sendResponse({ ok: true }))
      .catch((e) => sendResponse({ error: e.message }));
    return true; // async
  }

  if (msg.type === "stop") {
    stopCapture();
    sendResponse({ ok: true });
    return false;
  }
});

async function startCapture(streamId) {
  micChunks = [];
  tabChunks = [];

  // Mic stream — always required.
  micStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
  micRecorder = new MediaRecorder(micStream, { mimeType: "audio/webm" });
  micRecorder.ondataavailable = (e) => { if (e.data.size > 0) micChunks.push(e.data); };
  micRecorder.start();

  // Tab stream — only if the SW provided a stream ID.
  if (streamId) {
    try {
      // chromeMediaSource:'tab' requires the legacy mandatory constraint format.
      tabStream = await navigator.mediaDevices.getUserMedia({
        audio: { mandatory: { chromeMediaSource: "tab", chromeMediaSourceId: streamId } },
        video: false,
      });

      // CRITICAL: pipe the captured tab audio back to the speakers.
      // tabCapture mutes the source tab by default; without this the user
      // would hear silence while the meeting continues on their end.
      audioCtx = new AudioContext();
      audioCtx.createMediaStreamSource(tabStream).connect(audioCtx.destination);

      tabRecorder = new MediaRecorder(tabStream, { mimeType: "audio/webm" });
      tabRecorder.ondataavailable = (e) => { if (e.data.size > 0) tabChunks.push(e.data); };
      tabRecorder.start();
    } catch (err) {
      console.warn("[Mirror offscreen] tab capture failed, mic-only mode:", err.message);
      tabStream = null;
    }
  }
}

function stopCapture() {
  // Register onstop BEFORE calling stop() to avoid missing the event.
  const micDone = new Promise((resolve) => { micRecorder.onstop = resolve; });
  const tabDone = tabRecorder
    ? new Promise((resolve) => { tabRecorder.onstop = resolve; })
    : Promise.resolve();

  micRecorder.stop();
  if (tabRecorder) tabRecorder.stop();
  if (micStream) micStream.getTracks().forEach((t) => t.stop());
  if (tabStream) tabStream.getTracks().forEach((t) => t.stop());
  if (audioCtx) { audioCtx.close(); audioCtx = null; }

  Promise.all([micDone, tabDone]).then(uploadAndBroadcast);
}

async function uploadAndBroadcast() {
  const micBlob = new Blob(micChunks, { type: "audio/webm" });
  const tabBlob = tabChunks.length > 0 ? new Blob(tabChunks, { type: "audio/webm" }) : null;

  // Clear state before the async upload so a second recording can start.
  micRecorder = tabRecorder = null;
  micChunks = []; tabChunks = [];

  try {
    const form = new FormData();
    form.append("mic", micBlob, "mic.webm");
    if (tabBlob) form.append("tab", tabBlob, "tab.webm");

    const res = await fetch(BACKEND + "/upload", { method: "POST", body: form });
    if (!res.ok) {
      const text = await res.text();
      broadcast({ error: "Backend error: " + text.slice(0, 200) });
      return;
    }
    broadcast({ metrics: await res.json() });
  } catch (err) {
    broadcast({ error: "Couldn't reach the backend. Is it running at localhost:8000?" });
  }
}

function broadcast(payload) {
  // Reaches all extension contexts (recorder page + SW) simultaneously.
  chrome.runtime.sendMessage({ type: "upload-result", source: "offscreen", ...payload });
}
