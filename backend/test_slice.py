import main
from fastapi.testclient import TestClient

# A realistic (trimmed) Deepgram response shape.
mock_dg = {
    "metadata": {"duration": 12.0},
    "results": {
        "channels": [{"alternatives": [{
            "transcript": "So um I think we should you know ship the thing uh basically next week.",
            "words": [
                {"word": "so", "start": 0.1, "end": 0.3},
                {"word": "um", "start": 0.3, "end": 0.6},
                {"word": "i", "start": 0.7, "end": 0.8},
                {"word": "think", "start": 0.8, "end": 1.1},
                {"word": "we", "start": 1.1, "end": 1.3},
                {"word": "should", "start": 1.3, "end": 1.6},
                {"word": "you", "start": 1.6, "end": 1.8},
                {"word": "know", "start": 1.8, "end": 2.0},
                {"word": "ship", "start": 2.0, "end": 2.3},
                {"word": "the", "start": 2.3, "end": 2.4},
                {"word": "thing", "start": 2.4, "end": 2.7},
                {"word": "uh", "start": 2.7, "end": 3.0},
                {"word": "basically", "start": 3.0, "end": 3.5},
                {"word": "next", "start": 3.5, "end": 3.8},
                {"word": "week", "start": 3.8, "end": 4.1},
            ],
        }]}],
        "utterances": [{"start": 0.1, "end": 4.1}],
    },
}

m = main.compute_metrics(mock_dg)
print("metrics:", m)
assert m["word_count"] == 15, m["word_count"]
assert m["filler_count"] == 3, m["filler_count"]   # um, uh, + "you know"
assert m["duration_sec"] == 12.0
assert m["speaking_sec"] == 4.0
assert m["talk_share"] == round(4.0/12.0, 3)
assert m["wpm"] == round(15 / (4.0/60))            # ~225
print("compute_metrics OK")

# Endpoint tests with a monkeypatched Deepgram call.
async def fake_transcribe(audio_bytes, content_type):
    return mock_dg
main.transcribe = fake_transcribe

c = TestClient(main.app)
h = c.get("/health").json()
print("health:", h)
assert h["ok"] is True

r = c.post("/upload", files={"audio": ("session.webm", b"FAKEAUDIO", "audio/webm")})
print("upload status:", r.status_code)
body = r.json()
print("upload body:", {k: body[k] for k in ("id","filler_count","wpm","talk_share")})
assert r.status_code == 200
assert body["filler_count"] == 3
assert body["id"] >= 1

latest = c.get("/sessions/latest").json()
assert latest["id"] == body["id"]
print("endpoint pipeline OK (stored id=%s)" % latest["id"])

# Legacy path must set talk_share_basis to self-vs-duration (no tab provided).
assert body["talk_share_basis"] == "self-vs-duration", body.get("talk_share_basis")
assert body["others_speaking_sec"] == 0.0, body.get("others_speaking_sec")
print("legacy talk_share_basis OK")

# New 'mic' field must work identically to the legacy 'audio' field.
r2 = c.post("/upload", files={"mic": ("mic.webm", b"FAKEAUDIO", "audio/webm")})
assert r2.status_code == 200, r2.text
body2 = r2.json()
assert body2["filler_count"] == 3
assert body2["talk_share_basis"] == "self-vs-duration"
print("mic-field upload OK (id=%s)" % body2["id"])

print("\nALL TESTS PASSED")
