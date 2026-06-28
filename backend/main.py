"""
Mirror. — backend, first vertical slice.

Goal of this slice: prove transcription is accurate enough on real Meet audio
to trust the counts. So we transcribe the mic, compute three metrics, and return
the transcript too so it can be eyeballed.

Privacy notes (even in the slice):
  * Raw audio is held in memory only and sent straight to Deepgram. It is never
    written to disk.
  * Deepgram is called with mip_opt_out=true so the audio isn't used for training.
  * Tab audio is used ONLY for voice-activity detection (energy VAD). It is never
    transcribed, never sent to any external API, and the decoded PCM is kept in
    memory only — no temp files.
  * Storage is SQLite for now (zero setup); Postgres is the production target.
"""

import asyncio
import logging
import math
import os
import re
import sqlite3
import struct
import datetime as dt
from contextlib import closing
from typing import Optional

import httpx
from dotenv import load_dotenv
from fastapi import FastAPI, UploadFile, File, HTTPException
from fastapi.middleware.cors import CORSMiddleware

load_dotenv()

DEEPGRAM_API_KEY = os.getenv("DEEPGRAM_API_KEY", "")
DB_PATH = os.path.join(os.path.dirname(__file__), "mirror.db")

DEEPGRAM_URL = "https://api.deepgram.com/v1/listen"
DEEPGRAM_PARAMS = {
    "model": "nova-3",
    "smart_format": "true",
    "filler_words": "true",   # makes Deepgram transcribe "um"/"uh"
    "utterances": "true",     # speech segments -> talk-time
    "punctuate": "true",
    "mip_opt_out": "true",    # do NOT use our audio to train Deepgram's models
}

# Naive filler list for the slice. Single-word fillers are reliable; phrase
# fillers are approximate (e.g. "like" has legitimate uses), so we keep the list
# conservative and only treat clear discourse markers as fillers.
FILLER_SINGLE = {"um", "umm", "uh", "uhm", "erm", "er", "eh", "ah", "hmm", "mhmm", "mm"}
FILLER_PHRASES = ["you know", "i mean", "sort of", "kind of"]

app = FastAPI(title="Mirror. (dev slice)")

# Dev only: the extension posts from a chrome-extension:// origin. Tighten later.
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


def init_db() -> None:
    with closing(sqlite3.connect(DB_PATH)) as con:
        con.execute(
            """
            CREATE TABLE IF NOT EXISTS sessions (
                id                  INTEGER PRIMARY KEY AUTOINCREMENT,
                created_at          TEXT,
                duration_sec        REAL,
                word_count          INTEGER,
                filler_count        INTEGER,
                speaking_sec        REAL,
                talk_share          REAL,
                wpm                 INTEGER,
                transcript          TEXT,
                talk_share_basis    TEXT DEFAULT 'self-vs-duration',
                others_speaking_sec REAL DEFAULT 0.0
            )
            """
        )
        # Idempotent migration: add new columns to existing databases.
        for col, typedef in [
            ("talk_share_basis",    "TEXT DEFAULT 'self-vs-duration'"),
            ("others_speaking_sec", "REAL DEFAULT 0.0"),
        ]:
            try:
                con.execute(f"ALTER TABLE sessions ADD COLUMN {col} {typedef}")
            except sqlite3.OperationalError:
                pass  # column already exists — nothing to do
        con.commit()


def _norm(word: str) -> str:
    return re.sub(r"[^a-z']", "", word.lower())


def _energy_vad(pcm_bytes: bytes, sample_rate: int = 16000, frame_ms: int = 30) -> float:
    """
    Energy-based VAD on raw 16-bit little-endian mono PCM.
    Returns total seconds classified as speech.

    RMS threshold 0.01 (~-40 dBFS relative to full scale) reliably captures
    normal conversational speech while rejecting background silence in typical
    meeting audio. Lower if participants tend to speak quietly; raise if the
    meeting room has consistent background noise.
    """
    THRESHOLD = 0.01
    frame_samples = sample_rate * frame_ms // 1000
    frame_bytes = frame_samples * 2  # 16-bit = 2 bytes per sample
    speech_sec = 0.0

    for i in range(0, len(pcm_bytes) - frame_bytes + 1, frame_bytes):
        frame = pcm_bytes[i : i + frame_bytes]
        samples = struct.unpack_from(f"<{frame_samples}h", frame)
        rms = math.sqrt(sum(s * s for s in samples) / frame_samples) / 32768.0
        if rms > THRESHOLD:
            speech_sec += frame_ms / 1000.0

    return round(speech_sec, 1)


