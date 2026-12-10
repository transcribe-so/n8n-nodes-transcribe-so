import type {
	IDataObject,
	IExecuteFunctions,
	INodeExecutionData,
	INodeType,
	INodeTypeDescription,
	JsonObject,
} from 'n8n-workflow';
import { NodeApiError, NodeConnectionTypes, NodeOperationError } from 'n8n-workflow';

import { libraryFields, libraryOperations } from './descriptions/LibraryDescription';
import {
	transcriptionFields,
	transcriptionOperations,
} from './descriptions/TranscriptionDescription';
import {
	apiRequest,
	formatTimestamp,
	idempotencyKey,
	paginate,
	waitLoop,
	type ListPage,
} from '../shared/transport';

const SUBTITLE_TYPES: Record<string, { extension: string; mimeType: string }> = {
	srt: { extension: 'srt', mimeType: 'application/x-subrip' },
	vtt: { extension: 'vtt', mimeType: 'text/vtt' },
	'vtt-karaoke': { extension: 'vtt', mimeType: 'text/vtt' },
	json: { extension: 'json', mimeType: 'application/json' },
};

function textParam(value: unknown): string {
	if (typeof value === 'string') return value.trim();
	if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
	if (typeof value === 'bigint') return String(value);
	return '';
}

function describeValue(value: unknown): string {
	let text: string;
	if (typeof value === 'object' && value !== null) {
		try {
			text = JSON.stringify(value) ?? String(value);
		} catch {
			text = Object.prototype.toString.call(value);
		}
	} else {
		text = String(value ?? '').trim();
	}
	return text.length > 80 ? `${text.slice(0, 77)}...` : text;
}

function invalidId(this: IExecuteFunctions, value: unknown, itemIndex: number): NodeOperationError {
	return new NodeOperationError(
		this.getNode(),
		`"${describeValue(value)}" is not a valid transcription ID. Use the numeric ID, for example 4821.`,
		{ itemIndex },
	);
}

function parseId(this: IExecuteFunctions, value: unknown, itemIndex: number): number {
	const single = Array.isArray(value) && value.length === 1 ? value[0] : value;
	if (typeof single === 'object' && single !== null) throw invalidId.call(this, single, itemIndex);
	const text = String(single ?? '').trim();
	if (!/^\d+$/.test(text) || Number(text) < 1 || !Number.isSafeInteger(Number(text))) {
		throw invalidId.call(this, single, itemIndex);
	}
	return Number(text);
}

function idListParts(this: IExecuteFunctions, value: unknown, itemIndex: number): unknown[] {
	if (Array.isArray(value)) {
		return value.flatMap((entry) => {
			if (entry === undefined || entry === null) {
				throw new NodeOperationError(
					this.getNode(),
					'Transcription IDs contains an empty entry (null or undefined). Remove it or use a numeric ID, for example 4821.',
					{ itemIndex },
				);
			}
			return idListParts.call(this, entry, itemIndex);
		});
	}
	if (value === undefined || value === null) return [];
	if (typeof value === 'object') return [value];
	return String(value).split(',');
}

function parseIdList(this: IExecuteFunctions, value: unknown, itemIndex: number): number[] {
	const parts = idListParts
		.call(this, value, itemIndex)
		.map((part) => (typeof part === 'string' ? part.trim() : part))
		.filter((part) => part !== '');
	if (parts.length > 50) {
		throw new NodeOperationError(this.getNode(), 'Use at most 50 transcription IDs.', {
			itemIndex,
		});
	}
	return parts.map((part) => parseId.call(this, part, itemIndex));
}

interface CreateState {
	transcriptionId?: number;
}

export const TRANSCRIPT_TEXT_QUERY: IDataObject = {
	format: 'txt',
	speaker_labels: 'false',
	timestamps: 'false',
};

function maxChargeFieldIsSet(this: IExecuteFunctions): boolean {
	const additional = this.getNode().parameters?.additionalFields;
	return (
		!!additional &&
		typeof additional === 'object' &&
		!Array.isArray(additional) &&
		Object.prototype.hasOwnProperty.call(additional, 'maxChargeUsd')
	);
}

function parseMaxCharge(
	this: IExecuteFunctions,
	raw: unknown,
	itemIndex: number,
): number | undefined {
	if (!maxChargeFieldIsSet.call(this)) return undefined;
	const value =
		typeof raw === 'number'
			? raw
			: typeof raw === 'string' && raw.trim() !== ''
				? Number(raw.trim())
				: Number.NaN;
	if (!Number.isFinite(value) || value < 0) {
		throw new NodeOperationError(
			this.getNode(),
			`Maximum Charge (USD) must be a number of 0 or more, got "${String(raw)}".`,
			{ itemIndex },
		);
	}
	return value;
}

