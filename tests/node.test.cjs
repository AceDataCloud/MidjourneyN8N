const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { createHash } = require('node:crypto');
const { join } = require('node:path');
const { Midjourney, imagineBody, transformBody, taskResult } = require('../dist/nodes/Midjourney/Midjourney.node.js');
const { AceDataMidjourneyApi } = require('../dist/credentials/AceDataMidjourneyApi.credentials.js');

const base = { resource: 'image', operation: 'imagine', version: '8.2', mode: 'fast', prompt: 'A teal ceramic cube --ar 1:1' };
function context(parameters, responses = [], continueOnFail = false, credentials = { apiToken: 'test-token' }) {
  const calls = [];
  let next = 0;
  return {
    calls,
    getInputData: () => parameters.map(() => ({ json: {} })),
    getNode: () => ({ name: 'Midjourney', type: '@acedatacloud/n8n-nodes-midjourney.midjourney', typeVersion: 1, position: [0, 0], parameters: {} }),
    getNodeParameter: (name, index, fallback) => parameters[index][name] ?? fallback,
    getCredentials: async () => credentials,
    continueOnFail: () => continueOnFail,
    helpers: { httpRequestWithAuthentication: async (credential, options) => {
      calls.push({ credential, ...options });
      const response = responses[next++];
      if (response instanceof Error) throw response;
      return response;
    } },
  };
}
const node = new Midjourney();

test('Imagine submits one asynchronous image task with no retry', async () => {
  const ctx = context([base], [{ task_id: 'image-1', trace_id: 'trace-1', success: true }]);
  const [items] = await node.execute.call(ctx);
  assert.equal(ctx.calls.length, 1);
  assert.equal(ctx.calls[0].credential, 'aceDataMidjourneyApi');
  assert.equal(ctx.calls[0].url, 'https://api.acedata.cloud/midjourney/imagine');
  assert.equal(ctx.calls[0].method, 'POST');
  assert.equal(ctx.calls[0].disableFollowRedirect, true);
  assert.deepEqual(ctx.calls[0].body, { version: '8.2', mode: 'fast', action: 'generate', prompt: base.prompt, async: true });
  assert.deepEqual(items[0], { json: { taskId: 'image-1', status: 'submitted', finished: false, successful: null, traceId: 'trace-1' }, pairedItem: { item: 0 } });
});

test('invalid version, mode and prompt stop before a paid request', async () => {
  for (const bad of [
    { ...base, version: '9' }, { ...base, mode: 'ultra' }, { ...base, version: '8.1', mode: 'turbo' },
    { ...base, prompt: '' }, { ...base, prompt: 'x'.repeat(4001) }, { ...base, operation: 'variation' },
  ]) {
    const ctx = context([bad]);
    await assert.rejects(node.execute.call(ctx));
    assert.equal(ctx.calls.length, 0);
  }
  assert.deepEqual(imagineBody(name => base[name] ?? ''), { version: '8.2', mode: 'fast', action: 'generate', prompt: base.prompt, async: true });
});

test('Imagine sends explicit HD, quality, reference and output controls without changing defaults', () => {
  const params = { ...base, imagineOptions: { hd: true, quality: '2', moodboard: true,
    styleReference: true, splitImages: true, translation: false } };
  assert.deepEqual(imagineBody(name => params[name] ?? ''), {
    version: '8.2', mode: 'fast', action: 'generate', prompt: base.prompt, async: true,
    hd: true, quality: '2', moodboard: true, style_reference: true, split_images: true, translation: false,
  });
  for (const bad of [
    { ...params, version: '8.1', imagineOptions: { quality: '2' } },
    { ...params, imagineOptions: { hd: 'true' } },
    { ...params, imagineOptions: { quality: 'high' } },
    { ...params, imagineOptions: { unknown: true } },
  ]) assert.throws(() => imagineBody(name => bad[name] ?? ''));
});

test('Transform sends a returned action and image ID as one asynchronous request', async () => {
  const params = { resource: 'image', operation: 'transform', imageId: 'original-image', transformAction: 'upscale1' };
  const ctx = context([params], [{ task_id: 'transform-task', trace_id: 'trace-transform' }]);
  const [items] = await node.execute.call(ctx);
  assert.equal(ctx.calls.length, 1);
  assert.equal(ctx.calls[0].url, 'https://api.acedata.cloud/midjourney/imagine');
  assert.deepEqual(ctx.calls[0].body, { action: 'upscale1', image_id: 'original-image', async: true });
  assert.equal(items[0].json.taskId, 'transform-task');
  assert.equal(items[0].json.status, 'submitted');
  for (const action of ['variation2', 'reroll', 'variation_subtle', 'upscale_4x', 'zoom_out_2x', 'pan_left']) {
    const body = transformBody(name => ({ ...params, transformAction: action })[name] ?? '');
    assert.equal(body.action, action);
    assert.equal(body.image_id, 'original-image');
    assert.equal('mode' in body, false);
    assert.equal('version' in body, false);
  }
});

