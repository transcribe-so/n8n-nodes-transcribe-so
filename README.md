# n8n-nodes-transcribe-so

This is an n8n community node package for [transcribe.so](https://transcribe.so). It lets you transcribe public video, podcast and audio links in your n8n workflows, get transcripts and subtitle files, ask questions about a recording with timestamped citations, and find who said what, and exactly when, across your whole library.

[n8n](https://n8n.io/) is a [fair-code licensed](https://docs.n8n.io/sustainable-use-license/) workflow automation platform.

- [Installation](#installation)
- [Credentials](#credentials)
- [Operations](#operations)
- [Trigger](#trigger)
- [Using it as an AI agent tool](#using-it-as-an-ai-agent-tool)
- [Long recordings: the Wait node callback pattern](#long-recordings-the-wait-node-callback-pattern)
- [Compatibility](#compatibility)
- [Resources](#resources)
- [Version history](#version-history)

## Installation

Self-hosted n8n: open **Settings > Community Nodes > Install**, enter `n8n-nodes-transcribe-so`, and confirm. See the [community nodes installation guide](https://docs.n8n.io/integrations/community-nodes/installation/) for other ways to install.

On n8n 3.x, installing or updating this node needs `N8N_UNVERIFIED_PACKAGES_ENABLED=true` until n8n verifies it.

The package has no runtime dependencies.

## Credentials

1. Sign in at [transcribe.so](https://transcribe.so) and open [Settings > API keys](https://transcribe.so/settings/api-keys).
2. Create a key. For automations, set a **monthly spend cap** on the key so a busy workflow can never spend more than you planned.
3. In n8n, create a **transcribe.so API** credential and paste the key.

n8n checks the key by calling `GET https://transcribe.so/api/v1/me`.

A **read-only** key can get, list, download and search, but cannot start, ask or delete. Those operations fail with a message saying the key is read only.

## Operations

### Transcription

| Operation | What it does |
| --- | --- |
| **Create** | Starts a transcription of a public video, podcast or audio link. Optional: language, maximum charge in USD, your own client reference, and a callback URL. Turn on **Wait for Completion** to keep the step running until the job finishes (default limit 10 minutes); the output then also carries `transcript_text`, the plain transcript without speaker labels or timestamps (the same text **Get Transcript** returns with its defaults). If the job is still running at the limit, the step returns the job with `status: "processing"` and `wait_timed_out: true` instead of failing, so you can check it later with **Get**. |
| **Get** | Returns the status and details of one transcription. |
| **Get Many** | Lists your transcriptions, newest first, with **Return All** or a **Limit**. Filter by status, client reference, or API-started jobs only. |
| **Get Transcript** | Returns the full transcript as plain text or Markdown. Speaker labels and timestamps are off by default; turn them on under **Options**. |
| **Get Subtitles** | Returns an SRT, WebVTT, word-timed WebVTT or JSON subtitle file as binary data, ready for a file or upload node. Speaker labels are off by default; turn them on under **Options**. |
| **Ask** | Answers a question from one completed transcription, with citations that link to the exact moment. |
| **Delete** | Deletes a transcription. This cannot be undone. |

### Library

| Operation | What it does |
| --- | --- |
| **Find Quote** | Finds a phrase across all your completed transcriptions (or the IDs you list under **Options**). Returns one item per match with the speaker, start and end time, a readable `timestamp`, and a link. |
| **Ask** | Answers a question across your whole library, or up to 50 transcriptions you list under **Options**, with citations. |

### Costs and safety

- Transcriptions are billed to your transcribe.so account. Use **Maximum Charge (USD)** on Create and a capped API key. Leaving the field out means no per-job limit; 0 refuses any job that would cost money.
- **Create** sends an `Idempotency-Key` built from the n8n instance, the execution, the node, the node's run index and the item index. If n8n retries the node with **Retry On Fail**, every try sends the same key and the API returns the job it already started instead of starting and charging a second one. A new run of the node (a loop, a second AI agent tool call, or a new execution) gets a new key and starts a new job.
- The API stores the answer to a keyed create for 24 hours, errors included. If a create is refused with a 4xx (for example 400 invalid input or 402 insufficient funds), retrying with the same key returns the same refusal for 24 hours, so **Retry On Fail** cannot turn a refused create into a charge. Fix the cause and run the workflow again.
- The same holds for a job that starts and later fails: **Retry On Fail** replays the same key and gets back the same failed job instead of starting a fresh one. To try again, run a new execution or change the node's inputs.
- Questions (**Ask**) use your plan's daily question allowance. They are never billed to your wallet.

## Trigger

**transcribe.so Trigger** is a polling trigger that starts your workflow when a transcription completes. Set how often it checks in the node's **Poll Times** setting.

- The very first check after you activate the workflow only records where to start; it does not start the workflow. Later checks report each newly completed transcription once, in the order they finished, one item per job.
- Each check re-reads a short window of recent completions and skips jobs it has already reported, so a job is reported once even when several finish at the same moment.
- If you deactivate the workflow and activate it again later, it continues from where it stopped.
- When you test the trigger in the editor, it returns your most recent completed transcription.

A long job that finishes after you started many newer ones is still reported. Use the Wait node pattern below when a workflow must act on one specific job.

## Using it as an AI agent tool

The **transcribe.so** node can be used as a tool by n8n's AI Agent node. Connect it to the agent's **Tool** input and choose the operation. Use `$fromAI()` in fields to let the agent fill them, for example:

- **Find Quote** with **Search Text** set to `{{ $fromAI('search_text', 'Words to find in the transcripts') }}` lets the agent answer "who said this and when".
- **Ask** (Library) with **Question** set to `{{ $fromAI('question') }}` lets the agent answer from your recordings, with citations it can quote back.
- **Create** with **Wait for Completion** on lets the agent transcribe a link the user pastes. Keep **Maximum Charge (USD)** set when an agent can start jobs.

On self-hosted n8n versions that need it, set `N8N_COMMUNITY_PACKAGES_ALLOW_TOOL_USAGE=true` to use community nodes as tools.

## Long recordings: the Wait node callback pattern

Waiting inside **Create** keeps an execution running. For long recordings, let transcribe.so call your workflow back instead:

1. **transcribe.so > Transcription > Create**: under **Additional Fields**, set **Callback URL** to `{{ $execution.resumeUrl }}`. Leave **Wait for Completion** off.
2. **Wait** node: set **Resume** to **On Webhook Call** and **HTTP Method** to **POST**. transcribe.so sends the completion event as a POST, so a Wait node left on GET never resumes.
3. After the Wait node, add **transcribe.so > Transcription > Get Transcript** (or Get Subtitles, Ask, and so on) with **Transcription ID** set to `{{ $('transcribe.so').item.json.id }}`.

The callback URL must be reachable from the internet: transcribe.so refuses private, loopback and internal addresses such as `localhost`. Use n8n Cloud, or set `WEBHOOK_URL` on self-hosted n8n to its public address.

The callback body is a signed `transcription.completed` or `transcription.failed` event. The Create output carries `callback.secret` if you want to verify the signature; see the [webhooks documentation](https://transcribe.so/developers/docs).

An example workflow is in [`examples/transcribe-with-wait-callback.json`](examples/transcribe-with-wait-callback.json).

## Compatibility

Built with `@n8n/node-cli` 1.4 for n8n nodes API version 1, in strict mode (no runtime dependencies), so it is eligible for n8n Cloud once verified.

## Resources

- [transcribe.so API documentation](https://transcribe.so/developers/docs)
- [n8n community nodes documentation](https://docs.n8n.io/integrations/#community-nodes)

## Development

```bash
pnpm install
pnpm run lint
pnpm test          # builds, then runs the unit tests with node:test
pnpm run dev       # starts n8n on http://localhost:5678 with the node loaded
```

`test/live/live-smoke.js` is an opt-in check against the real API. It reads `TRANSCRIBE_API_KEY` from the environment; `LIVE_WRITE=1` also starts and deletes one short paid job.

## Version history

See [CHANGELOG.md](CHANGELOG.md).
