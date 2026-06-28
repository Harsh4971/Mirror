# Mirror. — vertical slice 1

The thinnest end-to-end path: **record your mic in the browser → transcribe with Deepgram → show filler count, speaking pace, and how much you spoke, plus the transcript.**

The point of this slice is to answer one question: **is the transcription accurate enough on real meeting audio to trust the counts?** So the recap shows the transcript — eyeball it against what you actually said.

```
mirror/
├── backend/        FastAPI + Deepgram + SQLite
│   ├── main.py
│   ├── requirements.txt
│   ├── .env.example
│   └── test_slice.py
├── extension/      Chrome MV3 mic recorder
│   ├── manifest.json
│   ├── popup.html / popup.js
│   └── recorder.html / recorder.js
└── CLAUDE.md
```

## What you need to do

### 1. Get a Deepgram API key (free)
Sign up at **https://console.deepgram.com** → API Keys → Create a Key. New accounts include free credit; this slice uses a tiny amount.

### 2. Run the backend
```bash
cd backend
python3 -m venv .venv && source .venv/bin/activate     # optional but recommended
pip install -r requirements.txt
cp .env.example .env        # then open .env and paste your key
uvicorn main:app --reload
```
Check it's up: open http://localhost:8000/health — you should see `"deepgram_key_set": true`.

### 3. Load the extension
Chrome → `chrome://extensions` → turn on **Developer mode** → **Load unpacked** → pick the `extension/` folder.

### 4. Record a real meeting (the actual test)
1. Join a Google Meet (or just talk to yourself naturally — fillers and all).
2. Click the **Mirror.** icon → **Start a session** (opens a recorder tab).
3. Click **Start recording** → allow the mic when Chrome asks.
4. Talk / run your meeting. When done, click **Stop & analyze**.
5. Read the recap. **Does the transcript match what you said?** Are the filler count and pace believable?

Tell me what you see and we iterate from there.

## What's intentionally simplified in this slice
- **Mic only** (no tab audio yet) → "you spoke X%" is your speaking time vs the recording length, not yet vs other people.
- **SQLite**, not Postgres (zero setup for now).
- **Recorder tab** instead of seamless background capture (simplest reliable mic permission).
- The transcript is stored locally so you can validate accuracy. None of the tone/insight layer is built yet — this is just measurement.

## Privacy posture (already honored, even here)
- Raw audio is held in memory only and sent straight to Deepgram — **never written to disk**.
- Deepgram is called with `mip_opt_out=true`, so your audio isn't used to train its models.

## If something breaks
- `deepgram_key_set: false` → your `.env` isn't loaded; confirm it's `backend/.env` and restart uvicorn.
- "Couldn't reach the backend" → uvicorn isn't running, or it's not on port 8000.
- Deepgram error about the model → change `"model": "nova-3"` to `"nova-2"` in `backend/main.py`.
- Mic denied → click the camera/mic icon in Chrome's address bar on the recorder tab and allow it.
