'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { TranscribeSo } = require('../dist/nodes/TranscribeSo/TranscribeSo.node');
const {
	TranscribeSoTrigger,
} = require('../dist/nodes/TranscribeSoTrigger/TranscribeSoTrigger.node');
const { idempotencyKey } = require('../dist/nodes/shared/transport');
const { NodeOperationError } = require('n8n-workflow');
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
	const parts = {
		instanceId: 'instance-1',
		executionId: 'exec-1',
		nodeId: 'node-1234',
		runIndex: 0,
	};
	assert.equal(
		first.options.headers['Idempotency-Key'],
		idempotencyKey({ ...parts, itemIndex: 0 }),
	);
	assert.equal(
		second.options.headers['Idempotency-Key'],
		idempotencyKey({ ...parts, itemIndex: 1 }),
	);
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
			options: { speakerLabels: false },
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
			options: { transcriptionIds: '4821, 4822' },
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

async function findQuoteIds(transcriptionIds) {
	const ctx = executeContext({
		params: {
			resource: 'library',
			operation: 'findQuote',
			query: 'pricing',
			options: { transcriptionIds },
		},
		handler: () => jsonResponse(200, { hits: [] }),
	});
	await node.execute.call(ctx);
	return ctx.calls[0].options.qs.transcription_ids;
}

test('find quote accepts ids as a number, numeric string, comma list or array', async () => {
	assert.equal(await findQuoteIds(4821), '4821');
	assert.equal(await findQuoteIds('4821'), '4821');
	assert.equal(await findQuoteIds(' 4821 ,, 4822 , '), '4821,4822');
	assert.equal(await findQuoteIds([4821, '4822']), '4821,4822');
	assert.equal(await findQuoteIds(['4821, 4822', 4823]), '4821,4822,4823');
	assert.equal(await findQuoteIds(''), undefined);
	assert.equal(await findQuoteIds([]), undefined);
	assert.equal(await findQuoteIds(null), undefined);
});

test('find quote refuses bad ids before any request', async () => {
	for (const bad of [
		'abc',
		0,
		-3,
		4821.5,
		'12x',
		'12.0',
		'9007199254740993',
		[4821, 'nope'],
		[4821, null],
		[undefined],
		{ id: 4821 },
		Number.NaN,
	]) {
		const ctx = executeContext({
			params: {
				resource: 'library',
				operation: 'findQuote',
				query: 'pricing',
				options: { transcriptionIds: bad },
			},
			handler: () => jsonResponse(200, { hits: [] }),
		});
		await assert.rejects(
			node.execute.call(ctx),
			(error) =>
				error instanceof NodeOperationError &&
				error.context.itemIndex === 0 &&
				/not a valid transcription ID|empty entry/.test(error.message),
			String(bad),
		);
		assert.equal(ctx.calls.length, 0);
	}
});

test('find quote refuses more than 50 ids before any request', async () => {
	const ids = Array.from({ length: 51 }, (_, index) => index + 1);
	assert.equal((await findQuoteIds(ids.slice(0, 50))).split(',').length, 50);
	const ctx = executeContext({
		params: {
			resource: 'library',
			operation: 'findQuote',
			query: 'pricing',
			options: { transcriptionIds: ids },
		},
		handler: () => jsonResponse(200, { hits: [] }),
	});
	await assert.rejects(
		node.execute.call(ctx),
		(error) =>
			error instanceof NodeOperationError &&
			error.context.itemIndex === 0 &&
			/at most 50/.test(error.message),
	);
	assert.equal(ctx.calls.length, 0);
});

test('a long invalid id is shortened in the error message', async () => {
	const circular = { id: 'x'.repeat(200) };
	circular.self = circular;
	for (const bad of ['9'.repeat(200) + 'x', circular]) {
		const ctx = executeContext({
			params: { resource: 'transcription', operation: 'get', transcriptionId: bad },
			handler: () => jsonResponse(200, {}),
		});
		await assert.rejects(node.execute.call(ctx), (error) => {
			assert.ok(error instanceof NodeOperationError);
			assert.ok(error.message.length < 160, error.message);
			return true;
		});
		assert.equal(ctx.calls.length, 0);
	}
});