async def _decode_to_pcm(audio_bytes: bytes) -> bytes | None:
    """
    Decode webm/opus → 16-bit mono 16 kHz PCM via ffmpeg subprocess (pipes only,
    no temp files). Returns None and logs a warning if ffmpeg is absent or fails.
    """
    try:
        proc = await asyncio.create_subprocess_exec(
            "ffmpeg",
            "-i", "pipe:0",
            "-ar", "16000", "-ac", "1", "-f", "s16le", "pipe:1",
            "-v", "quiet",
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.DEVNULL,
        )
        stdout, _ = await proc.communicate(input=audio_bytes)
        if proc.returncode != 0:
            logging.warning("[Mirror] ffmpeg decode failed (rc=%d) — tab VAD skipped", proc.returncode)
            return None
        return stdout
    except FileNotFoundError:
        logging.warning(
            "[Mirror] ffmpeg not found — tab VAD skipped, talk_share falls back to self-vs-duration"
        )
        return None


def compute_metrics(dg: dict) -> dict:
    """Pure function: Deepgram JSON -> the three slice metrics. Unit-testable."""
    results = dg.get("results", {})
    channels = results.get("channels", [{}])
    alt = (channels[0].get("alternatives", [{}]) or [{}])[0]

    words = alt.get("words", []) or []
    transcript = alt.get("transcript", "") or ""
    duration = float(dg.get("metadata", {}).get("duration", 0.0) or 0.0)
    utterances = results.get("utterances", []) or []

    word_count = len(words)

    # Filler count from the NORMALIZED transcript (lowercased, punctuation stripped)
    # so "Um," and "you know," are caught. We also record which fillers were found
    # so the recap can show the evidence.
    clean = re.sub(r"[^a-z\s]", " ", transcript.lower())
    clean = re.sub(r"\s+", " ", clean).strip()
    tokens = clean.split()
    padded = " " + clean + " "

    fillers_found = [t for t in tokens if t in FILLER_SINGLE]
    for phrase in FILLER_PHRASES:
        fillers_found += [phrase] * padded.count(" " + phrase + " ")
    filler_count = len(fillers_found)

    # Speaking time: sum of utterance spans (a good talk-time proxy). Fall back to
    # merging word spans (gaps < 0.5s) if utterances are missing.
    if utterances:
        speaking_sec = sum(float(u["end"]) - float(u["start"]) for u in utterances)
    else:
        speaking_sec = 0.0
        seg_start = seg_end = None
        for w in words:
            s, e = float(w.get("start", 0)), float(w.get("end", 0))
            if seg_start is None:
                seg_start, seg_end = s, e
            elif s - seg_end <= 0.5:
                seg_end = e
            else:
                speaking_sec += seg_end - seg_start
                seg_start, seg_end = s, e
        if seg_start is not None:
            speaking_sec += seg_end - seg_start

    talk_share = round(speaking_sec / duration, 3) if duration > 0 else 0.0
    talk_share = min(max(talk_share, 0.0), 1.0)
    wpm = round(word_count / (speaking_sec / 60)) if speaking_sec > 0 else 0

    return {
        "duration_sec": round(duration, 1),
        "word_count": word_count,
        "filler_count": filler_count,
        "fillers_found": fillers_found,
        "speaking_sec": round(speaking_sec, 1),
        "talk_share": talk_share,
        "wpm": wpm,
        "transcript": transcript,
    }


async def transcribe(audio_bytes: bytes, content_type: str) -> dict:
    if not DEEPGRAM_API_KEY:
        raise HTTPException(500, "DEEPGRAM_API_KEY is not set. Add it to backend/.env")
    headers = {
        "Authorization": f"Token {DEEPGRAM_API_KEY}",
        "Content-Type": content_type or "audio/webm",
    }
    async with httpx.AsyncClient(timeout=300) as client:
        resp = await client.post(
            DEEPGRAM_URL, params=DEEPGRAM_PARAMS, headers=headers, content=audio_bytes
        )
    if resp.status_code != 200:
        raise HTTPException(502, f"Deepgram error {resp.status_code}: {resp.text[:300]}")
    return resp.json()


