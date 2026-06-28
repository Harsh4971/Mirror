# CLAUDE.md — Mirror.

Mirror. is **game tape for conversations**: it records a user's own meetings, analyzes only that user, and reflects how they communicate back to them so they can improve. It is a **coach, not a judge**.

Current phase: **v1 build, private testing on own recordings.** Full spec lives in `docs/Mirror_Handoff_Brief.md` — read it for anything not covered here.

---

## Non-negotiable rules (always obey)

### Privacy
- Analyze the **user only**. Everyone else in a call is **timing/VAD context only** — never transcribed, never profiled.
- **Delete raw audio immediately after feature extraction.** Store only the small per-session feature record.
- Encrypt in transit and at rest.
- The **LLM phrasing layer receives only derived metrics** — never raw audio, never the transcript. Enforce this boundary in code.
- ASR vendor calls use training opt-out (Deepgram `mip_opt_out=true`) and minimal retention.

### Tone (coach, not judge)
- Comment on **delivery only**: pace, fillers, pauses, talk-time/participation, questions, hedging/softeners, and trends in these.
- **Never**: accent or grammar correction; mental-health terms (anxious, depressed…); personality/trait labels (insecure, arrogant…); population-ranking verdicts; pressure mechanics (streaks, "you'll lose progress", nagging); any comment on other participants.
- Every claim carries its **evidence** (number/moment). **Self-relative**, never ranked. Mark **steady vs still-forming**. **Observe, don't diagnose** ("your pace rose", not "you got defensive"). **Strengths first**, one growth area per view, framed as an experiment. Every insight is **dismissable**.
- **Perceived-delivery** ("how it may land") is allowed only when tied to a metric, hedged, attributed to listeners (not asserted), offered at high confidence, and dismissable.
- Two enforcement points: (1) the engine can only generate permitted claim types; (2) the phrasing layer's system prompt carries the voice and the red lines.

### Audience third rail
Built first for **non-native English professionals**. Mirror. never grades their English — only their delivery. If a feature could read as "your English is wrong," it doesn't ship.

---

## Stack & architecture

```
Chrome extension (MV3, mic via getUserMedia + tab via tabCapture)
  → FastAPI backend (auth, enqueue, returns "processing")
    → job queue + async workers: Deepgram ASR (mip_opt_out) · prosody/VAD · text features · timing → feature record → DELETE raw audio
  → Postgres (feature records + profile)
  → React dashboard (top nav)
```
Processing is a **background job** (minutes, not real-time). Design async with retries and partial-failure handling. Thin extension, heavy backend — no ML on the client.

Repo layout: `/extension`, `/backend`, `/frontend`, `/docs`.

---

## v1 scope

**Build:** Google Meet (web) only; metrics = talk-time share, filler words, pace, pauses, questions asked, hedging; single-session recap → per-feature confidence unlock → weekly reflection; light theme.

**Do NOT build:** reception layer, deep emotion model, self-hosted ASR, Zoom/Teams, mobile, experiments engine, dark theme, population ranking. (These are deferred — see brief.)

---

## Engine principles
- **Per-feature confidence**, not a fixed session gate. Unlock each insight when that pattern is steady for this user.
- **Self-relative baselines**; flag departures from the user's own normal (per-entity anomaly logic).
- **Cold-start:** within-session sampling forms fast-metric baselines in 2–3 sessions; use a light population prior with empirical-Bayes shrinkage only as an anchor; never surface population as a verdict.
- **Validation hinges on ASR/VAD accuracy** — measure word-error-rate on real meeting audio early; gate insights on the user's own variance.

---

## Current focus — first vertical slice
Capture one Meet → transcribe the **mic only** → compute filler count + talk-time + words-per-minute → show one bare recap screen. Goal: **prove transcription is accurate enough on real Meet audio** before building more UI. Don't build the profile, trends, or insight phrasing yet.

---

## Workflow
- Small, descriptive commits. Test as you go. Push to GitHub.
- Update the living project doc when a decision changes.
- When unsure about a product, tone, or privacy decision: check the brief; if still unclear, **flag it — don't guess.**

## Before public launch (not now — deferred for private phase)
- Sign vendor DPAs (training opt-out enabled).
- Lawyer review of the consent flow, privacy policy, and jurisdiction handling.
