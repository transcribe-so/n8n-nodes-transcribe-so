'use strict';

const NODE = {
	id: 'node-1234',
	name: 'transcribe.so',
	type: 'n8n-nodes-transcribe-so.transcribeSo',
	typeVersion: 1,
	position: [0, 0],
	parameters: {},
};

function jsonResponse(statusCode, body, headers = {}) {
	return { statusCode, body, headers };
}

function fakeHttp(handler) {
	const calls = [];
	const httpRequestWithAuthentication = async function (credentialName, options) {
		calls.push({ credentialName, options });
		return handler(options, calls.length - 1);
	};
	return { calls, httpRequestWithAuthentication };
}

function executeContext({
	params = {},
	handler,
	executionId = 'exec-1',
	items = [{ json: {} }],
	runIndex = 0,
	instanceId = 'instance-1',
	nodeParameters,
}) {
	const http = fakeHttp(handler);
	const ctx = {
		calls: http.calls,
		getNode: () => ({
			...NODE,
			parameters: nodeParameters ?? (typeof params === 'object' ? params : {}),
		}),
		getExecutionId: () => executionId,
		getInstanceId: () => instanceId,
		getWorkflowDataProxy: () => ({ $runIndex: runIndex }),
		getInputData: () => items,
		continueOnFail: () => false,
		getNodeParameter: (name, itemIndex, fallback) => {
			const value = typeof params === 'function' ? params(name, itemIndex) : params[name];
			return value === undefined ? fallback : value;
		},
		helpers: {
			httpRequestWithAuthentication: http.httpRequestWithAuthentication,
			prepareBinaryData: async (buffer, fileName, mimeType) => ({
				data: buffer.toString('base64'),
				fileName,
				mimeType,
			}),
		},
	};
	return ctx;
}

function pollContext({ mode = 'trigger', staticData = {}, handler }) {
	const http = fakeHttp(handler);
	return {
		calls: http.calls,
		staticData,
		getNode: () => ({ ...NODE, type: 'n8n-nodes-transcribe-so.transcribeSoTrigger' }),
		getMode: () => mode,
		getWorkflowStaticData: () => staticData,
		getNodeParameter: (_name, fallback) => fallback,
		helpers: { httpRequestWithAuthentication: http.httpRequestWithAuthentication },
	};
}

function job(id, completedAt, status = 'completed') {
	return {
		id,
		status,
		title: `Episode ${id}`,
		created_at: '2026-12-01T00:00:00.000Z',
		processing_completed_at: completedAt,
	};
}

module.exports = { NODE, jsonResponse, fakeHttp, executeContext, pollContext, job };
