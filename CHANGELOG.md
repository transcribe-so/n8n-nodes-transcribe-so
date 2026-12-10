# Changelog

## 0.1.3

Changes asked for by n8n's verification review. Requests to the API are unchanged.

- Optional fields now sit in an **Options** collection instead of the top of the form: **Transcription IDs** on Library > Ask and Find Quote, **Speaker Labels** on Transcription > Get Transcript and Get Subtitles, and **Timestamps** on Get Transcript. Each keeps its old default when left out. A workflow saved with 0.1.2 that set one of these fields needs it set again under Options.
- **transcribe.so Trigger**: the long notice and the word "Beta" are gone from the node form. The node description now says how it works, and the README's Trigger section has the full explanation.

## 0.1.2

- Fix: Find Quote and Ask (Library) no longer fail with `value.split is not a function` when Transcription IDs is an expression that returns a number, such as `{{ $json.id }}`. The field now accepts a number, a comma separated list, or an array of numbers or strings, and names any value that is not a positive whole number.
- Text fields (query, question, media URL, language, client reference, callback URL) also accept numbers from expressions. A numeric client reference is no longer dropped.
- README: on n8n 3.x set `N8N_UNVERIFIED_PACKAGES_ENABLED=true` to see the community node install option.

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
