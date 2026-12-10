import type { INodeProperties } from 'n8n-workflow';

export const libraryOperations: INodeProperties[] = [
	{
		displayName: 'Operation',
		name: 'operation',
		type: 'options',
		noDataExpression: true,
		displayOptions: {
			show: {
				resource: ['library'],
			},
		},
		options: [
			{
				name: 'Ask',
				value: 'askLibrary',
				description:
					'Ask a question across all your transcriptions, or a chosen set, and get an answer with citations',
				action: 'Ask a question across the library',
			},
			{
				name: 'Find Quote',
				value: 'findQuote',
				description:
					'Find who said a phrase and exactly when, across all your completed transcriptions',
				action: 'Find a quote in the library',
			},
		],
		default: 'findQuote',
	},
];

export const libraryFields: INodeProperties[] = [
	{
		displayName: 'Search Text',
		name: 'query',
		type: 'string',
		required: true,
		default: '',
		placeholder: 'usage-based pricing',
		description: 'Words to find, matched as a case-insensitive phrase. At least 2 characters.',
		displayOptions: {
			show: {
				resource: ['library'],
				operation: ['findQuote'],
			},
		},
	},
	{
		displayName: 'Limit',
		name: 'limit',
		type: 'number',
		typeOptions: { minValue: 1, maxValue: 100 },
		default: 50,
		description: 'Max number of results to return',
		displayOptions: {
			show: {
				resource: ['library'],
				operation: ['findQuote'],
			},
		},
	},
	{
		displayName: 'Question',
		name: 'question',
		type: 'string',
		required: true,
		default: '',
		placeholder: 'What pricing objections came up across my interviews?',
		description: 'The question to answer from your transcriptions, up to 500 characters',
		displayOptions: {
			show: {
				resource: ['library'],
				operation: ['askLibrary'],
			},
		},
	},
	{
		displayName: 'Options',
		name: 'options',
		type: 'collection',
		placeholder: 'Add Option',
		default: {},
		displayOptions: {
			show: {
				resource: ['library'],
				operation: ['findQuote', 'askLibrary'],
			},
		},
		options: [
			{
				displayName: 'Transcription IDs',
				name: 'transcriptionIds',
				type: 'string',
				default: '',
				placeholder: '4821,4822',
				description:
					'Comma-separated transcription IDs (up to 50) to limit the search to. Also accepts an expression that returns a number or an array of IDs. Leave out to use the whole library.',
			},
		],
	},
];
