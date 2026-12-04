import { createHash } from 'crypto';
import type {
	IDataObject,
	IExecuteFunctions,
	IHttpRequestMethods,
	IHttpRequestOptions,
	ILoadOptionsFunctions,
	INode,
	IPollFunctions,
	JsonObject,
} from 'n8n-workflow';
import { NodeApiError, NodeOperationError } from 'n8n-workflow';

import packageJson from '../../package.json';

export const API_BASE_URL = 'https://transcribe.so/api/v1';
export const CREDENTIAL_NAME = 'transcribeSoApi';
export const USER_AGENT = `n8n-nodes-transcribe-so/${packageJson.version}`;
export const API_KEYS_URL = 'https://transcribe.so/settings/api-keys';

export type TranscribeSoContext = IExecuteFunctions | IPollFunctions | ILoadOptionsFunctions;

export type ResponseEncoding = 'json' | 'text' | 'arraybuffer';

export interface ApiRequestOptions {
	method: IHttpRequestMethods;
	path: string;
	qs?: IDataObject;
	body?: IDataObject;
	headers?: IDataObject;
	encoding?: ResponseEncoding;
	itemIndex?: number;
}

export interface ApiResponse<T = unknown> {
	body: T;
	headers: IDataObject;
	statusCode: number;
}

export interface ApiErrorEnvelope {
	code?: string;
	message?: string;
	request_id?: string;
	doc_url?: string;
	field?: string;
	retry_after?: number;
	[key: string]: unknown;
}

export function parseErrorBody(body: unknown): ApiErrorEnvelope {
	let parsed: unknown = body;
	if (parsed instanceof ArrayBuffer) {
		parsed = Buffer.from(parsed);
	}
	if (Buffer.isBuffer(parsed)) {
		parsed = parsed.toString('utf8');
	}
	if (typeof parsed === 'string') {
		const text = parsed.trim();
		if (text === '') return {};
		try {
			parsed = JSON.parse(text);
		} catch {
			return { message: text.slice(0, 500) };
		}
	}
	if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
		const error = (parsed as IDataObject).error;
		if (error && typeof error === 'object' && !Array.isArray(error)) {
			return error as ApiErrorEnvelope;
		}
		if (typeof error === 'string') {
			return { message: error };
		}
		const message = (parsed as IDataObject).message;
		if (typeof message === 'string') return { message };
	}
	return {};
}

function headerValue(headers: IDataObject | undefined, name: string): string | undefined {
	if (!headers) return undefined;
	const wanted = name.toLowerCase();
	for (const key of Object.keys(headers)) {
		if (key.toLowerCase() === wanted) {
			const value = headers[key];
			if (value === undefined || value === null) return undefined;
			return String(value);
		}
	}
	return undefined;
}

export function buildApiError(
	node: INode,
	statusCode: number,
	body: unknown,
	headers?: IDataObject,
	itemIndex?: number,
): NodeApiError {
	const envelope = parseErrorBody(body);
	const code = envelope.code;
	let message = envelope.message || `transcribe.so returned HTTP ${statusCode}`;

	if (statusCode === 401) {
		message = `The transcribe.so API key was rejected. Check the key in the credential, or create a new one at ${API_KEYS_URL}.`;
	} else if (statusCode === 403 && code === 'scope_forbidden') {
		message = `This transcribe.so API key is read only. Create a key with write access at ${API_KEYS_URL}.`;
	}

	const details: string[] = [];
	if (envelope.message && envelope.message !== message) details.push(envelope.message);
	if (code) details.push(`Error code: ${code}`);
	if (envelope.field) details.push(`Field: ${envelope.field}`);
	const retryAfter = envelope.retry_after ?? headerValue(headers, 'retry-after');
	if (retryAfter !== undefined && retryAfter !== null && retryAfter !== '') {
		details.push(`Retry after: ${retryAfter} seconds`);
	}
	const requestId = envelope.request_id ?? headerValue(headers, 'x-request-id');
	if (requestId) details.push(`Request ID: ${requestId}`);
	if (envelope.doc_url) details.push(`More information: ${envelope.doc_url}`);

	const errorResponse: JsonObject = {
		message,
		httpCode: String(statusCode),
	};
	if (code) errorResponse.code = code;
	if (requestId) errorResponse.request_id = requestId;
	if (envelope.doc_url) errorResponse.doc_url = envelope.doc_url;

	const error = new NodeApiError(node, errorResponse, {
		message,
		description: details.length > 0 ? details.join('\n') : undefined,
		httpCode: String(statusCode),
		itemIndex,
	});
	if (envelope.doc_url) {
		(error as NodeApiError & { docUrl?: string }).docUrl = envelope.doc_url;
	}
	return error;
}