@app.get("/health")
def health() -> dict:
    return {"ok": True, "deepgram_key_set": bool(DEEPGRAM_API_KEY)}


@app.post("/upload")
async def upload(
    audio: Optional[UploadFile] = File(None),  # legacy single-field path (old client)
    mic:   Optional[UploadFile] = File(None),  # new two-field path
    tab:   Optional[UploadFile] = File(None),  # VAD only — NEVER transcribed or stored raw
) -> dict:
    # Accept either the old "audio" field or the new "mic" field.
    mic_file = mic or audio
    if mic_file is None:
        raise HTTPException(400, "Provide a 'mic' (or legacy 'audio') audio field.")

    mic_bytes = await mic_file.read()
    if not mic_bytes:
        raise HTTPException(400, "Empty audio upload.")

    # Transcribe the user's mic audio only.
    dg = await transcribe(mic_bytes, mic_file.content_type)
    metrics = compute_metrics(dg)
    # mic_bytes goes out of scope here; nothing persisted.

    # ── Tab audio: energy VAD only ────────────────────────────────────────────
    # Privacy: decoded PCM is held in memory only, never written to disk,
    # never sent to any external API.
    others_speaking_sec = 0.0
    tab_processed = False

    if tab is not None:
        tab_bytes = await tab.read()
        if tab_bytes:
            pcm = await _decode_to_pcm(tab_bytes)
            if pcm is not None:
                others_speaking_sec = _energy_vad(pcm)
                tab_processed = True
            # pcm and tab_bytes go out of scope here; nothing persisted.

    # Honest talk_share = user / (user + others). Fall back to self-vs-duration
    # if we have no tab data (ffmpeg missing, tab capture off, mic-only session).
    user_sec = metrics["speaking_sec"]
    total_sec = user_sec + others_speaking_sec
    if tab_processed and total_sec > 0:
        talk_share = min(max(round(user_sec / total_sec, 3), 0.0), 1.0)
        talk_share_basis = "vs-others"
    else:
        talk_share = metrics["talk_share"]  # self-vs-duration from compute_metrics
        talk_share_basis = "self-vs-duration"

    metrics["talk_share"] = talk_share
    metrics["talk_share_basis"] = talk_share_basis
    metrics["others_speaking_sec"] = round(others_speaking_sec, 1)

    with closing(sqlite3.connect(DB_PATH)) as con:
        cur = con.execute(
            """INSERT INTO sessions
               (created_at, duration_sec, word_count, filler_count,
                speaking_sec, talk_share, wpm, transcript,
                talk_share_basis, others_speaking_sec)
               VALUES (?,?,?,?,?,?,?,?,?,?)""",
            (
                dt.datetime.utcnow().isoformat(timespec="seconds") + "Z",
                metrics["duration_sec"], metrics["word_count"], metrics["filler_count"],
                metrics["speaking_sec"], metrics["talk_share"], metrics["wpm"],
                metrics["transcript"], talk_share_basis, others_speaking_sec,
            ),
        )
        con.commit()
        metrics["id"] = cur.lastrowid

    return metrics


@app.get("/sessions")
def sessions() -> list:
    with closing(sqlite3.connect(DB_PATH)) as con:
        con.row_factory = sqlite3.Row
        rows = con.execute(
            "SELECT id, created_at, duration_sec, word_count, filler_count, "
            "speaking_sec, talk_share, wpm FROM sessions ORDER BY id ASC"
        ).fetchall()
    return [dict(r) for r in rows]


@app.get("/sessions/latest")
def latest() -> dict:
    with closing(sqlite3.connect(DB_PATH)) as con:
        con.row_factory = sqlite3.Row
        row = con.execute("SELECT * FROM sessions ORDER BY id DESC LIMIT 1").fetchone()
    return dict(row) if row else {}


init_db()
