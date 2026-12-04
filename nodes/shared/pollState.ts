import type { IDataObject } from 'n8n-workflow';
import { completionKey } from './transport';

export const OVERLAP_WINDOW_MS = 15 * 60 * 1000;
export const MAX_SEEN_IDS = 2000;

export interface PollState {
	completedAt: number;
	seen: Array<[number, number]>;
}

export function readPollState(raw: IDataObject): PollState | undefined {
	const completedAt = raw.completedAt;
	if (typeof completedAt !== 'number' || !Number.isFinite(completedAt)) return undefined;
	const seen: Array<[number, number]> = [];
	if (Array.isArray(raw.seen)) {
		for (const entry of raw.seen as unknown[]) {
			if (
				Array.isArray(entry) &&
				entry.length === 2 &&
				typeof entry[0] === 'number' &&
				typeof entry[1] === 'number'
			) {
				seen.push([entry[0], entry[1]]);
			}
		}
	}
	return { completedAt, seen };
}

export function writePollState(raw: IDataObject, state: PollState): void {
	raw.completedAt = state.completedAt;
	raw.seen = state.seen as unknown as IDataObject[];
}

export function windowStart(state: PollState, windowMs = OVERLAP_WINDOW_MS): number {
	return state.completedAt - windowMs;
}

export function pageReachesBeforeWindow(
	page: IDataObject[],
	state: PollState | undefined,
	windowMs = OVERLAP_WINDOW_MS,
): boolean {
	if (!state) return true;
	if (page.length === 0) return true;
	const start = windowStart(state, windowMs);
	return page.every((item) => completionKey(item) < start);
}

export interface PollDecision {
	emit: IDataObject[];
	state: PollState;
}

export function decidePoll(
	fetched: IDataObject[],
	previous: PollState | undefined,
	nowMs: number,
	windowMs = OVERLAP_WINDOW_MS,
): PollDecision {
	const completed = fetched.filter(
		(item) => item.status === 'completed' && typeof item.id === 'number',
	);

	const byId = new Map<number, IDataObject>();
	for (const item of completed) byId.set(item.id as number, item);
	const unique = [...byId.values()];

	if (!previous) {
		let mark = 0;
		for (const item of unique) mark = Math.max(mark, completionKey(item));
		if (mark === 0) mark = nowMs;
		const start = mark - windowMs;
		const seen = unique
			.map((item) => [item.id as number, completionKey(item)] as [number, number])
			.filter(([, key]) => key >= start);
		return { emit: [], state: { completedAt: mark, seen: trimSeen(seen) } };
	}

	const start = windowStart(previous, windowMs);
	const seenIds = new Set(previous.seen.map(([id]) => id));
	const emit = unique
		.filter((item) => completionKey(item) >= start && !seenIds.has(item.id as number))
		.sort((a, b) => completionKey(a) - completionKey(b) || (a.id as number) - (b.id as number));

	let mark = previous.completedAt;
	for (const item of emit) mark = Math.max(mark, completionKey(item));
	const newStart = mark - windowMs;

	const merged = new Map<number, number>();
	for (const [id, key] of previous.seen) merged.set(id, key);
	for (const item of emit) merged.set(item.id as number, completionKey(item));
	const seen = [...merged.entries()].filter(([, key]) => key >= newStart);

	return { emit, state: { completedAt: mark, seen: trimSeen(seen) } };
}

function trimSeen(seen: Array<[number, number]>): Array<[number, number]> {
	if (seen.length <= MAX_SEEN_IDS) return seen;
	return [...seen].sort((a, b) => b[1] - a[1]).slice(0, MAX_SEEN_IDS);
}
