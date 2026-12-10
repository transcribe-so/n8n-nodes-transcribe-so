'use strict';

// Opt-in live check against the real transcribe.so API.
//   TRANSCRIBE_API_KEY=... node test/live/live-smoke.js            read-only operations
//   TRANSCRIBE_API_KEY=... LIVE_WRITE=1 node test/live/live-smoke.js  also creates one short paid job (max $0.10) and deletes it
// Prints ids, statuses and sizes only, never the key or transcript text.

const assert = require('node:assert/strict');
const { TranscribeSo } = require('../../dist/nodes/TranscribeSo/TranscribeSo.node');
const {
	TranscribeSoTrigger,
} = require('../../dist/nodes/TranscribeSoTrigger/TranscribeSoTrigger.node');
const { TranscribeSoApi } = require('../../dist/credentials/TranscribeSoApi.credentials');

const apiKey = process.env.TRANSCRIBE_API_KEY;
if (!apiKey) {
	console.error('Set TRANSCRIBE_API_KEY to run the live check.');
	process.exit(2);
}

const NODE = {
	id: 'live-node',
	name: 'transcribe.so',
	type: 'x',
	typeVersion: 1,
	position: [0, 0],
	parameters: {},
};

async function httpRequestWithAuthentication(credentialName, options) {
	assert.equal(credentialName, 'transcribeSoApi');
	const url = new URL(options.baseURL + options.url);
	for (const [key, value] of Object.entries(options.qs || {}))
		url.searchParams.set(key, String(value));
	const headers = { ...(options.headers || {}), Authorization: `Bearer ${apiKey}` };
	let body;
	if (options.body !== undefined) {
		body = JSON.stringify(options.body);
		headers['Content-Type'] = 'application/json';
	}
	const response = await fetch(url, { method: options.method || 'GET', headers, body });
	let parsed;
	if (options.encoding === 'arraybuffer') parsed = Buffer.from(await response.arrayBuffer());
	else if (options.encoding === 'text') parsed = await response.text();
	else {
		const text = await response.text();
		try {
			parsed = text ? JSON.parse(text) : {};
		} catch {
			parsed = text;
		}
	}
	return {
		statusCode: response.status,
		headers: Object.fromEntries(response.headers),
		body: parsed,
	};
}

function executeContext(params, executionId = `live-${Date.now()}`) {
	return {
		getNode: () => NODE,
		getExecutionId: () => executionId,
		getInstanceId: () => 'live-instance',
		getWorkflowDataProxy: () => ({ $runIndex: 0 }),
		getInputData: () => [{ json: {} }],
		continueOnFail: () => false,
		getNodeParameter: (name, _i, fallback) =>
			params[name] === undefined ? fallback : params[name],
		helpers: {
			httpRequestWithAuthentication,
			prepareBinaryData: async (buffer, fileName, mimeType) => ({
				data: buffer.toString('base64'),
				fileName,
				mimeType,
			}),
		},
	};
}

async function run(params, executionId) {
	const [out] = await new TranscribeSo().execute.call(executeContext(params, executionId));
	return out;
}

