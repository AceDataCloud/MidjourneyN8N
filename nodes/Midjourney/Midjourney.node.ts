import { NodeConnectionTypes, NodeOperationError, OperationalError, UserError } from 'n8n-workflow';
import type { IDataObject, IExecuteFunctions, INodeExecutionData, INodeProperties, INodeType, INodeTypeDescription } from 'n8n-workflow';

const versions = ['8.2', '8.1', '8', '7', '6.1', '6', '5.2'];
const modes = ['fast', 'relax', 'turbo'];
const privateFields = new Set([
  'request', 'request_body', 'user_id', 'actor_user_id', 'credential_id',
  'authorization_id', 'application_id', 'api_key', 'api_token', 'token',
  'credential', 'credentials', 'access_token', 'refresh_token', 'authorization',
  'headers', 'supplier', 'supplier_id', 'provider_route', 'upstream',
  'upstream_model', 'actual_model', 'secret',
]);

const properties: INodeProperties[] = [
  {
    displayName: 'Resource', name: 'resource', type: 'options', default: 'image', noDataExpression: true,
    options: [{ name: 'Image', value: 'image' }, { name: 'Task', value: 'task' }],
  },
  {
    displayName: 'Operation', name: 'operation', type: 'options', default: 'imagine', noDataExpression: true,
    displayOptions: { show: { resource: ['image'] } },
    options: [
      { name: 'Imagine', value: 'imagine', action: 'Imagine an image', description: 'Submit one paid image generation task' },
      { name: 'Transform', value: 'transform', action: 'Transform an image', description: 'Submit a paid action on an existing image' },
    ],
  },
  {
    displayName: 'Operation', name: 'operation', type: 'options', default: 'get', noDataExpression: true,
    displayOptions: { show: { resource: ['task'] } },
    options: [
      { name: 'Get', value: 'get', action: 'Get a task', description: 'Query one existing task' },
      { name: 'Get Many', value: 'getMany', action: 'Get many tasks', description: 'Query up to 50 existing task IDs' },
    ],
  },
  {
    displayName: 'Version', name: 'version', type: 'options', default: '8.2',
    displayOptions: { show: { resource: ['image'], operation: ['imagine'] } },
    options: [
      { name: '5.2', value: '5.2' }, { name: '6', value: '6' },
      { name: '6.1', value: '6.1' }, { name: '7', value: '7' },
      { name: '8', value: '8' }, { name: '8.1', value: '8.1' }, { name: '8.2', value: '8.2' },
    ],
    description: 'Midjourney version; pricing can vary by version',
  },
  {
    displayName: 'Mode', name: 'mode', type: 'options', default: 'fast',
    displayOptions: { show: { resource: ['image'], operation: ['imagine'] } },
    options: [{ name: 'Fast', value: 'fast' }, { name: 'Relax', value: 'relax' }, { name: 'Turbo', value: 'turbo' }],
    description: 'Generation speed and price; version 8.1 does not support Turbo',
  },
  {
    displayName: 'Prompt', name: 'prompt', type: 'string', default: '', required: true,
    typeOptions: { rows: 4 }, displayOptions: { show: { resource: ['image'], operation: ['imagine'] } },
    description: 'Describe the image; prompt flags such as --ar belong inside the text',
  },
  {
    displayName: 'Options', name: 'imagineOptions', type: 'collection', default: {}, placeholder: 'Add Option',
    displayOptions: { show: { resource: ['image'], operation: ['imagine'] } },
    options: [
      { displayName: 'HD', name: 'hd', type: 'boolean', default: false,
        description: 'Whether to enable the HD option for supported versions; pricing may change' },
      { displayName: 'Moodboard', name: 'moodboard', type: 'boolean', default: false,
        description: 'Whether the prompt uses a moodboard reference; used for usage and billing' },
      { displayName: 'Quality', name: 'quality', type: 'string', default: '1',
        description: 'Quality value; version 8.1 does not support a quality parameter' },
      { displayName: 'Split Images', name: 'splitImages', type: 'boolean', default: false,
        description: 'Whether to return separate images for a generated grid' },
      { displayName: 'Style Reference', name: 'styleReference', type: 'boolean', default: false,
        description: 'Whether the prompt uses a style reference; used for usage and billing' },
      { displayName: 'Translation', name: 'translation', type: 'boolean', default: false,
        description: 'Whether to translate a non-English prompt' },
    ],
  },
  {
    displayName: 'Image ID', name: 'imageId', type: 'string', default: '', required: true,
    displayOptions: { show: { resource: ['image'], operation: ['transform'] } },
    description: 'The image_id returned by a completed Midjourney image task',
  },
  {
    displayName: 'Action', name: 'transformAction', type: 'string', default: '', required: true,
    placeholder: 'e.g. upscale1',
    displayOptions: { show: { resource: ['image'], operation: ['transform'] } },
    description: 'Use an exact value from the completed image result\'s actions list',
  },
  {
    displayName: 'Options', name: 'transformOptions', type: 'collection', default: {}, placeholder: 'Add Option',
    displayOptions: { show: { resource: ['image'], operation: ['transform'] } },
    options: [
      { displayName: 'Mask', name: 'mask', type: 'string', default: '', typeOptions: { rows: 3 },
        description: 'Mask for variation_region, as a Base64 image or a supported mask URL' },
      { displayName: 'Prompt', name: 'prompt', type: 'string', default: '', typeOptions: { rows: 3 },
        description: 'Optional instruction for an action that accepts a prompt' },
      { displayName: 'Split Images', name: 'splitImages', type: 'boolean', default: false,
        description: 'Whether to return separate images when the action creates a grid' },
      { displayName: 'Translation', name: 'translation', type: 'boolean', default: false,
        description: 'Whether to translate a non-English prompt' },
    ],
  },
  {
    displayName: 'Task ID', name: 'taskId', type: 'string', default: '', required: true,
    displayOptions: { show: { resource: ['task'], operation: ['get'] } },
    description: 'The task ID returned by Imagine or Transform',
  },
  {
    displayName: 'Task IDs', name: 'taskIds', type: 'string', default: '', required: true,
    displayOptions: { show: { resource: ['task'], operation: ['getMany'] } },
    description: 'One to 50 existing image task IDs, separated by commas or new lines',
  },
];

