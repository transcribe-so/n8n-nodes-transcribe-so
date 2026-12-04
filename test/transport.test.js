'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { NodeApiError } = require('n8n-workflow');

const {
	API_BASE_URL,
	CREDENTIAL_NAME,
	apiRequest,
	buildApiError,
	completionKey,
	formatTimestamp,
	idempotencyKey,
	paginate,
	parseErrorBody,
	waitLoop,
} = require('../dist/nodes/shared/transport');
const { NODE, executeContext, jsonResponse } = require('./helpers');

test('parseErrorBody reads the error envelope from objects, strings and buffers', () => {
	const envelope = { error: { code: 'not_found', message: 'Nope', request_id: 'req_1' } };
	assert.equal(parseErrorBody(envelope).code, 'not_found');
	assert.equal(parseErrorBody(JSON.stringify(envelope)).message, 'Nope');
	assert.equal(parseErrorBody(Buffer.from(JSON.stringify(envelope))).request_id, 'req_1');
	assert.deepEqual(parseErrorBody('plain failure'), { message: 'plain failure' });
	assert.deepEqual(parseErrorBody(''), {});
	assert.deepEqual(parseErrorBody(undefined), {});
});

test('buildApiError keeps doc_url, request id and HTTP code', () => {
	const error = buildApiError(
		NODE,
		402,
		{
			error: {
				code: 'insufficient_funds',
				message: 'Wallet balance too low.',
				request_id: 'req_abc',
				doc_url: 'https://transcribe.so/billing',
			},
		},
		{},
		3,
	);
	assert.ok(error instanceof NodeApiError);
	assert.equal(error.httpCode, '402');
	assert.equal(error.message, 'Wallet balance too low.');
	assert.match(error.description, /More information: https:\/\/transcribe\.so\/billing/);
	assert.match(error.description, /Request ID: req_abc/);
	assert.match(error.description, /Error code: insufficient_funds/);
	assert.equal(error.docUrl, 'https://transcribe.so/billing');
	assert.equal(error.context.itemIndex, 3);
});

test('buildApiError explains 401 and read-only keys', () => {
	const unauthorized = buildApiError(NODE, 401, {
		error: { code: 'invalid_api_key', message: 'bad' },
	});
	assert.match(unauthorized.message, /API key was rejected/);
	const readOnly = buildApiError(NODE, 403, { error: { code: 'scope_forbidden', message: 'no' } });
	assert.match(readOnly.message, /read only/);
});

test('buildApiError reports Retry-After from the header', () => {
	const error = buildApiError(
		NODE,
		429,
		{ error: { code: 'rate_limited', message: 'Slow down' } },
		{ 'Retry-After': '60', 'X-Request-Id': 'req_h' },
	);
	assert.match(error.description, /Retry after: 60 seconds/);
	assert.match(error.description, /Request ID: req_h/);
});