function currentRunIndex(this: IExecuteFunctions, itemIndex: number): number {
	const runIndex: unknown = this.getWorkflowDataProxy(itemIndex).$runIndex;
	if (typeof runIndex !== 'number' || !Number.isInteger(runIndex) || runIndex < 0) {
		throw new NodeOperationError(
			this.getNode(),
			'Could not read the node run index, so a safe Idempotency-Key cannot be built. Nothing was started.',
			{ itemIndex },
		);
	}
	return runIndex;
}

async function createTranscription(
	this: IExecuteFunctions,
	itemIndex: number,
	state: CreateState,
): Promise<IDataObject> {
	const url = textParam(this.getNodeParameter('url', itemIndex));
	if (url === '') {
		throw new NodeOperationError(this.getNode(), 'Media URL is required.', { itemIndex });
	}
	const additional = this.getNodeParameter('additionalFields', itemIndex, {}) as IDataObject;
	const waitForCompletion = this.getNodeParameter('waitForCompletion', itemIndex, false) as boolean;

	const body: IDataObject = {
		source: (additional.source as string) || 'external_url',
		url,
	};
	const language = textParam(additional.language);
	if (language !== '') body.language = language;
	const maxCharge = parseMaxCharge.call(this, additional.maxChargeUsd, itemIndex);
	if (maxCharge !== undefined) body.max_charge_usd = maxCharge;
	const clientReference = textParam(additional.clientReference);
	if (clientReference !== '') body.client_reference = clientReference;
	const callbackUrl = textParam(additional.callbackUrl);
	if (callbackUrl !== '') body.callback_url = callbackUrl;

	const headers: IDataObject = {};
	const executionId = this.getExecutionId();
	const node = this.getNode();
	if (executionId) {
		headers['Idempotency-Key'] = idempotencyKey({
			instanceId: this.getInstanceId(),
			executionId,
			nodeId: node.id ?? node.name,
			runIndex: currentRunIndex.call(this, itemIndex),
			itemIndex,
		});
	}

	const created = await apiRequest.call(this, {
		method: 'POST',
		path: '/transcriptions',
		body,
		headers,
		itemIndex,
	});
	const job = created.body as IDataObject;
	const id = Number(job.id);
	if (Number.isFinite(id) && id >= 1) state.transcriptionId = id;
	if (!waitForCompletion) return job;
	if (state.transcriptionId === undefined) return job;
	const maxWaitSeconds = this.getNodeParameter('maxWaitSeconds', itemIndex, 600) as number;
	const includeTranscript = this.getNodeParameter('includeTranscript', itemIndex, true) as boolean;

	const { job: latest, finished } = await waitLoop(
		async (timeout) =>
			(
				await apiRequest.call(this, {
					method: 'GET',
					path: `/transcriptions/${id}/wait`,
					qs: { timeout },
					itemIndex,
				})
			).body as IDataObject,
		{ node: this.getNode(), maxWaitSeconds, initial: job },
	);

	const result: IDataObject = { ...latest };
	if (job.callback && result.callback === undefined) result.callback = job.callback;
	if (!finished) {
		result.wait_timed_out = true;
		return result;
	}
	if (latest.status === 'failed' || latest.status === 'cancelled') {
		const reason =
			typeof latest.error === 'string'
				? latest.error
				: latest.error && typeof latest.error === 'object'
					? String((latest.error as IDataObject).message ?? '')
					: '';
		throw new NodeOperationError(
			this.getNode(),
			`Transcription ${id} ${latest.status}${reason ? `: ${reason}` : '.'}`,
			{ itemIndex },
		);
	}
	if (includeTranscript && latest.status === 'completed') {
		const text = await getTextBody.call(
			this,
			`/transcriptions/${id}/transcript`,
			TRANSCRIPT_TEXT_QUERY,
			itemIndex,
			'text',
		);
		result.transcript_text = String(text ?? '');
	}
	return result;
}