function object(value: unknown): IDataObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as IDataObject : {};
}

function text(value: unknown, label: string, maximum: number): string {
  if (typeof value !== 'string' || value.length > maximum)
    throw new UserError(`${label} must be at most ${maximum} characters`);
  return value.trim();
}

function requiredText(value: unknown, label: string, maximum: number): string {
  const result = text(value, label, maximum);
  if (!result) throw new UserError(`${label} is required`);
  return result;
}

function taskIds(value: unknown): string[] {
  const ids = requiredText(value, 'Task IDs', 4096).split(/[,\n]/).map(v => v.trim()).filter(Boolean);
  if (ids.length < 1 || ids.length > 50) throw new UserError('Provide one to 50 task IDs');
  return ids.map(id => requiredText(id, 'Task ID', 128));
}

function sameTaskId(left: string, right: string): boolean {
  const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
  return uuid.test(left) && uuid.test(right) ? left.toLowerCase() === right.toLowerCase() : left === right;
}

function optionsObject(value: unknown): IDataObject {
  if (value === '' || value == null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) throw new UserError('Options must be an object');
  return object(value);
}

function addBooleanOption(body: IDataObject, options: IDataObject, name: string, apiName = name): void {
  const value = options[name];
  if (value !== undefined) {
    if (typeof value !== 'boolean') throw new UserError(`${name} must be true or false`);
    body[apiName] = value;
  }
}

export function imagineBody(get: (name: string) => unknown): IDataObject {
  const version = requiredText(get('version'), 'Version', 10);
  if (!versions.includes(version)) throw new UserError('Select a supported Midjourney version');
  const mode = requiredText(get('mode'), 'Mode', 10);
  if (!modes.includes(mode)) throw new UserError('Select a supported Midjourney mode');
  if (version === '8.1' && mode === 'turbo') throw new UserError('Version 8.1 does not support Turbo mode');
  const prompt = requiredText(get('prompt'), 'Prompt', 4000);
  const options = optionsObject(get('imagineOptions'));
  if (Object.keys(options).some(key => !['hd', 'moodboard', 'quality', 'splitImages', 'styleReference', 'translation'].includes(key)))
    throw new UserError('Select supported Imagine options');
  const body: IDataObject = { version, mode, action: 'generate', prompt, async: true };
  addBooleanOption(body, options, 'hd');
  addBooleanOption(body, options, 'moodboard');
  addBooleanOption(body, options, 'splitImages', 'split_images');
  addBooleanOption(body, options, 'styleReference', 'style_reference');
  addBooleanOption(body, options, 'translation');
  if (options.quality !== undefined) {
    if (version === '8.1') throw new UserError('Version 8.1 does not support the Quality option');
    const quality = requiredText(options.quality, 'Quality', 20);
    if (!/^\d+(?:\.\d+)?$/.test(quality)) throw new UserError('Quality must be a numeric value');
    body.quality = quality;
  }
  return body;
}

