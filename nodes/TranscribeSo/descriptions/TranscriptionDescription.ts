import type { INodeProperties } from 'n8n-workflow';

const show = (operation: string[]) => ({
	show: {
		resource: ['transcription'],
		operation,
	},
});

export const transcriptionOperations: INodeProperties[] = [
	{
		displayName: 'Operation',
		name: 'operation',
		type: 'options',
		noDataExpression: true,
		displayOptions: {
			show: {
				resource: ['transcription'],
			},
		},
		options: [
			{
				name: 'Ask',
				value: 'ask',
				description:
					'Ask a question about one completed transcription and get an answer with timestamped citations',
				action: 'Ask a question about a transcription',
			},
			{
				name: 'Create',
				value: 'create',
				description:
					'Start a transcription of a public video, podcast or audio link, optionally waiting until it finishes',
				action: 'Create a transcription',
			},
			{
				name: 'Delete',
				value: 'delete',
				description: 'Delete a transcription. This cannot be undone.',
				action: 'Delete a transcription',
			},
			{
				name: 'Get',
				value: 'get',
				description: 'Get the status and details of a transcription',
				action: 'Get a transcription',
			},
			{
				name: 'Get Many',
				value: 'getAll',
				description: 'List your transcriptions, newest first',
				action: 'Get many transcriptions',
			},
			{
				name: 'Get Subtitles',
				value: 'getSubtitles',
				description: 'Download the subtitles of a completed transcription as a file',
				action: 'Get subtitles for a transcription',
			},
			{
				name: 'Get Transcript',
				value: 'getTranscript',
				description: 'Get the full transcript text of a completed transcription',
				action: 'Get the transcript of a transcription',
			},
		],
		default: 'create',
	},
];

const transcriptionId: INodeProperties = {
	displayName: 'Transcription ID',
	name: 'transcriptionId',
	type: 'string',
	required: true,
	default: '',
	placeholder: '4821',
	description: 'The numeric ID of the transcription',
	displayOptions: show(['get', 'getTranscript', 'getSubtitles', 'ask', 'delete']),
};

