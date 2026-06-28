document.getElementById("open").addEventListener("click", async () => {
  const recorderUrl = chrome.runtime.getURL("recorder.html");
  const [existing] = await chrome.tabs.query({ url: recorderUrl });
  if (existing) {
    await chrome.windows.update(existing.windowId, { focused: true });
    await chrome.tabs.update(existing.id, { active: true });
  } else {
    chrome.tabs.create({ url: recorderUrl });
  }
  window.close();
});