export function transformBody(get: (name: string) => unknown): IDataObject {
  const imageId = requiredText(get('imageId'), 'Image ID', 128);
  const action = requiredText(get('transformAction'), 'Action', 80);
  if (action.toLowerCase() === 'generate') throw new UserError('Use Imagine to create a new image');
  const options = optionsObject(get('transformOptions'));
  if (Object.keys(options).some(key => !['mask', 'prompt', 'splitImages', 'translation'].includes(key)))
    throw new UserError('Select supported Transform options');
  const body: IDataObject = { action, image_id: imageId, async: true };
  if (options.prompt !== undefined) {
    const prompt = text(options.prompt, 'Prompt', 4000);
    if (prompt) body.prompt = prompt;
  }
  if (options.mask !== undefined) {
    if (typeof options.mask !== 'string' || !options.mask.trim()) throw new UserError('Mask must be nonempty');
    body.mask = options.mask.trim();
  }
  if (action === 'variation_region' && !body.mask) throw new UserError('variation_region requires a mask');
  addBooleanOption(body, options, 'splitImages', 'split_images');
  addBooleanOption(body, options, 'translation');
  return body;
}

function publicData(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(publicData);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value)
    .filter(([key]) => !privateFields.has(key.toLowerCase())
      && !/(^internal(?:_|$)|supplier|upstream|(?:^|_)secret(?:_|$))/i.test(key))
    .map(([key, item]) => [key, publicData(item)]));
}

function imageUrls(value: unknown): string[] {
  const found: string[] = [];
  function walk(node: unknown): void {
    if (Array.isArray(node)) { node.forEach(walk); return; }
    if (!node || typeof node !== 'object') return;
    for (const [key, item] of Object.entries(node)) {
      if ((key === 'image_url' || key === 'raw_image_url') && typeof item === 'string' && item.startsWith('https://'))
        found.push(item);
      else if (key === 'sub_image_urls' && Array.isArray(item))
        found.push(...item.filter((url): url is string => typeof url === 'string' && url.startsWith('https://')));
      else if (item && typeof item === 'object') walk(item);
    }
  }
  walk(value);
  return [...new Set(found)];
}

export function taskResult(record: IDataObject): IDataObject {
  const response = object(record.response);
  const data = publicData(response.data ?? record.data ?? response);
  const items = Array.isArray(data) ? data : [data];
  const states = [record.state, record.status, response.state, response.status,
    ...items.flatMap(item => [object(item).state, object(item).status])]
    .filter((state): state is string => typeof state === 'string' && state.length > 0)
    .map(state => state.toLowerCase());
  const active = states.some(state => ['pending', 'queued', 'running', 'processing', 'in_progress', 'submitted'].includes(state));
  const error = response.error ?? record.error;
  const hasError = error !== null && typeof error === 'object' ? Object.keys(error).length > 0 : Boolean(error);
  const finishedAt = typeof record.finished_at === 'number' && Number.isFinite(record.finished_at);
  const failed = hasError || states.some(state => ['failed', 'error', 'cancelled', 'canceled', 'rejected'].includes(state))
    || (finishedAt && (response.success === false || record.success === false));
  const successSignal = response.success === true || record.success === true
    || states.some(state => ['succeeded', 'success', 'completed', 'complete', 'succeed', 'finished'].includes(state));
  const urls = imageUrls([data, publicData(response)]);
  const terminal = finishedAt && !failed && !active && successSignal;
  const missingImage = terminal && urls.length === 0;
  const complete = terminal && !missingImage;
  return {
    taskId: record.id ?? record.task_id ?? '',
    status: failed || missingImage ? 'failed' : complete ? 'succeeded' : 'processing',
    finished: failed || missingImage || complete,
    successful: failed || missingImage ? false : complete ? true : null,
    imageUrls: complete ? urls : [],
    data: complete ? data as IDataObject | IDataObject[] | null : null,
    error: missingImage ? { code: 'missing_image', message: 'The completed task did not return an image URL.' }
      : failed ? { code: 'task_failed', message: 'The task failed; inspect its task or trace ID.' } : null,
    traceId: record.trace_id ?? response.trace_id ?? null,
    cost: publicData(response.cost ?? null) as IDataObject | null,
  };
}

function requestFailure(error: unknown): OperationalError {
  const value = error && typeof error === 'object' ? error as {
    httpCode?: unknown; statusCode?: unknown; response?: { statusCode?: unknown; status?: unknown };
  } : {};
  const code = String(value.httpCode ?? value.statusCode ?? value.response?.statusCode ?? value.response?.status ?? '');
  const status = /^\d{3}$/.test(code) ? code : '';
  return new OperationalError(status
    ? `Ace Data Cloud returned HTTP ${status}. Check the original task or request history before retrying.`
    : 'The Midjourney request did not complete. Check task or request history before retrying; generation may have been charged.');
}