async function getManyTranscriptions(
	this: IExecuteFunctions,
	itemIndex: number,
): Promise<IDataObject[]> {
	const returnAll = this.getNodeParameter('returnAll', itemIndex, false) as boolean;
	const limit = returnAll ? undefined : (this.getNodeParameter('limit', itemIndex, 50) as number);
	const filters = this.getNodeParameter('filters', itemIndex, {}) as IDataObject;

	const qs: IDataObject = {};
	const statuses = Array.isArray(filters.status) ? (filters.status as string[]) : [];
	if (statuses.length > 0) qs.status = statuses.join(',');
	if (filters.apiOnly === true) qs.api_only = 'true';
	const clientReference = textParam(filters.clientReference);
	if (clientReference !== '') qs.client_reference = clientReference;

	const pageSize =
		limit === undefined || statuses.length > 0 ? 200 : Math.min(200, Math.max(1, limit));
	const fetchPage = async (cursor: string | undefined) => {
		const page = await apiRequest.call(this, {
			method: 'GET',
			path: '/transcriptions',
			qs: { ...qs, limit: pageSize, ...(cursor ? { cursor } : {}) },
			itemIndex,
		});
		const body = page.body as unknown as ListPage<IDataObject>;
		const data = Array.isArray(body.data) ? body.data : [];
		return {
			data:
				statuses.length > 0 ? data.filter((job) => statuses.includes(String(job.status))) : data,
			next_cursor: body.next_cursor,
		};
	};
	return paginate(fetchPage, { limit });
}

async function getTextBody(
	this: IExecuteFunctions,
	path: string,
	qs: IDataObject,
	itemIndex: number,
	encoding: 'text' | 'arraybuffer',
): Promise<unknown> {
	const response = await apiRequest.call(this, {
		method: 'GET',
		path,
		qs,
		encoding,
		itemIndex,
	});
	return response.body;
}