test('apiRequest uses the credential, base URL and user agent, and returns the body', async () => {
	const ctx = executeContext({ handler: () => jsonResponse(200, { id: 7 }) });
	const response = await apiRequest.call(ctx, {
		method: 'GET',
		path: '/transcriptions/7',
		qs: { include: 'chapters' },
	});
	assert.deepEqual(response.body, { id: 7 });
	const [call] = ctx.calls;
	assert.equal(call.credentialName, CREDENTIAL_NAME);
	assert.equal(call.options.baseURL, API_BASE_URL);
	assert.equal(call.options.url, '/transcriptions/7');
	assert.equal(call.options.ignoreHttpStatusErrors, true);
	assert.equal(call.options.returnFullResponse, true);
	assert.equal(call.options.json, true);
	assert.match(call.options.headers['User-Agent'], /^n8n-nodes-transcribe-so\//);
	assert.equal(call.options.headers.Authorization, undefined);
	assert.deepEqual(call.options.qs, { include: 'chapters' });
});

test('apiRequest asks for text bodies without JSON parsing', async () => {
	const ctx = executeContext({ handler: () => jsonResponse(200, 'Hello world') });
	const response = await apiRequest.call(ctx, {
		method: 'GET',
		path: '/transcriptions/7/transcript',
		encoding: 'text',
	});
	assert.equal(response.body, 'Hello world');
	assert.equal(ctx.calls[0].options.json, false);
	assert.equal(ctx.calls[0].options.encoding, 'text');
});

test('apiRequest turns error responses into NodeApiError with doc_url', async () => {
	const ctx = executeContext({
		handler: () =>
			jsonResponse(
				409,
				Buffer.from(
					JSON.stringify({
						error: {
							code: 'not_ready',
							message: 'Transcription is still processing.',
							doc_url: 'https://transcribe.so/developers/docs#wait',
						},
					}),
				),
			),
	});
	await assert.rejects(
		apiRequest.call(ctx, {
			method: 'GET',
			path: '/transcriptions/7/subtitles',
			encoding: 'arraybuffer',
			itemIndex: 0,
		}),
		(error) => {
			assert.ok(error instanceof NodeApiError);
			assert.equal(error.httpCode, '409');
			assert.match(error.description, /developers\/docs#wait/);
			return true;
		},
	);
});

test('paginate follows next_cursor until it runs out', async () => {
	const pages = {
		start: { data: [1, 2], next_cursor: 'a' },
		a: { data: [3, 4], next_cursor: 'b' },
		b: { data: [5], next_cursor: null },
	};
	const seen = [];
	const all = await paginate(async (cursor) => {
		seen.push(cursor);
		return pages[cursor ?? 'start'];
	});
	assert.deepEqual(all, [1, 2, 3, 4, 5]);
	assert.deepEqual(seen, [undefined, 'a', 'b']);
});

test('paginate stops at the limit without fetching more pages', async () => {
	let calls = 0;
	const all = await paginate(
		async () => {
			calls++;
			return { data: [1, 2, 3], next_cursor: `c${calls}` };
		},
		{ limit: 5 },
	);
	assert.deepEqual(all, [1, 2, 3, 1, 2]);
	assert.equal(calls, 2);
});

test('paginate stops on a repeated cursor or an empty page', async () => {
	let calls = 0;
	const repeated = await paginate(async () => {
		calls++;
		return { data: [calls], next_cursor: 'same' };
	});
	assert.deepEqual(repeated, [1, 2]);

	const empty = await paginate(async () => ({ data: [], next_cursor: 'more' }));
	assert.deepEqual(empty, []);
});

test('idempotencyKey is stable for the same instance, execution, node, run and item', () => {
	const base = {
		instanceId: 'i-1',
		executionId: 'exec-1',
		nodeId: 'node-1',
		runIndex: 0,
		itemIndex: 0,
	};
	const key = idempotencyKey(base);
	assert.equal(key, idempotencyKey({ ...base }));
	assert.match(key, /^n8n-[0-9a-f]{64}$/);
	assert.ok(key.length <= 128);
	for (const change of [
		{ instanceId: 'i-2' },
		{ executionId: 'exec-2' },
		{ nodeId: 'node-2' },
		{ runIndex: 1 },
		{ itemIndex: 1 },
	]) {
		assert.notEqual(key, idempotencyKey({ ...base, ...change }), JSON.stringify(change));
	}
	assert.notEqual(
		idempotencyKey({ ...base, executionId: 'exec-1', nodeId: 'node-11' }),
		idempotencyKey({ ...base, executionId: 'exec-11', nodeId: 'node-1' }),
	);
});

test('waitLoop returns as soon as the job is terminal', async () => {
	const timeouts = [];
	const replies = [
		{ id: 1, status: 'processing', _timed_out: true },
		{ id: 1, status: 'completed' },
	];
	const result = await waitLoop(
		async (timeout) => {
			timeouts.push(timeout);
			return replies.shift();
		},
		{ node: NODE, maxWaitSeconds: 600 },
	);
	assert.equal(result.finished, true);
	assert.equal(result.job.status, 'completed');
	assert.deepEqual(timeouts, [30, 30]);
});

test('waitLoop returns the in-progress job when the maximum wait passes', async () => {
	let clock = 0;
	let calls = 0;
	const result = await waitLoop(
		async (timeout) => {
			calls++;
			clock += timeout * 1000;
			return { id: 1, status: 'processing', _timed_out: true };
		},
		{ node: NODE, maxWaitSeconds: 75, now: () => clock },
	);
	assert.equal(result.finished, false);
	assert.equal(result.job.status, 'processing');
	assert.equal(calls, 3);
	assert.equal(clock, 75000);
});

test('waitLoop is bounded even if the server answers instantly', async () => {
	let calls = 0;
	const result = await waitLoop(
		async () => {
			calls++;
			return { id: 1, status: 'processing' };
		},
		{ node: NODE, maxWaitSeconds: 60, now: () => 0 },
	);
	assert.equal(result.finished, false);
	assert.ok(calls <= 5, `made ${calls} calls`);
});

test('waitLoop rides out a short network blip but not a client error', async () => {
	const replies = [
		() => {
			throw new TypeError('fetch failed');
		},
		() => ({ id: 1, status: 'completed' }),
	];
	const result = await waitLoop(async () => replies.shift()(), { node: NODE, maxWaitSeconds: 600 });
	assert.equal(result.finished, true);

	let calls = 0;
	await assert.rejects(
		waitLoop(
			async () => {
				calls++;
				throw buildApiError(NODE, 404, { error: { code: 'not_found', message: 'gone' } });
			},
			{ node: NODE, maxWaitSeconds: 600 },
		),
		/gone/,
	);
	assert.equal(calls, 1);

	let failures = 0;
	await assert.rejects(
		waitLoop(
			async () => {
				failures++;
				throw buildApiError(NODE, 503, { error: { code: 'internal_error', message: 'down' } });
			},
			{ node: NODE, maxWaitSeconds: 600 },
		),
		/down/,
	);
	assert.equal(failures, 3);
});

test('waitLoop stops on a job that was never started', async () => {
	let calls = 0;
	const result = await waitLoop(
		async () => {
			calls++;
			return { id: 1, status: 'pending', reason: 'not_started', _timed_out: false };
		},
		{ node: NODE, maxWaitSeconds: 600 },
	);
	assert.equal(calls, 1);
	assert.equal(result.finished, false);
});

test('completionKey falls back from completion time to updated and created time', () => {
	assert.equal(
		completionKey({ processing_completed_at: '2026-12-01T00:00:10.000Z' }),
		Date.parse('2026-12-01T00:00:10.000Z'),
	);
	assert.equal(
		completionKey({ processing_completed_at: null, updated_at: '2026-12-01T00:00:05.000Z' }),
		Date.parse('2026-12-01T00:00:05.000Z'),
	);
	assert.equal(completionKey({}), 0);
});

test('formatTimestamp prints mm:ss and h:mm:ss', () => {
	assert.equal(formatTimestamp(0), '00:00');
	assert.equal(formatTimestamp(1121.5), '18:41');
	assert.equal(formatTimestamp(3725), '1:02:05');
});