export const transcriptionFields: INodeProperties[] = [
	transcriptionId,

	// ----------------------------------------------------------------
	//                        transcription:create
	// ----------------------------------------------------------------
	{
		displayName: 'Media URL',
		name: 'url',
		type: 'string',
		required: true,
		default: '',
		placeholder: 'https://example.com/episode-149.mp3',
		description: 'A public video, podcast or audio link. It must be reachable without signing in.',
		displayOptions: show(['create']),
	},
	{
		displayName: 'Wait for Completion',
		name: 'waitForCompletion',
		type: 'boolean',
		default: false,
		description:
			'Whether to keep this step running until the transcription finishes. If it is still running when the maximum wait is reached, the step returns the job as it is (status "processing") instead of failing, so you can check it again later with Get.',
		displayOptions: show(['create']),
	},
	{
		displayName: 'Maximum Wait (Seconds)',
		name: 'maxWaitSeconds',
		type: 'number',
		typeOptions: { minValue: 30, maxValue: 3600 },
		default: 600,
		description:
			'How long to wait for the transcription to finish. For long recordings, use the callback URL with a Wait node instead (see the README).',
		displayOptions: {
			show: {
				resource: ['transcription'],
				operation: ['create'],
				waitForCompletion: [true],
			},
		},
	},
	{
		displayName: 'Include Transcript Text',
		name: 'includeTranscript',
		type: 'boolean',
		default: true,
		description:
			'Whether to add the transcript as plain text (no speaker labels or timestamps, the same as Get Transcript with its defaults) when the transcription finishes in time',
		displayOptions: {
			show: {
				resource: ['transcription'],
				operation: ['create'],
				waitForCompletion: [true],
			},
		},
	},
	{
		displayName: 'Additional Fields',
		name: 'additionalFields',
		type: 'collection',
		placeholder: 'Add Field',
		default: {},
		displayOptions: show(['create']),
		options: [
			{
				displayName: 'Callback URL',
				name: 'callbackUrl',
				type: 'string',
				default: '',
				placeholder: '={{ $execution.resumeUrl }}',
				description:
					'A public URL that receives a POST when the transcription completes or fails. Use {{ $execution.resumeUrl }} with a Wait node set to resume "On Webhook Call" with HTTP method POST.',
			},
			{
				displayName: 'Client Reference',
				name: 'clientReference',
				type: 'string',
				default: '',
				description:
					'Your own ID for this job (for example a row or episode ID), 1-200 characters. It is returned on every read of the job.',
			},
			{
				displayName: 'Language',
				name: 'language',
				type: 'string',
				default: 'auto',
				placeholder: 'auto',
				description: 'Spoken language as an ISO code such as "en" or "ko", or "auto" to detect it',
			},
			{
				displayName: 'Link Type',
				name: 'source',
				type: 'options',
				default: 'external_url',
				options: [
					{
						name: 'Media Link',
						value: 'external_url',
						description: 'A direct audio or video file link, or a video page link',
					},
					{
						name: 'Podcast or Video Platform Page',
						value: 'platform_url',
						description: 'An episode or video page on a hosting platform',
					},
				],
				description: 'What kind of link the Media URL is',
			},
			{
				displayName: 'Maximum Charge (USD)',
				name: 'maxChargeUsd',
				type: 'number',
				typeOptions: { minValue: 0, numberPrecision: 2 },
				default: 1,
				description:
					"Refuse the job if it would cost more than this amount. Remove this field for no per-job limit (the key's monthly cap still applies).",
			},
		],
	},

	// ----------------------------------------------------------------
	//                        transcription:getAll
	// ----------------------------------------------------------------
	{
		displayName: 'Return All',
		name: 'returnAll',
		type: 'boolean',
		default: false,
		description: 'Whether to return all results or only up to a given limit',
		displayOptions: show(['getAll']),
	},
	{
		displayName: 'Limit',
		name: 'limit',
		type: 'number',
		typeOptions: { minValue: 1 },
		default: 50,
		description: 'Max number of results to return',
		displayOptions: {
			show: {
				resource: ['transcription'],
				operation: ['getAll'],
				returnAll: [false],
			},
		},
	},
	{
		displayName: 'Filters',
		name: 'filters',
		type: 'collection',
		placeholder: 'Add Filter',
		default: {},
		displayOptions: show(['getAll']),
		options: [
			{
				displayName: 'API Jobs Only',
				name: 'apiOnly',
				type: 'boolean',
				default: false,
				description: 'Whether to return only jobs started through the API',
			},
			{
				displayName: 'Client Reference',
				name: 'clientReference',
				type: 'string',
				default: '',
				description: 'Return only jobs created with this exact client reference',
			},
			{
				displayName: 'Status',
				name: 'status',
				type: 'multiOptions',
				default: [],
				options: [
					{ name: 'Cancelled', value: 'cancelled' },
					{ name: 'Completed', value: 'completed' },
					{ name: 'Failed', value: 'failed' },
				],
				description: 'Return only jobs in these statuses',
			},
		],
	},

	// ----------------------------------------------------------------
	//                      transcription:getTranscript
	// ----------------------------------------------------------------
	{
		displayName: 'Format',
		name: 'transcriptFormat',
		type: 'options',
		default: 'txt',
		options: [
			{
				name: 'Plain Text',
				value: 'txt',
				description: 'The transcript as text, one paragraph per speaker turn, no title',
			},
			{
				name: 'Markdown',
				value: 'md',
				description: 'Title, chapter list, then the speaker turns',
			},
		],
		displayOptions: show(['getTranscript']),
	},
	{
		displayName: 'Options',
		name: 'options',
		type: 'collection',
		placeholder: 'Add Option',
		default: {},
		displayOptions: show(['getTranscript']),
		options: [
			{
				displayName: 'Speaker Labels',
				name: 'speakerLabels',
				type: 'boolean',
				default: false,
				description: 'Whether to prefix each turn with its speaker label',
			},
			{
				displayName: 'Timestamps',
				name: 'timestamps',
				type: 'boolean',
				default: false,
				description: 'Whether to prefix each turn with its time in the recording',
			},
		],
	},

	// ----------------------------------------------------------------
	//                      transcription:getSubtitles
	// ----------------------------------------------------------------
	{
		displayName: 'Format',
		name: 'subtitleFormat',
		type: 'options',
		default: 'srt',
		options: [
			{ name: 'SRT', value: 'srt' },
			{ name: 'WebVTT', value: 'vtt' },
			{ name: 'WebVTT Karaoke (Word Timing)', value: 'vtt-karaoke' },
			{ name: 'JSON Cues', value: 'json' },
		],
		displayOptions: show(['getSubtitles']),
	},
	{
		displayName: 'Preset',
		name: 'subtitlePreset',
		type: 'options',
		default: 'youtube',
		description: 'Line length and reading speed rules for the target player',
		options: [
			{ name: 'Broadcast', value: 'broadcast' },
			{ name: 'Long-Form Video', value: 'youtube' },
			{ name: 'Podcast', value: 'podcast' },
			{ name: 'Short Vertical Video (Reels)', value: 'instagram-reels' },
			{ name: 'Short Vertical Video (Shorts)', value: 'tiktok-shorts' },
			{ name: 'Streaming (Strict)', value: 'netflix' },
		],
		displayOptions: show(['getSubtitles']),
	},
	{
		displayName: 'Put Output File in Field',
		name: 'binaryPropertyName',
		type: 'string',
		default: 'data',
		required: true,
		description: 'The name of the output binary field to put the subtitle file in',
		displayOptions: show(['getSubtitles']),
	},
	{
		displayName: 'Options',
		name: 'options',
		type: 'collection',
		placeholder: 'Add Option',
		default: {},
		displayOptions: show(['getSubtitles']),
		options: [
			{
				displayName: 'Speaker Labels',
				name: 'speakerLabels',
				type: 'boolean',
				default: false,
				description: 'Whether to prefix each cue with its speaker label',
			},
		],
	},

	// ----------------------------------------------------------------
	//                         transcription:ask
	// ----------------------------------------------------------------
	{
		displayName: 'Question',
		name: 'question',
		type: 'string',
		required: true,
		default: '',
		placeholder: 'What did the guest say about pricing?',
		description: 'The question to answer from the transcript, up to 500 characters',
		displayOptions: show(['ask']),
	},
];