export class TranscribeSo implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'transcribe.so',
		name: 'transcribeSo',
		icon: {
			light: 'file:../../icons/transcribeso.light.svg',
			dark: 'file:../../icons/transcribeso.dark.svg',
		},
		group: ['transform'],
		version: [1],
		subtitle: '={{$parameter["operation"] + ": " + $parameter["resource"]}}',
		description:
			'Transcribe public video, podcast and audio links, get transcripts and subtitles, and ask questions with timestamped citations',
		defaults: {
			name: 'transcribe.so',
		},
		usableAsTool: true,
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		credentials: [
			{
				name: 'transcribeSoApi',
				required: true,
			},
		],
		properties: [
			{
				displayName: 'Resource',
				name: 'resource',
				type: 'options',
				noDataExpression: true,
				options: [
					{ name: 'Transcription', value: 'transcription' },
					{ name: 'Library', value: 'library' },
				],
				default: 'transcription',
			},
			...transcriptionOperations,
			...transcriptionFields,
			...libraryOperations,
			...libraryFields,
		],
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const returnData: INodeExecutionData[] = [];

		for (let i = 0; i < items.length; i++) {
			const createState: CreateState = {};
			try {
				const resource = this.getNodeParameter('resource', i) as string;
				const operation = this.getNodeParameter('operation', i) as string;

				if (resource === 'transcription') {
					if (operation === 'create') {
						returnData.push({
							json: await createTranscription.call(this, i, createState),
							pairedItem: { item: i },
						});
					} else if (operation === 'get') {
						const id = parseId.call(this, this.getNodeParameter('transcriptionId', i), i);
						const response = await apiRequest.call(this, {
							method: 'GET',
							path: `/transcriptions/${id}`,
							itemIndex: i,
						});
						returnData.push({ json: response.body as IDataObject, pairedItem: { item: i } });
					} else if (operation === 'getAll') {
						const jobs = await getManyTranscriptions.call(this, i);
						for (const job of jobs) returnData.push({ json: job, pairedItem: { item: i } });
					} else if (operation === 'getTranscript') {
						const id = parseId.call(this, this.getNodeParameter('transcriptionId', i), i);
						const format = this.getNodeParameter('transcriptFormat', i, 'txt') as string;
						const options = this.getNodeParameter('options', i, {}) as IDataObject;
						const speakerLabels = Boolean(options.speakerLabels);
						const timestamps = Boolean(options.timestamps);
						const text = await getTextBody.call(
							this,
							`/transcriptions/${id}/transcript`,
							{
								format,
								speaker_labels: speakerLabels ? 'true' : 'false',
								timestamps: timestamps ? 'true' : 'false',
							},
							i,
							'text',
						);
						returnData.push({
							json: { id, format, text: String(text ?? '') },
							pairedItem: { item: i },
						});
					} else if (operation === 'getSubtitles') {
						const id = parseId.call(this, this.getNodeParameter('transcriptionId', i), i);
						const format = this.getNodeParameter('subtitleFormat', i, 'srt') as string;
						const preset = this.getNodeParameter('subtitlePreset', i, 'youtube') as string;
						const options = this.getNodeParameter('options', i, {}) as IDataObject;
						const speakerLabels = Boolean(options.speakerLabels);
						const binaryPropertyName = this.getNodeParameter(
							'binaryPropertyName',
							i,
							'data',
						) as string;
						const raw = await getTextBody.call(
							this,
							`/transcriptions/${id}/subtitles`,
							{ format, preset, speaker_labels: speakerLabels ? 'true' : 'false' },
							i,
							'arraybuffer',
						);
						const buffer = Buffer.isBuffer(raw)
							? raw
							: raw instanceof ArrayBuffer
								? Buffer.from(raw)
								: Buffer.from(String(raw ?? ''), 'utf8');
						const type = SUBTITLE_TYPES[format] ?? SUBTITLE_TYPES.srt;
						const binary = await this.helpers.prepareBinaryData(
							buffer,
							`transcription-${id}.${type.extension}`,
							type.mimeType,
						);
						returnData.push({
							json: { id, format, preset, file_name: binary.fileName },
							binary: { [binaryPropertyName]: binary },
							pairedItem: { item: i },
						});
					} else if (operation === 'ask') {
						const id = parseId.call(this, this.getNodeParameter('transcriptionId', i), i);
						const question = textParam(this.getNodeParameter('question', i));
						const response = await apiRequest.call(this, {
							method: 'POST',
							path: `/transcriptions/${id}/ask`,
							body: { question },
							itemIndex: i,
						});
						returnData.push({ json: response.body as IDataObject, pairedItem: { item: i } });
					} else if (operation === 'delete') {
						const id = parseId.call(this, this.getNodeParameter('transcriptionId', i), i);
						const response = await apiRequest.call(this, {
							method: 'DELETE',
							path: `/transcriptions/${id}`,
							itemIndex: i,
						});
						returnData.push({ json: response.body as IDataObject, pairedItem: { item: i } });
					} else {
						throw new NodeOperationError(this.getNode(), `Unknown operation: ${operation}`, {
							itemIndex: i,
						});
					}
				} else if (resource === 'library') {
					const options = this.getNodeParameter('options', i, {}) as IDataObject;
					const ids = parseIdList.call(
						this,
						options.transcriptionIds === undefined ? '' : options.transcriptionIds,
						i,
					);
					if (operation === 'findQuote') {
						const query = textParam(this.getNodeParameter('query', i));
						const limit = this.getNodeParameter('limit', i, 50) as number;
						const qs: IDataObject = { q: query, limit };
						if (ids.length > 0) qs.transcription_ids = ids.join(',');
						const response = await apiRequest.call(this, {
							method: 'GET',
							path: '/search',
							qs,
							itemIndex: i,
						});
						const hits = Array.isArray((response.body as IDataObject).hits)
							? ((response.body as IDataObject).hits as IDataObject[])
							: [];
						for (const hit of hits) {
							const startMs = Number(hit.start_ms);
							returnData.push({
								json: {
									...hit,
									...(Number.isFinite(startMs)
										? { timestamp: formatTimestamp(startMs / 1000) }
										: {}),
								},
								pairedItem: { item: i },
							});
						}
					} else if (operation === 'askLibrary') {
						const question = textParam(this.getNodeParameter('question', i));
						const body: IDataObject = { question };
						if (ids.length > 0) body.transcription_ids = ids;
						const response = await apiRequest.call(this, {
							method: 'POST',
							path: '/ask',
							body,
							itemIndex: i,
						});
						returnData.push({ json: response.body as IDataObject, pairedItem: { item: i } });
					} else {
						throw new NodeOperationError(this.getNode(), `Unknown operation: ${operation}`, {
							itemIndex: i,
						});
					}
				} else {
					throw new NodeOperationError(this.getNode(), `Unknown resource: ${resource}`, {
						itemIndex: i,
					});
				}
			} catch (error) {
				if (this.continueOnFail()) {
					returnData.push({
						json: {
							error: (error as Error).message,
							...(createState.transcriptionId !== undefined
								? { id: createState.transcriptionId }
								: {}),
							...(error instanceof NodeApiError && error.description
								? { details: error.description }
								: {}),
						},
						pairedItem: { item: i },
					});
					continue;
				}
				if (error instanceof NodeApiError) {
					throw new NodeApiError(this.getNode(), error as unknown as JsonObject, { itemIndex: i });
				}
				throw new NodeOperationError(this.getNode(), error as Error, { itemIndex: i });
			}
		}

		return [returnData];
	}
}
