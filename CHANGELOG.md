# Changelog

## 0.1.1

First release on npm (the 0.1.0 tag never published: its staging step read the tarball path as a GitHub shorthand).
The trigger reads completed jobs in the order they finished.

## 0.1.0

Not published.

- Credential **transcribe.so API** (API key, tested with `GET /api/v1/me`).
- Node **transcribe.so**, usable as an AI agent tool:
  - Transcription: Create (optional wait that returns the running job at its limit instead of failing, and an `Idempotency-Key` per instance, execution, node run and item so Retry On Fail never starts a second job), Get, Get Many, Get Transcript, Get Subtitles (binary file), Ask, Delete.
  - Library: Find Quote, Ask.
- Polling trigger **transcribe.so Trigger** (Beta) for completed transcriptions.