async function request(context: IExecuteFunctions, endpoint: string, body: IDataObject): Promise<IDataObject> {
  let result: unknown;
  try {
    result = await context.helpers.httpRequestWithAuthentication.call(context, 'aceDataMidjourneyApi', {
      method: 'POST', url: `https://api.acedata.cloud${endpoint}`, body,
      json: true, disableFollowRedirect: true, timeout: 60000,
    });
  } catch (error) { throw requestFailure(error); }
  if (!result || typeof result !== 'object' || Array.isArray(result))
    throw new OperationalError('The service returned an unexpected response');
  const value = object(result);
  if (value.success === false || value.error)
    throw new OperationalError('The service rejected the request. Inspect its task or trace ID.');
  return value;
}

export class Midjourney implements INodeType {
  description: INodeTypeDescription = {
    displayName: 'Midjourney', name: 'midjourney',
    icon: { light: 'file:icon.png', dark: 'file:icon.dark.png' },
    group: ['transform'], version: 1,
    subtitle: '={{$parameter["operation"] + ": " + $parameter["resource"]}}',
    description: 'Create or transform a Midjourney image and retrieve the same task until it finishes',
    defaults: { name: 'Midjourney' },
    inputs: [NodeConnectionTypes.Main], outputs: [NodeConnectionTypes.Main],
    usableAsTool: true, credentials: [{ name: 'aceDataMidjourneyApi', required: true }], properties,
  };

  async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
    const output: INodeExecutionData[] = [];
    for (let index = 0; index < this.getInputData().length; index++) {
      try {
        let hasToken = false;
        try {
          const credentials = await this.getCredentials('aceDataMidjourneyApi');
          hasToken = typeof credentials.apiToken === 'string' && Boolean(credentials.apiToken.trim());
        } catch { /* n8n did not provide a credential. */ }
        if (!hasToken)
          throw new NodeOperationError(this.getNode(), 'A Midjourney credential is required.');

        const resource = this.getNodeParameter('resource', index) as string;
        const operation = this.getNodeParameter('operation', index) as string;
        if (resource === 'task') {
          let requestedIds: string[];
          let body: IDataObject;
          if (operation === 'get') {
            requestedIds = [requiredText(this.getNodeParameter('taskId', index), 'Task ID', 128)];
            body = { action: 'retrieve', id: requestedIds[0] };
          } else if (operation === 'getMany') {
            requestedIds = taskIds(this.getNodeParameter('taskIds', index));
            body = { action: 'retrieve_batch', ids: requestedIds, limit: requestedIds.length };
          } else throw new UserError('Select a supported task operation');
          const result = await request(this, '/midjourney/tasks', body);
          const records = operation === 'getMany' ? result.items : [result];
          if (!Array.isArray(records)) throw new OperationalError('The service returned an unexpected task list');
          const seen: string[] = [];
          const validated: INodeExecutionData[] = [];
          for (const item of records) {
            const record = object(item);
            const id = record.id ?? record.task_id;
            if (typeof id !== 'string' || !id.trim()) throw new OperationalError('The task was not found');
            const response = object(record.response);
            const responseIds = [response.task_id, object(response.data).task_id].filter(value => value != null);
            if (!requestedIds.some(requested => sameTaskId(requested, id))
              || responseIds.some(value => typeof value !== 'string' || !sameTaskId(id, value)))
              throw new OperationalError('The service returned a different task ID');
            if (seen.some(previous => sameTaskId(previous, id))) throw new OperationalError('The service returned a duplicate task');
            seen.push(id);
            validated.push({ json: taskResult(record), pairedItem: { item: index } });
          }
          output.push(...validated);
          continue;
        }
        if (resource !== 'image' || !['imagine', 'transform'].includes(operation))
          throw new UserError('Select a supported Midjourney operation');
        const get = (name: string): unknown => this.getNodeParameter(name, index, '');
        const body = operation === 'imagine' ? imagineBody(get) : transformBody(get);
        const result = await request(this, '/midjourney/imagine', body);
        const taskId = result.task_id ?? object(result.task).id;
        if (typeof taskId !== 'string' || !taskId)
          throw new OperationalError('The service did not return a task ID; inspect request history before retrying');
        output.push({
          json: { taskId, status: 'submitted', finished: false, successful: null, traceId: result.trace_id ?? null },
          pairedItem: { item: index },
        });
      } catch (error) {
        if (!this.continueOnFail())
          throw new NodeOperationError(this.getNode(), error as Error, { itemIndex: index });
        output.push({ json: { error: (error as Error).message }, pairedItem: { item: index } });
      }
    }
    return [output];
  }
}