test('Region variation sends the supplied mask and rejects invalid requests before generation', async () => {
  const baseTransform = { resource: 'image', operation: 'transform', imageId: 'original-image', transformAction: 'variation_region' };
  const params = { ...baseTransform, transformOptions: { mask: 'fixture-base64', prompt: 'A red hat', splitImages: true } };
  assert.deepEqual(transformBody(name => params[name] ?? ''), {
    action: 'variation_region', image_id: 'original-image', async: true,
    mask: 'fixture-base64', prompt: 'A red hat', split_images: true,
  });
  for (const bad of [baseTransform, { ...baseTransform, imageId: '' },
    { ...baseTransform, transformAction: '' }, { ...baseTransform, transformAction: 'generate' },
    { ...baseTransform, transformOptions: { mask: '' } },
    { ...baseTransform, transformOptions: { mask: 'fixture', translation: 'yes' } },
    { ...baseTransform, transformOptions: { mask: 'fixture', invalid: true } }]) {
    const ctx = context([bad]);
    await assert.rejects(node.execute.call(ctx));
    assert.equal(ctx.calls.length, 0);
  }
});

test('Get queries original task and exposes only completed images', async () => {
  const task = { id: 'image-1', finished_at: 1760140800, request: { prompt: 'private' }, credential_id: 'private',
    response: { success: true, trace_id: 'trace-1', data: { image_url: 'https://example.com/preview.png', raw_image_url: 'https://example.com/full.png', image_id: '123', supplier: 'private' } } };
  const ctx = context([{ resource: 'task', operation: 'get', taskId: 'image-1' }], [task]);
  const [items] = await node.execute.call(ctx);
  assert.deepEqual(ctx.calls[0].body, { action: 'retrieve', id: 'image-1' });
  assert.equal(items[0].json.status, 'succeeded');
  assert.deepEqual(items[0].json.imageUrls, ['https://example.com/preview.png', 'https://example.com/full.png']);
  assert.equal(items[0].json.data.supplier, undefined);
});

test('documented flat Midjourney task returns image, actions and image ID', async () => {
  const ctx = context([{ resource: 'task', operation: 'get', taskId: 'image-1' }], [{
    id: 'image-1', type: 'imagine', finished_at: 1760140800,
    response: { success: true, task_id: 'image-1', image_id: 'result-image',
      image_url: 'https://example.com/grid.png', raw_image_url: 'https://example.com/full.png',
      actions: ['upscale1', 'variation1'], progress: 100 },
  }]);
  const [items] = await node.execute.call(ctx);
  assert.equal(items[0].json.status, 'succeeded');
  assert.deepEqual(items[0].json.imageUrls, ['https://example.com/grid.png', 'https://example.com/full.png']);
  assert.equal(items[0].json.data.image_id, 'result-image');
  assert.deepEqual(items[0].json.data.actions, ['upscale1', 'variation1']);
});

test('pending is not complete and failed media is hidden', () => {
  const pending = taskResult({ id: 'image-1', finished_at: null, response: { success: true, data: { progress: 60 } } });
  assert.equal(pending.status, 'processing');
  assert.equal(pending.finished, false);
  const failed = taskResult({ id: 'image-2', finished_at: 1700000000, response: { success: false, data: { image_url: 'https://example.com/bad.png' } } });
  assert.equal(failed.status, 'failed');
  assert.deepEqual(failed.imageUrls, []);
});

test('success needs a numeric finish time and a documented image, not a generic URL', () => {
  for (const finished_at of [undefined, null, '1700000000', NaN, Infinity]) {
    const result = taskResult({ id: 'x', finished_at, response: { success: true, status: 'completed', image_url: 'https://example.com/preview.png' } });
    assert.equal(result.status, 'processing');
    assert.deepEqual(result.imageUrls, []);
  }
  const missing = taskResult({ id: 'x', finished_at: 1700000000, response: { success: true, url: 'https://example.com/other' } });
  assert.equal(missing.status, 'failed');
  assert.equal(missing.error.code, 'missing_image');
  const split = taskResult({ id: 'x', finished_at: 1700000000, response: { success: true,
    sub_image_urls: ['https://example.com/1.png', 'https://example.com/2.png'] } });
  assert.equal(split.status, 'succeeded');
  assert.equal(split.imageUrls.length, 2);
});

