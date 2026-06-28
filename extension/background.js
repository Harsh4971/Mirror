// Mirror. — service worker
// Owns the offscreen document lifecycle and relays start/stop messages
// between the recorder page and the offscreen recorder.

const OFFSCREEN_URL = chrome.runtime.getURL("offscreen.html");
let isRecording = false;

async function ensureOffscreen() {
  const contexts = await chrome.runtime.getContexts({
    contextTypes: ["OFFSCREEN_DOCUMENT"],
    documentUrls: [OFFSCREEN_URL],
  });
  if (contexts.length === 0) {
    await chrome.offscreen.createDocument({
      url: OFFSCREEN_URL,
      reasons: ["USER_MEDIA", "AUDIO_PLAYBACK"],
      justification: "Capture mic + meeting tab audio and play back tab audio for Mirror.",
    });
  }
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.type === "start-capture") {
    handleStartCapture(msg.targetTabId)
      .then(sendResponse)
      .catch((e) => sendResponse({ error: e.message }));
    return true; // keep port open for async response
  }

  if (msg.type === "stop-capture") {
    // Tell offscreen to stop; result arrives later via "upload-result" broadcast.
    chrome.runtime.sendMessage({ type: "stop", target: "offscreen" });
    sendResponse({ ok: true });
    return false;
  }

  if (msg.type === "upload-result" && msg.source === "offscreen") {
    isRecording = false;
    return false;
  }
});

async function handleStartCapture(targetTabId) {
  if (isRecording) return { error: "Already recording" };

  await ensureOffscreen();

  // Get a tab-capture stream ID. If the tab isn't capturable (e.g. not a
  // Meet tab, or chrome:// page) this throws — we fall back to mic-only.
  let streamId = null;
  if (targetTabId != null) {
    try {
      streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId });
    } catch (err) {
      console.warn("[Mirror SW] tabCapture.getMediaStreamId failed:", err.message);
    }
  }

  // Forward to offscreen and wait for it to confirm streams are open.
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(
      { type: "start", target: "offscreen", streamId },
      (resp) => {
        if (chrome.runtime.lastError) {
          resolve({ error: chrome.runtime.lastError.message });
          return;
        }
        if (resp?.ok) {
          isRecording = true;
          resolve({ ok: true, tabCaptured: streamId !== null });
        } else {
          resolve({ error: resp?.error ?? "Offscreen start failed" });
        }
      }
    );
  });
}