test('a one-element array works as a single transcription id', async () => {
	const ctx = executeContext({
		params: { resource: 'transcription', operation: 'get', transcriptionId: [4821] },
		handler: () => jsonResponse(200, { id: 4821 }),
	});
	await node.execute.call(ctx);
	assert.equal(ctx.calls[0].options.url, '/transcriptions/4821');
});

test('create drops a NaN client reference and a boolean language', async () => {
	const ctx = executeContext({
		params: {
			resource: 'transcription',
			operation: 'create',
			url: 'https://example.com/episode.mp3',
			waitForCompletion: false,
			additionalFields: { clientReference: Number.NaN, language: true },
		},
		handler: () => jsonResponse(202, { id: 1, status: 'processing' }),
	});
	await node.execute.call(ctx);
	assert.equal('client_reference' in ctx.calls[0].options.body, false);
	assert.equal('language' in ctx.calls[0].options.body, false);
});

test('ask library sends numeric ids from an expression as an array', async () => {
	const ctx = executeContext({
		params: {
			resource: 'library',
			operation: 'askLibrary',
			question: 42,
			options: { transcriptionIds: 7 },
		},
		handler: () => jsonResponse(200, { answer: 'ok' }),
	});
	await node.execute.call(ctx);
	assert.deepEqual(ctx.calls[0].options.body, { question: '42', transcription_ids: [7] });
});

test('find quote accepts a numeric query from an expression', async () => {
	const ctx = executeContext({
		params: { resource: 'library', operation: 'findQuote', query: 2024 },
		handler: () => jsonResponse(200, { hits: [] }),
	});
	await node.execute.call(ctx);
	assert.equal(ctx.calls[0].options.qs.q, '2024');
});

test('create keeps a numeric client reference and string max charge from expressions', async () => {
	const ctx = executeContext({
		params: {
			resource: 'transcription',
			operation: 'create',
			url: 'https://example.com/episode.mp3',
			waitForCompletion: false,
			additionalFields: { clientReference: 1234, maxChargeUsd: '0.75' },
		},
		handler: () => jsonResponse(202, { id: 1, status: 'processing' }),
	});
	await node.execute.call(ctx);
	assert.equal(ctx.calls[0].options.body.client_reference, '1234');
	assert.equal(ctx.calls[0].options.body.max_charge_usd, 0.75);
});

test('get many filters by a numeric client reference', async () => {
	const ctx = executeContext({
		params: {
			resource: 'transcription',
			operation: 'getAll',
			returnAll: false,
			limit: 5,
			filters: { clientReference: 99 },
		},
		handler: () => jsonResponse(200, { data: [], next_cursor: null }),
	});
	await node.execute.call(ctx);
	assert.equal(ctx.calls[0].options.qs.client_reference, '99');
});