test('single and batch queries reject wrong or duplicate task identities', async () => {
  for (const record of [
    { id: 'other', response: { task_id: 'other' } },
    { id: 'requested', response: { task_id: 'other' } },
    { id: 'requested', response: { data: { task_id: 'other' } } },
  ]) {
    const ctx = context([{ resource: 'task', operation: 'get', taskId: 'requested' }], [record]);
    await assert.rejects(node.execute.call(ctx), /different task ID/);
  }
  const duplicate = context([{ resource: 'task', operation: 'getMany', taskIds: 'one,two' }], [
    { items: [{ id: 'one' }, { id: 'one' }] },
  ]);
  await assert.rejects(node.execute.call(duplicate), /duplicate task/);
  const continued = context([{ resource: 'task', operation: 'getMany', taskIds: 'one,two' }], [
    { items: [{ id: 'one' }, { id: 'one' }] },
  ], true);
  const [continuedItems] = await node.execute.call(continued);
  assert.equal(continuedItems.length, 1);
  assert.match(continuedItems[0].json.error, /duplicate task/);
  const uuid = 'abcdef12-3456-7890-abcd-ef1234567890';
  const mixed = context([{ resource: 'task', operation: 'get', taskId: uuid.toUpperCase() }], [
    { id: uuid, response: { task_id: uuid.toUpperCase() } },
  ]);
  assert.equal((await node.execute.call(mixed))[0][0].json.taskId, uuid);
});

test('Get Many only queries existing IDs', async () => {
  const ctx = context([{ resource: 'task', operation: 'getMany', taskIds: 'image-1,image-2' }], [
    { items: [{ id: 'image-1', finished_at: null }, { id: 'image-2', finished_at: null }] },
  ]);
  const [items] = await node.execute.call(ctx);
  assert.equal(ctx.calls.length, 1);
  assert.equal(ctx.calls[0].url, 'https://api.acedata.cloud/midjourney/tasks');
  assert.deepEqual(ctx.calls[0].body, { action: 'retrieve_batch', ids: ['image-1', 'image-2'], limit: 2 });
  assert.equal(items.length, 2);
  const ids = Array.from({ length: 20 }, (_, i) => `image-${i}`);
  const many = context([{ resource: 'task', operation: 'getMany', taskIds: ids.join(',') }], [
    { items: ids.map(id => ({ id })) },
  ]);
  assert.equal((await node.execute.call(many))[0].length, 20);
  assert.equal(many.calls[0].body.limit, 20);
});

test('uncertain transport failure does not retry Imagine', async () => {
  const ctx = context([base, base], [new Error('connection lost'), { task_id: 'image-2' }], true);
  const [items] = await node.execute.call(ctx);
  assert.equal(ctx.calls.length, 2);
  assert.match(items[0].json.error, /request history/i);
  assert.equal(items[1].json.taskId, 'image-2');
});

test('credential is masked and tested on free metadata route', async () => {
  const credential = new AceDataMidjourneyApi();
  assert.equal(credential.properties[0].typeOptions.password, true);
  assert.match(credential.authenticate.properties.headers.Authorization, /Bearer/);
  assert.equal(credential.test.request.url, '/openai/models');
  const ctx = context([base], [], false, { apiToken: '' });
  await assert.rejects(node.execute.call(ctx), /credential is required/i);
  assert.equal(ctx.calls.length, 0);
});

test('node and credential use the existing Midjourney product artwork', () => {
  assert.deepEqual(node.description.icon, { light: 'file:icon.png', dark: 'file:icon.dark.png' });
  assert.equal(new AceDataMidjourneyApi().icon, 'file:../nodes/Midjourney/icon.png');
  for (const name of ['icon.png', 'icon.dark.png']) {
    const bytes = readFileSync(join(__dirname, '../dist/nodes/Midjourney', name));
    assert.equal(createHash('sha256').update(bytes).digest('hex'), '6fe0ba60d32bd4f6da7ead89c0a3d8d318261ad08e02a619bd87a91d2218cb92');
  }
});
