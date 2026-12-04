'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { TranscribeSo } = require('../dist/nodes/TranscribeSo/TranscribeSo.node');
const {
	TranscribeSoTrigger,
} = require('../dist/nodes/TranscribeSoTrigger/TranscribeSoTrigger.node');
const { idempotencyKey } = require('../dist/nodes/shared/transport');
const { executeContext, pollContext, jsonResponse, job } = require('./helpers');

const node = new TranscribeSo();
const trigger = new TranscribeSoTrigger();

test('create sends an Idempotency-Key derived from execution, node and item', async () => {
	const ctx = executeContext({
		params: {
			resource: 'transcription',
			operation: 'create',
			url: 'https://example.com/episode.mp3',
			waitForCompletion: false,
			additionalFields: { language: 'en', maxChargeUsd: 0.5, clientReference: 'row-7' },
		},
		handler: () => jsonResponse(202, { id: 4821, status: 'processing' }),
		items: [{ json: {} }, { json: {} }],
	});
	const [out] = await node.execute.call(ctx);
	assert.equal(out.length, 2);
	assert.equal(out[0].json.id, 4821);
	const [first, second] = ctx.calls;
	assert.equal(first.options.method, 'POST');
	assert.equal(first.options.url, '/transcriptions');
	assert.deepEqual(first.options.body, {
		source: 'external_url',
		url: 'https://example.com/episode.mp3',
		language: 'en',
		max_charge_usd: 0.5,
		client_reference: 'row-7',
	});
	assert.equal(first.options.headers['Idempotency-Key'], idempotencyKey('exec-1', 'node-1234', 0));
	assert.equal(second.options.headers['Idempotency-Key'], idempotencyKey('exec-1', 'node-1234', 1));
});

test('create with wait returns the in-progress job on timeout instead of failing', async () => {
	const ctx = executeContext({
		params: {
			resource: 'transcription',
			operation: 'create',
			url: 'https://example.com/episode.mp3',
			waitForCompletion: true,
			maxWaitSeconds: 1,
			additionalFields: {},
		},
		handler: (options) => {
			if (options.method === 'POST') return jsonResponse(202, { id: 9, status: 'processing' });
			return jsonResponse(200, { id: 9, status: 'processing', _timed_out: true });
		},
	});
	const [out] = await node.execute.call(ctx);
	assert.equal(out[0].json.status, 'processing');
	assert.equal(out[0].json.wait_timed_out, true);
	const waits = ctx.calls.filter((call) => call.options.url === '/transcriptions/9/wait');
	assert.ok(waits.length >= 1 && waits.length <= 4);
	assert.equal(waits[0].options.qs.timeout, 1);
});

test('create with wait adds the transcript text when the job completes', async () => {
	const ctx = executeContext({
		params: {
			resource: 'transcription',
			operation: 'create',
			url: 'https://example.com/episode.mp3',
			waitForCompletion: true,
			maxWaitSeconds: 600,
			includeTranscript: true,
			additionalFields: {},
		},
		handler: (options) => {
			if (options.method === 'POST') return jsonResponse(202, { id: 9, status: 'processing' });
			if (options.url.endsWith('/wait')) return jsonResponse(200, { id: 9, status: 'completed' });
			return jsonResponse(200, 'Speaker text.');
		},
	});
	const [out] = await node.execute.call(ctx);
	assert.equal(out[0].json.status, 'completed');
	assert.equal(out[0].json.transcript_text, 'Speaker text.');
});

test('create with wait fails clearly when the job fails', async () => {
	const ctx = executeContext({
		params: {
			resource: 'transcription',
			operation: 'create',
			url: 'https://example.com/episode.mp3',
			waitForCompletion: true,
			maxWaitSeconds: 600,
			additionalFields: {},
		},
		handler: (options) => {
			if (options.method === 'POST') return jsonResponse(202, { id: 9, status: 'processing' });
			return jsonResponse(200, { id: 9, status: 'failed', error: 'Could not download the file' });
		},
	});
	await assert.rejects(
		node.execute.call(ctx),
		/Transcription 9 failed: Could not download the file/,
	);
});