async function main() {
	const cred = new TranscribeSoApi();
	const me = await httpRequestWithAuthentication('transcribeSoApi', {
		baseURL: cred.test.request.baseURL,
		url: cred.test.request.url,
		method: 'GET',
	});
	assert.equal(me.statusCode, 200, 'credential test GET /me');
	const scopes = (me.body.api_key && me.body.api_key.scopes) || [];
	console.log(`credential test: 200, scopes=${scopes.join('+') || 'n/a'}`);

	const many = await run({
		resource: 'transcription',
		operation: 'getAll',
		returnAll: false,
		limit: 3,
		filters: { status: ['completed'] },
	});
	console.log(
		`getAll: ${many.length} items, statuses=${[...new Set(many.map((i) => i.json.status))].join(',')}`,
	);
	assert.ok(many.length > 0, 'the test account needs at least one completed transcription');
	const id = String(many[0].json.id);

	const one = await run({ resource: 'transcription', operation: 'get', transcriptionId: id });
	console.log(`get ${id}: status=${one[0].json.status}`);

	const transcript = await run({
		resource: 'transcription',
		operation: 'getTranscript',
		transcriptionId: id,
		transcriptFormat: 'txt',
	});
	console.log(`getTranscript ${id}: ${transcript[0].json.text.length} chars`);

	const subs = await run({
		resource: 'transcription',
		operation: 'getSubtitles',
		transcriptionId: id,
		subtitleFormat: 'srt',
		subtitlePreset: 'youtube',
		binaryPropertyName: 'data',
	});
	console.log(
		`getSubtitles ${id}: ${subs[0].binary.data.fileName}, ${Buffer.from(subs[0].binary.data.data, 'base64').length} bytes`,
	);

	const words = transcript[0].json.text.split(/[^\p{L}]+/u).filter((w) => w.length >= 5);
	const query = words[0] || 'the';
	const quotes = await run({
		resource: 'library',
		operation: 'findQuote',
		query,
		limit: 3,
		options: {},
	});
	console.log(
		`findQuote: ${quotes.length} hits, first timestamp=${quotes[0] ? quotes[0].json.timestamp : 'none'}`,
	);

	if (process.env.LIVE_ASK === '1') {
		const ask = await run({
			resource: 'transcription',
			operation: 'ask',
			transcriptionId: id,
			question: 'What is the main topic?',
		});
		console.log(
			`ask ${id}: no_answer=${ask[0].json.no_answer}, citations=${(ask[0].json.citations || []).length}`,
		);
		const lib = await run({
			resource: 'library',
			operation: 'askLibrary',
			question: 'What is the main topic?',
			options: { transcriptionIds: id },
		});
		console.log(
			`askLibrary: no_answer=${lib[0].json.no_answer}, citations=${(lib[0].json.citations || []).length}`,
		);
	}

	const staticData = {};
	const pollCtx = (mode) => ({
		getNode: () => NODE,
		getMode: () => mode,
		getWorkflowStaticData: () => staticData,
		getNodeParameter: (_n, fallback) => fallback,
		helpers: { httpRequestWithAuthentication },
	});
	const trigger = new TranscribeSoTrigger();
	const manual = await trigger.poll.call(pollCtx('manual'));
	console.log(
		`trigger manual: ${manual ? `job ${manual[0][0].json.id} status=${manual[0][0].json.status}` : 'none'}`,
	);
	const first = await trigger.poll.call(pollCtx('trigger'));
	console.log(
		`trigger first poll: emitted=${first ? first[0].length : 0}, mark=${new Date(staticData.completedAt).toISOString()}, seen=${staticData.seen.length}`,
	);
	const second = await trigger.poll.call(pollCtx('trigger'));
	console.log(`trigger second poll: emitted=${second ? second[0].length : 0}`);

	if (process.env.LIVE_WRITE === '1') {
		if (!scopes.includes('write')) {
			console.log('LIVE_WRITE skipped: key is read only');
			return;
		}
		const executionId = `live-${Date.now()}`;
		const params = {
			resource: 'transcription',
			operation: 'create',
			url: 'https://transcribe.so/test-90s.m4a',
			waitForCompletion: true,
			maxWaitSeconds: 300,
			includeTranscript: true,
			additionalFields: { maxChargeUsd: 0.1, clientReference: 'n8n-live-smoke' },
		};
		const created = await run(params, executionId);
		const job = created[0].json;
		console.log(
			`create+wait: id=${job.id} status=${job.status} wait_timed_out=${job.wait_timed_out === true} transcript_chars=${(job.transcript_text || '').length}`,
		);
		const replay = await run({ ...params, waitForCompletion: false }, executionId);
		console.log(
			`create replay with the same execution: id=${replay[0].json.id} (same job: ${replay[0].json.id === job.id})`,
		);
		const third = await trigger.poll.call(pollCtx('trigger'));
		console.log(
			`trigger after create: emitted ids=${third ? third[0].map((i) => i.json.id).join(',') : 'none'}`,
		);
		const deleted = await run({
			resource: 'transcription',
			operation: 'delete',
			transcriptionId: String(job.id),
		});
		console.log(`delete ${job.id}: deleted=${deleted[0].json.deleted}`);
	}
}

main().catch((error) => {
	console.error(
		`live check failed: ${error.message}${error.description ? `\n${error.description}` : ''}${error.cause ? `\ncause: ${error.cause.code || ''} ${error.cause.message || error.cause}` : ''}`,
	);
	process.exit(1);
});
