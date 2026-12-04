import type {
	IAuthenticateGeneric,
	Icon,
	ICredentialTestRequest,
	ICredentialType,
	INodeProperties,
} from 'n8n-workflow';

export class TranscribeSoApi implements ICredentialType {
	name = 'transcribeSoApi';

	displayName = 'transcribe.so API';

	icon: Icon = {
		light: 'file:../icons/transcribeso.light.svg',
		dark: 'file:../icons/transcribeso.dark.svg',
	};

	documentationUrl =
		'https://github.com/transcribe-so/n8n-nodes-transcribe-so?tab=readme-ov-file#credentials';

	properties: INodeProperties[] = [
		{
			displayName: 'API Key',
			name: 'apiKey',
			type: 'string',
			typeOptions: { password: true },
			required: true,
			default: '',
			description:
				'Create a key at https://transcribe.so/settings/api-keys. A key with a monthly spend cap is recommended for automations. A read-only key can get, list and search but cannot start or delete transcriptions.',
		},
	];

	authenticate: IAuthenticateGeneric = {
		type: 'generic',
		properties: {
			headers: {
				Authorization: '=Bearer {{$credentials.apiKey}}',
			},
		},
	};

	test: ICredentialTestRequest = {
		request: {
			baseURL: 'https://transcribe.so/api/v1',
			url: '/me',
			method: 'GET',
		},
	};
}