test('a numeric transcription id from an expression works for get', async () => {
	const ctx = executeContext({
		params: { resource: 'transcription', operation: 'get', transcriptionId: 4821 },
		handler: () => jsonResponse(200, { id: 4821 }),
	});
	await node.execute.call(ctx);
	assert.equal(ctx.calls[0].options.url, '/transcriptions/4821');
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

const createParams = (additionalFields = {}) => ({
	resource: 'transcription',
	operation: 'create',
	url: 'https://example.com/episode.mp3',
	waitForCompletion: false,
	additionalFields,
});

async function createKey(options) {
	const ctx = executeContext({
		params: createParams(),
		handler: () => jsonResponse(202, { id: 1, status: 'processing' }),
		...options,
	});
	await node.execute.call(ctx);
	return ctx.calls[0].options.headers['Idempotency-Key'];
}

test('a Retry On Fail try replays the same Idempotency-Key (same execution and run index)', async () => {
	const firstTry = await createKey({ runIndex: 2 });
	const retry = await createKey({ runIndex: 2 });
	assert.equal(firstTry, retry);
});

test('a later run of the node in the same execution gets a new Idempotency-Key', async () => {
	const run0 = await createKey({ runIndex: 0 });
	const run1 = await createKey({ runIndex: 1 });
	assert.notEqual(run0, run1);
	const otherInstance = await createKey({ runIndex: 0, instanceId: 'instance-2' });
	assert.notEqual(run0, otherInstance);
});

test('max charge: 0 is sent as 0, an absent field sends nothing, numeric strings are accepted', async () => {
	const bodyFor = async (additionalFields) => {
		const ctx = executeContext({
			params: createParams(additionalFields),
			handler: () => jsonResponse(202, { id: 1, status: 'processing' }),
		});
		await node.execute.call(ctx);
		return ctx.calls[0].options.body;
	};
	assert.equal((await bodyFor({ maxChargeUsd: 0 })).max_charge_usd, 0);
	assert.equal('max_charge_usd' in (await bodyFor({})), false);
	assert.equal((await bodyFor({ maxChargeUsd: '2.5' })).max_charge_usd, 2.5);
});

test('max charge: invalid values are refused before any request', async () => {
	for (const bad of [undefined, '', null, Number.NaN, -1, 'abc', '  ', Infinity]) {
		const ctx = executeContext({
			params: createParams({ maxChargeUsd: bad }),
			handler: () => jsonResponse(202, { id: 1 }),
		});
		await assert.rejects(
			node.execute.call(ctx),
			/Maximum Charge \(USD\) must be a number/,
			String(bad),
		);
		assert.equal(ctx.calls.length, 0, String(bad));
	}
});

test('create with wait keeps the job id even if a wait reply lacks it', async () => {
	const ctx = executeContext({
		params: { ...createParams(), waitForCompletion: true, maxWaitSeconds: 1 },
		handler: (options) => {
			if (options.method === 'POST') return jsonResponse(202, { id: 9, status: 'processing' });
			return jsonResponse(200, { status: 'processing', _timed_out: true });
		},
	});
	const [out] = await node.execute.call(ctx);
	assert.equal(out[0].json.id, 9);
	assert.equal(out[0].json.wait_timed_out, true);
});

test('Continue On Fail error items carry the job id when the job was created', async () => {
	const ctx = executeContext({
		params: { ...createParams(), waitForCompletion: true, maxWaitSeconds: 600 },
		handler: (options) => {
			if (options.method === 'POST') return jsonResponse(202, { id: 9, status: 'processing' });
			return jsonResponse(200, { id: 9, status: 'failed', error: 'bad media' });
		},
	});
	ctx.continueOnFail = () => true;
	const [out] = await node.execute.call(ctx);
	assert.equal(out[0].json.id, 9);
	assert.match(out[0].json.error, /Transcription 9 failed/);
});

test('get transcript and create transcript_text use the same plain-text query', async () => {
	const ctx = executeContext({
		params: { resource: 'transcription', operation: 'getTranscript', transcriptionId: '9' },
		handler: () => jsonResponse(200, 'text'),
	});
	await node.execute.call(ctx);
	assert.deepEqual(ctx.calls[0].options.qs, {
		format: 'txt',
		speaker_labels: 'false',
		timestamps: 'false',
	});

	const create = executeContext({
		params: { ...createParams(), waitForCompletion: true, includeTranscript: true },
		handler: (options) => {
			if (options.method === 'POST') return jsonResponse(202, { id: 9, status: 'processing' });
			if (options.url.endsWith('/wait')) return jsonResponse(200, { id: 9, status: 'completed' });
			return jsonResponse(200, 'text');
		},
	});
	await node.execute.call(create);
	assert.deepEqual(create.calls[2].options.qs, ctx.calls[0].options.qs);
});

test('get transcript and get subtitles read speaker labels and timestamps from options', async () => {
	const transcript = executeContext({
		params: {
			resource: 'transcription',
			operation: 'getTranscript',
			transcriptionId: '9',
			transcriptFormat: 'md',
			options: { speakerLabels: true, timestamps: true },
		},
		handler: () => jsonResponse(200, 'text'),
	});
	await node.execute.call(transcript);
	assert.deepEqual(transcript.calls[0].options.qs, {
		format: 'md',
		speaker_labels: 'true',
		timestamps: 'true',
	});

	const subtitles = executeContext({
		params: {
			resource: 'transcription',
			operation: 'getSubtitles',
			transcriptionId: '9',
			binaryPropertyName: 'data',
			options: { speakerLabels: true },
		},
		handler: () => jsonResponse(200, Buffer.from('1\n')),
	});
	await node.execute.call(subtitles);
	assert.deepEqual(subtitles.calls[0].options.qs, {
		format: 'srt',
		preset: 'youtube',
		speaker_labels: 'true',
	});
});

test('options left empty keep the defaults: subtitles without speaker labels, library ask over the whole library', async () => {
	const subtitles = executeContext({
		params: {
			resource: 'transcription',
			operation: 'getSubtitles',
			transcriptionId: '9',
			binaryPropertyName: 'data',
		},
		handler: () => jsonResponse(200, Buffer.from('1\n')),
	});
	await node.execute.call(subtitles);
	assert.deepEqual(subtitles.calls[0].options.qs, {
		format: 'srt',
		preset: 'youtube',
		speaker_labels: 'false',
	});

	const ask = executeContext({
		params: { resource: 'library', operation: 'askLibrary', question: 'who spoke first?', options: {} },
		handler: () => jsonResponse(200, { answer: 'ok' }),
	});
	await node.execute.call(ask);
	assert.deepEqual(ask.calls[0].options.body, { question: 'who spoke first?' });
});

test('get many with a status filter always asks for full pages', async () => {
	const ctx = executeContext({
		params: {
			resource: 'transcription',
			operation: 'getAll',
			returnAll: false,
			limit: 5,
			filters: { status: ['completed'] },
		},
		handler: () => jsonResponse(200, { data: [], next_cursor: null }),
	});
	await node.execute.call(ctx);
	assert.equal(ctx.calls[0].options.qs.limit, 200);
});

test('max charge: an expression that resolves to nothing never starts an uncapped job', async () => {
	for (const resolved of [undefined, '']) {
		const ctx = executeContext({
			params: createParams({ maxChargeUsd: resolved }),
			nodeParameters: { additionalFields: { maxChargeUsd: '={{ $json.budget }}' } },
			handler: () => jsonResponse(202, { id: 1 }),
		});
		await assert.rejects(node.execute.call(ctx), /Maximum Charge \(USD\) must be a number/);
		assert.equal(ctx.calls.length, 0);
	}
});

test('max charge: no ceiling only when the field is absent from the node', async () => {
	const ctx = executeContext({
		params: createParams({}),
		nodeParameters: { additionalFields: { language: 'en' } },
		handler: () => jsonResponse(202, { id: 1 }),
	});
	await node.execute.call(ctx);
	assert.equal('max_charge_usd' in ctx.calls[0].options.body, false);
});

test('create refuses to run without a valid run index', async () => {
	for (const bad of [null, -1, 1.5, '0', Number.NaN]) {
		const ctx = executeContext({
			params: createParams(),
			runIndex: bad,
			handler: () => jsonResponse(202, { id: 1 }),
		});
		await assert.rejects(node.execute.call(ctx), /run index/);
		assert.equal(ctx.calls.length, 0, String(bad));
	}
});