test('get many pages with the cursor and filters status on the client too', async () => {
	const ctx = executeContext({
		params: {
			resource: 'transcription',
			operation: 'getAll',
			returnAll: true,
			filters: { status: ['completed'] },
		},
		handler: (options) => {
			if (!options.qs.cursor) {
				return jsonResponse(200, {
					data: [job(3, '2026-12-01T00:00:03Z'), job(2, null, 'processing')],
					next_cursor: 'abc',
				});
			}
			return jsonResponse(200, { data: [job(1, '2026-12-01T00:00:01Z')], next_cursor: null });
		},
	});
	const [out] = await node.execute.call(ctx);
	assert.deepEqual(
		out.map((item) => item.json.id),
		[3, 1],
	);
	assert.equal(ctx.calls[0].options.qs.status, 'completed');
	assert.equal(ctx.calls[0].options.qs.limit, 200);
	assert.equal(ctx.calls[1].options.qs.cursor, 'abc');
});

test('get subtitles returns a binary file', async () => {
	const ctx = executeContext({
		params: {
			resource: 'transcription',
			operation: 'getSubtitles',
			transcriptionId: '4821',
			subtitleFormat: 'vtt',
			subtitlePreset: 'podcast',
			speakerLabels: false,
			binaryPropertyName: 'data',
		},
		handler: () => jsonResponse(200, Buffer.from('WEBVTT\n\n00:00.000 --> 00:01.000\nHi')),
	});
	const [out] = await node.execute.call(ctx);
	assert.equal(out[0].binary.data.fileName, 'transcription-4821.vtt');
	assert.equal(out[0].binary.data.mimeType, 'text/vtt');
	assert.equal(
		Buffer.from(out[0].binary.data.data, 'base64').toString(),
		'WEBVTT\n\n00:00.000 --> 00:01.000\nHi',
	);
	assert.equal(ctx.calls[0].options.encoding, 'arraybuffer');
	assert.deepEqual(ctx.calls[0].options.qs, {
		format: 'vtt',
		preset: 'podcast',
		speaker_labels: 'false',
	});
});

test('find quote returns one item per hit with a readable timestamp', async () => {
	const ctx = executeContext({
		params: {
			resource: 'library',
			operation: 'findQuote',
			query: 'pricing',
			limit: 10,
			transcriptionIds: '4821, 4822',
		},
		handler: () =>
			jsonResponse(200, {
				query: 'pricing',
				hits: [
					{
						transcription_id: 4821,
						segment_id: 1,
						start_ms: 61000,
						end_ms: 64000,
						text: 'pricing',
					},
				],
				has_more: false,
			}),
	});
	const [out] = await node.execute.call(ctx);
	assert.equal(out.length, 1);
	assert.equal(out[0].json.timestamp, '01:01');
	assert.equal(ctx.calls[0].options.qs.transcription_ids, '4821,4822');
});

test('an invalid transcription id is refused before any request', async () => {
	const ctx = executeContext({
		params: { resource: 'transcription', operation: 'get', transcriptionId: 'abc' },
		handler: () => jsonResponse(200, {}),
	});
	await assert.rejects(node.execute.call(ctx), /not a valid transcription ID/);
	assert.equal(ctx.calls.length, 0);
});

test('trigger: first poll sets the mark and emits nothing, later polls emit new jobs', async () => {
	const now = Date.now();
	const iso = (offset) => new Date(now + offset).toISOString();
	let rows = [job(2, iso(-60_000)), job(1, iso(-120_000))];
	const handler = () => jsonResponse(200, { data: rows, next_cursor: null });
	const staticData = {};

	const first = await trigger.poll.call(pollContext({ staticData, handler }));
	assert.equal(first, null);
	assert.equal(typeof staticData.completedAt, 'number');

	rows = [job(4, iso(-1000), 'failed'), job(3, iso(-5000)), ...rows];
	const ctx = pollContext({ staticData, handler });
	const second = await trigger.poll.call(ctx);
	assert.deepEqual(
		second[0].map((item) => item.json.id),
		[3],
	);
	assert.equal(ctx.calls[0].options.qs.status, 'completed');
	assert.equal(ctx.calls[0].options.qs.sort, 'completed_at');

	const third = await trigger.poll.call(pollContext({ staticData, handler }));
	assert.equal(third, null);
});

test('trigger: manual mode returns the latest completed job without touching state', async () => {
	const staticData = {};
	const handler = () =>
		jsonResponse(200, {
			data: [
				job(5, '2026-12-04T09:00:00Z', 'processing'),
				job(4, '2026-12-04T08:00:00Z'),
				job(3, '2026-12-04T07:00:00Z'),
			],
			next_cursor: 'x',
		});
	const ctx = pollContext({ mode: 'manual', staticData, handler });
	const result = await trigger.poll.call(ctx);
	assert.equal(result[0][0].json.id, 4);
	assert.deepEqual(staticData, {});
	assert.equal(ctx.calls.length, 1);
});