export async function apiRequest<T = IDataObject>(
	this: TranscribeSoContext,
	options: ApiRequestOptions,
): Promise<ApiResponse<T>> {
	const encoding = options.encoding ?? 'json';
	const request: IHttpRequestOptions = {
		method: options.method,
		baseURL: API_BASE_URL,
		url: options.path,
		headers: {
			'User-Agent': USER_AGENT,
			Accept: encoding === 'json' ? 'application/json' : '*/*',
			...(options.headers ?? {}),
		},
		returnFullResponse: true,
		ignoreHttpStatusErrors: true,
	};
	if (options.qs && Object.keys(options.qs).length > 0) request.qs = options.qs;
	if (options.body !== undefined) request.body = options.body;
	if (encoding === 'json') {
		request.json = true;
	} else {
		request.json = false;
		request.encoding = encoding;
	}

	const response = (await this.helpers.httpRequestWithAuthentication.call(
		this,
		CREDENTIAL_NAME,
		request,
	)) as { body: unknown; headers?: IDataObject; statusCode: number };

	const statusCode = Number(response.statusCode);
	const headers = response.headers ?? {};
	if (!(statusCode >= 200 && statusCode < 300)) {
		throw buildApiError(this.getNode(), statusCode, response.body, headers, options.itemIndex);
	}

	let body = response.body;
	if (encoding === 'json' && typeof body === 'string') {
		const text = body.trim();
		body = text === '' ? {} : JSON.parse(text);
	}
	return { body: body as T, headers, statusCode };
}

export interface ListPage<T> {
	data: T[];
	next_cursor?: string | null;
}

export async function paginate<T>(
	fetchPage: (cursor: string | undefined) => Promise<ListPage<T>>,
	options: { limit?: number; maxPages?: number } = {},
): Promise<T[]> {
	const results: T[] = [];
	const seenCursors = new Set<string>();
	const maxPages = options.maxPages ?? 1000;
	let cursor: string | undefined;
	for (let page = 0; page < maxPages; page++) {
		const response = await fetchPage(cursor);
		const data = Array.isArray(response?.data) ? response.data : [];
		for (const item of data) {
			results.push(item);
			if (options.limit !== undefined && results.length >= options.limit) {
				return results;
			}
		}
		const next = response?.next_cursor;
		if (!next || data.length === 0 || seenCursors.has(next)) break;
		seenCursors.add(next);
		cursor = next;
	}
	return results;
}

export interface IdempotencyParts {
	instanceId: string;
	executionId: string;
	nodeId: string;
	runIndex: number;
	itemIndex: number;
}

export function idempotencyKey(parts: IdempotencyParts): string {
	const digest = createHash('sha256')
		.update(
			[parts.instanceId, parts.executionId, parts.nodeId, parts.runIndex, parts.itemIndex].join(
				'\u0000',
			),
		)
		.digest('hex');
	return `n8n-${digest}`;
}

export const TERMINAL_STATUSES = ['completed', 'failed', 'cancelled'];

export interface WaitLoopOptions {
	node: INode;
	initial?: IDataObject;
	maxWaitSeconds: number;
	now?: () => number;
	perCallSeconds?: number;
	isTransient?: (error: unknown) => boolean;
}

export function isTransientError(error: unknown): boolean {
	if (!error || typeof error !== 'object') return false;
	const httpCode = Number((error as { httpCode?: unknown }).httpCode);
	if (!Number.isFinite(httpCode) || httpCode === 0) return true;
	return httpCode >= 500;
}

export interface WaitLoopResult {
	job: IDataObject;
	finished: boolean;
}

export async function waitLoop(
	fetchWait: (timeoutSeconds: number) => Promise<IDataObject>,
	options: WaitLoopOptions,
): Promise<WaitLoopResult> {
	const now = options.now ?? (() => Date.now());
	const perCall = Math.min(45, Math.max(1, options.perCallSeconds ?? 30));
	const maxWait = Math.max(1, Math.floor(options.maxWaitSeconds));
	const deadline = now() + maxWait * 1000;
	const maxCalls = Math.ceil(maxWait / perCall) + 3;
	const isTransient = options.isTransient ?? isTransientError;
	const maxConsecutiveFailures = 2;
	let consecutiveFailures = 0;
	const initial = options.initial ?? {};
	let job: IDataObject = { ...initial };
	for (let call = 0; call < maxCalls; call++) {
		const remaining = Math.ceil((deadline - now()) / 1000);
		if (call > 0 && remaining <= 0) break;
		const timeout = Math.max(1, Math.min(perCall, remaining));
		try {
			job = { ...initial, ...(await fetchWait(timeout)) };
			consecutiveFailures = 0;
		} catch (error) {
			consecutiveFailures++;
			if (!isTransient(error) || consecutiveFailures > maxConsecutiveFailures) {
				if (error instanceof NodeApiError) {
					throw new NodeApiError(options.node, error as unknown as JsonObject);
				}
				throw new NodeOperationError(options.node, error as Error);
			}
			continue;
		}
		const status = typeof job.status === 'string' ? job.status : '';
		if (TERMINAL_STATUSES.includes(status)) return { job, finished: true };
		if (job.reason === 'not_started') return { job, finished: false };
	}
	return { job, finished: false };
}

export function completionKey(item: IDataObject): number {
	const candidates = [item.processing_completed_at, item.updated_at, item.created_at];
	for (const candidate of candidates) {
		if (typeof candidate === 'string' && candidate !== '') {
			const ms = Date.parse(candidate);
			if (!Number.isNaN(ms)) return ms;
		}
	}
	return 0;
}

export function onlyCompleted<T extends IDataObject>(items: T[]): T[] {
	return items.filter((item) => item.status === 'completed');
}

export function formatTimestamp(totalSeconds: number): string {
	const seconds = Math.max(0, Math.floor(totalSeconds));
	const h = Math.floor(seconds / 3600);
	const m = Math.floor((seconds % 3600) / 60);
	const s = seconds % 60;
	const mm = String(m).padStart(2, '0');
	const ss = String(s).padStart(2, '0');
	return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}
