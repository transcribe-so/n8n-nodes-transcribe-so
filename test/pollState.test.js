'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');

const {
	OVERLAP_WINDOW_MS,
	decidePoll,
	pageReachesBeforeWindow,
	readPollState,
	writePollState,
} = require('../dist/nodes/shared/pollState');
const { job } = require('./helpers');

const T0 = Date.parse('2026-12-04T10:00:00.000Z');
const at = (offsetMs) => new Date(T0 + offsetMs).toISOString();

test('first activation records the mark and emits nothing', () => {
	const fetched = [job(3, at(0)), job(2, at(-60_000)), job(1, at(-3 * OVERLAP_WINDOW_MS))];
	const decision = decidePoll(fetched, undefined, T0 + 5000);
	assert.deepEqual(decision.emit, []);
	assert.equal(decision.state.completedAt, T0);
	assert.deepEqual(
		decision.state.seen.map(([id]) => id).sort(),
		[2, 3],
		'only ids inside the overlap window are remembered',
	);
});

test('first activation on an empty account uses the current time', () => {
	const decision = decidePoll([], undefined, T0);
	assert.equal(decision.state.completedAt, T0);
	assert.deepEqual(decision.state.seen, []);
});

test('later polls emit only new completed jobs, oldest first', () => {
	const previous = { completedAt: T0, seen: [[3, T0]] };
	const fetched = [
		job(5, at(20_000)),
		job(4, at(10_000)),
		job(3, at(0)),
		job(6, at(15_000), 'failed'),
		job(7, at(30_000), 'processing'),
	];
	const decision = decidePoll(fetched, previous, T0 + 60_000);
	assert.deepEqual(
		decision.emit.map((item) => item.id),
		[4, 5],
	);
	assert.equal(decision.state.completedAt, T0 + 20_000);
	assert.deepEqual(decision.state.seen.map(([id]) => id).sort(), [3, 4, 5]);
});

test('a job committed late inside the overlap window is still emitted once', () => {
	const previous = { completedAt: T0, seen: [[3, T0]] };
	const late = job(9, at(-2 * 60_000));
	const first = decidePoll([job(3, at(0)), late], previous, T0 + 1000);
	assert.deepEqual(
		first.emit.map((item) => item.id),
		[9],
	);
	assert.equal(first.state.completedAt, T0, 'the mark never moves backwards');

	const second = decidePoll([job(3, at(0)), late], first.state, T0 + 2000);
	assert.deepEqual(second.emit, [], 'the same job is never emitted twice');
});

test('jobs older than the overlap window are ignored', () => {
	const previous = { completedAt: T0, seen: [] };
	const old = job(1, at(-OVERLAP_WINDOW_MS - 1));
	const decision = decidePoll([old], previous, T0);
	assert.deepEqual(decision.emit, []);
});

test('seen ids outside the moved window are dropped', () => {
	const previous = {
		completedAt: T0,
		seen: [
			[1, T0 - 60_000],
			[2, T0],
		],
	};
	const fresh = job(3, at(OVERLAP_WINDOW_MS));
	const decision = decidePoll([fresh], previous, T0 + OVERLAP_WINDOW_MS);
	assert.deepEqual(decision.state.seen.map(([id]) => id).sort(), [2, 3]);
});

test('duplicate rows across pages are emitted once', () => {
	const previous = { completedAt: T0, seen: [] };
	const decision = decidePoll([job(4, at(1000)), job(4, at(1000))], previous, T0);
	assert.deepEqual(
		decision.emit.map((item) => item.id),
		[4],
	);
});

test('poll state round-trips through workflow static data', () => {
	const raw = {};
	assert.equal(readPollState(raw), undefined);
	writePollState(raw, { completedAt: T0, seen: [[1, T0]] });
	assert.deepEqual(readPollState(raw), { completedAt: T0, seen: [[1, T0]] });
	assert.equal(readPollState({ completedAt: 'yesterday' }), undefined);
	assert.deepEqual(readPollState({ completedAt: T0, seen: [[1], 'x', [2, T0]] }).seen, [[2, T0]]);
});

test('pageReachesBeforeWindow stops paging once a page is entirely older than the window', () => {
	const state = { completedAt: T0, seen: [] };
	assert.equal(pageReachesBeforeWindow([job(1, at(-OVERLAP_WINDOW_MS - 10))], state), true);
	assert.equal(
		pageReachesBeforeWindow([job(2, at(0)), job(1, at(-OVERLAP_WINDOW_MS - 10))], state),
		false,
	);
	assert.equal(pageReachesBeforeWindow([], state), true);
});
