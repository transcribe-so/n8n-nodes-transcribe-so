import type {
	IDataObject,
	INodeExecutionData,
	INodeType,
	INodeTypeDescription,
	IPollFunctions,
} from 'n8n-workflow';
import { NodeConnectionTypes } from 'n8n-workflow';

import {
	decidePoll,
	pageReachesBeforeWindow,
	readPollState,
	writePollState,
} from '../shared/pollState';
import { apiRequest, completionKey, onlyCompleted, type ListPage } from '../shared/transport';

const PAGE_SIZE = 200;
const MAX_PAGES = 5;

export class TranscribeSoTrigger implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'transcribe.so Trigger',
		name: 'transcribeSoTrigger',
		icon: {
			light: 'file:../../icons/transcribeso.light.svg',
			dark: 'file:../../icons/transcribeso.dark.svg',
		},
		group: ['trigger'],
		version: [1],
		subtitle: 'New completed transcription',
		description:
			'(Beta) Starts the workflow when a transcription in your transcribe.so account completes',
		defaults: {
			name: 'transcribe.so Trigger',
		},
		polling: true,
		inputs: [],
		outputs: [NodeConnectionTypes.Main],
		credentials: [
			{
				name: 'transcribeSoApi',
				required: true,
			},
		],
		properties: [
			{
				displayName: 'Event',
				name: 'event',
				type: 'options',
				noDataExpression: true,
				options: [
					{
						name: 'Transcription Completed',
						value: 'transcriptionCompleted',
						description: 'A transcription finished successfully',
					},
				],
				default: 'transcriptionCompleted',
			},
			{
				displayName:
					'Beta. The very first check only records where to start; later checks report each newly completed transcription once. After a reactivation it resumes from where it stopped. For now it only sees a job if it is among roughly your 200 most recently created transcriptions when it completes, so very old jobs that finish late can be missed.',
				name: 'notice',
				type: 'notice',
				default: '',
			},
		],
	};

	async poll(this: IPollFunctions): Promise<INodeExecutionData[][] | null> {
		const fetchPage = async (cursor: string | undefined): Promise<ListPage<IDataObject>> => {
			const response = await apiRequest.call(this, {
				method: 'GET',
				path: '/transcriptions',
				qs: {
					status: 'completed',
					sort: 'completed_at',
					limit: PAGE_SIZE,
					...(cursor ? { cursor } : {}),
				},
			});
			return response.body as unknown as ListPage<IDataObject>;
		};

		if (this.getMode() === 'manual') {
			const first = await fetchPage(undefined);
			const completed = onlyCompleted(Array.isArray(first.data) ? first.data : []);
			if (completed.length === 0) return null;
			const latest = completed.reduce((best, item) =>
				completionKey(item) > completionKey(best) ? item : best,
			);
			return [[{ json: latest }]];
		}

		const staticData = this.getWorkflowStaticData('node');
		const previous = readPollState(staticData);

		const fetched: IDataObject[] = [];
		let cursor: string | undefined;
		for (let page = 0; page < MAX_PAGES; page++) {
			const response = await fetchPage(cursor);
			const data = Array.isArray(response.data) ? response.data : [];
			fetched.push(...data);
			const next = response.next_cursor;
			if (!previous) break;
			if (!next || data.length === 0) break;
			if (pageReachesBeforeWindow(data, previous)) break;
			cursor = next;
		}

		const decision = decidePoll(fetched, previous, Date.now());
		writePollState(staticData, decision.state);

		if (decision.emit.length === 0) return null;
		return [decision.emit.map((json) => ({ json }))];
	}
}
