'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { HomeLinkClient, IncompleteInventoryError, readCredentials } = require('../lib/homelink-client');

const credentials = { clientId: 'test & id', clientSecret: 'test + = secret' };
const token = { accessToken: 'synthetic-token' };
const inventory = { page: 1, totalPages: 1, results: [{ model: 'Ei3030', serialNumber: 'SYNTHETIC-01' }] };

function clientFor(responses, now) {
  const calls = [];
  const fetch = async (url, options) => {
    calls.push({ url: new URL(url), options });
    const next = responses.shift();
    if (!next) throw new Error('Unexpected request');
    return Response.json(next.body, { status: next.status ?? 200, headers: next.headers });
  };
  return { calls, client: new HomeLinkClient(credentials, { fetch, now }) };
}

test('requires both credentials and trims paste whitespace', () => {
  assert.equal(readCredentials({ clientId: 'id', clientSecret: '  ' }), null);
  assert.equal(readCredentials({ clientId: 7, clientSecret: 'secret' }), null);
  assert.deepEqual(readCredentials({ clientId: ' id ', clientSecret: ' secret ' }), {
    clientId: 'id', clientSecret: 'secret',
  });
});

test('authenticates, coalesces concurrent reads and keeps a short cache', async () => {
  let now = 100_000;
  const { client, calls } = clientFor([{ body: token }, { body: inventory }, { body: inventory }], () => now);
  const [first, second] = await Promise.all([client.getInventory(), client.getInventory()]);
  assert.equal(first, second);
  assert.deepEqual(first, { rows: inventory.results, fetchedAt: now });
  assert.equal(calls[0].url.origin, 'https://auth.live.homelync.io');
  assert.equal(calls[0].url.pathname, '/oauth2');
  assert.equal(calls[0].url.searchParams.get('client'), credentials.clientId);
  assert.equal(calls[0].url.searchParams.get('secret'), credentials.clientSecret);
  assert.equal(calls[0].options.redirect, 'error');
  assert.equal(calls[1].url.href, 'https://frontier.live.homelync.io/v1/device');
  assert.equal(calls[1].options.headers.Authorization, 'Bearer synthetic-token');

  now += 19_999;
  assert.equal(await client.getInventory(), first);
  assert.equal(calls.length, 2);
  now += 1;
  assert.equal((await client.getInventory()).fetchedAt, now);
  assert.equal(calls.length, 3);
});

test('renews the bearer token and retries inventory once after 401', async () => {
  const { client, calls } = clientFor([
    { body: token }, { body: {}, status: 401 },
    { body: { accessToken: 'synthetic-renewed' } }, { body: inventory },
  ]);
  assert.deepEqual((await client.getInventory()).rows, inventory.results);
  assert.equal(calls.length, 4);
  assert.equal(calls[3].options.headers.Authorization, 'Bearer synthetic-renewed');
});

test('stops after a second 401 and keeps upstream text out of errors', async () => {
  const { client, calls } = clientFor([
    { body: token }, { body: {}, status: 401 },
    { body: token }, { body: { detail: 'sensitive example' }, status: 401 },
  ]);
  await assert.rejects(client.getInventory(), { message: 'HomeLINK denied access. Check the Web API credentials and scope.' });
  assert.equal(calls.length, 4);
});

test('does not use a prior good snapshot after a failed refresh', async () => {
  let now = 100_000;
  const { client } = clientFor([
    { body: token }, { body: inventory }, { body: {}, status: 503 }, { body: inventory },
  ], () => now);
  await client.getInventory();
  now += 60_000;
  await assert.rejects(client.getInventory(), /unsuccessful response/);
  assert.equal((await client.getInventory()).fetchedAt, now);
});

test('honours a HomeLINK retry delay without issuing extra calls', async () => {
  let now = 0;
  const { client, calls } = clientFor([
    { body: token }, { body: {}, status: 429, headers: { 'retry-after': '120' } }, { body: inventory },
  ], () => now);
  await assert.rejects(client.getInventory(), /rate limited/);
  now = 119_999;
  await assert.rejects(client.getInventory(), /rate limited/);
  assert.equal(calls.length, 2);
  now = 120_000;
  assert.equal((await client.getInventory()).fetchedAt, now);
});

test('rejects incomplete or malformed inventory envelopes', async () => {
  for (const [body, reason] of [
    [{ ...inventory, totalPages: 2 }, /multiple pages/],
    [{ ...inventory, page: 2 }, /unexpected inventory page/],
    [{ results: null }, /invalid device list/],
  ]) {
    const { client } = clientFor([{ body: token }, { body }]);
    await assert.rejects(client.getInventory(), reason);
  }
});

test('validates optional paging metadata and never substitutes a prior good snapshot for an incomplete list', async () => {
  const complete = { ...inventory, count: 1, limit: 50 };
  for (const metadata of [
    { count: 2 }, { count: 0 }, { count: '1' }, { limit: 0 }, { limit: '50' }, { totalPages: 0 }, { totalPages: '1' },
  ]) {
    const { client, calls } = clientFor([
      { body: token }, { body: complete }, { body: { ...complete, ...metadata } },
      { body: { count: 0, limit: 50, page: 1, totalPages: 0, results: [] } },
    ]);
    await client.getInventory();
    await assert.rejects(client.getInventory({ refresh: true }), IncompleteInventoryError);
    assert.deepEqual((await client.getInventory()).rows, []);
    assert.equal(calls.length, 4);
    client.close();
  }
});

test('cancels in-flight work when the credentials change', async () => {
  let signal;
  const client = new HomeLinkClient(credentials, {
    fetch: async (url, options) => {
      signal = options.signal;
      return new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => reject(new Error(String(url))), { once: true });
      });
    },
  });
  const pending = client.getInventory();
  await Promise.resolve();
  client.close();
  assert.equal(signal.aborted, true);
  await assert.rejects(pending, { message: 'HomeLINK could not be reached.' });
  await assert.rejects(client.getInventory(), /credentials changed/);
});

test('shares one bearer token and one fresh alert snapshot per property', async () => {
  let now = 0;
  const empty = { count: 0, results: [] };
  const { client, calls } = clientFor([
    { body: token }, { body: inventory }, { body: empty }, { body: empty }, { body: empty },
  ], () => now);
  const [, first, second, other] = await Promise.all([
    client.getInventory(),
    client.getPropertyMaintenance('SYNTHETIC-A'),
    client.getPropertyMaintenance('SYNTHETIC-A'),
    client.getPropertyMaintenance('SYNTHETIC-B'),
  ]);
  assert.equal(first, second);
  assert.notEqual(first, other);
  assert.equal(first.activeByDevice.size, 0);
  assert.deepEqual(calls.map(({ url }) => url.pathname), [
    '/oauth2', '/v1/device', '/v1/property/SYNTHETIC-A/alerts', '/v1/property/SYNTHETIC-B/alerts',
  ]);
  now = 299_999;
  assert.equal(await client.getPropertyMaintenance('SYNTHETIC-A'), first);
  now = 300_000;
  assert.equal((await client.getPropertyMaintenance('SYNTHETIC-A')).fetchedAt, now);
  assert.equal(calls.length, 5);
});

test('rejects unsafe property references and partial alert replies', async () => {
  const { client, calls } = clientFor([
    { body: token },
    { body: { count: 1, results: [] } },
    { body: { totalPages: 2, results: [] } },
    { body: { count: 0, results: [] } },
  ]);
  for (const bad of ['..', '../device', 'https://example.com', 'x%2Fy']) {
    await assert.rejects(client.getPropertyMaintenance(bad), /invalid property reference/);
  }
  assert.equal(calls.length, 0);
  await assert.rejects(client.getPropertyMaintenance('SYNTHETIC-A'), /incomplete property alert/);
  await assert.rejects(client.getPropertyMaintenance('SYNTHETIC-A'), /incomplete property alert/);
  assert.equal((await client.getPropertyMaintenance('SYNTHETIC-A')).activeByDevice.size, 0);
});

test('renews only once when inventory and property requests both reject the same token', async () => {
  const calls = [];
  let authCount = 0;
  const fetch = async (url, options) => {
    calls.push(new URL(url).pathname);
    if (calls.at(-1) === '/oauth2') return Response.json({ accessToken: String(++authCount) });
    if (options.headers.Authorization === 'Bearer 1') return Response.json({}, { status: 401 });
    return Response.json({ results: [] });
  };
  const client = new HomeLinkClient(credentials, { fetch });
  await Promise.all([client.getInventory(), client.getPropertyMaintenance('SYNTHETIC-A')]);
  assert.equal(authCount, 2);
  assert.equal(calls.length, 6);
});

test('quarantines inconsistent alarm data without erasing validated maintenance state', async () => {
  const reference = 'SYNTHETIC-HOME';
  const base = {
    type: 'DEVICE', status: 'ACTIVE', serialNumber: 'SYNTHETIC-ALARM', propertyReference: reference,
    _rel: { device: 'device/SYNTHETIC-ALARM', property: 'property/' + reference },
  };
  const { client } = clientFor([{ body: token }, { body: { count: 2, results: [
    { ...base, id: 'maintenance', category: 'MAINTENANCE', eventType: 'MAINS_ABSENT' },
    { ...base, id: 'invalid-alarm', category: 'ALARM', eventType: 'CO_ALARM', eventTypeId: 'FIRE_ALARM' },
  ] } }]);
  const snapshot = await client.getPropertyMaintenance(reference);
  assert.equal(snapshot.activeByDevice.size, 1);
  assert.equal(snapshot.alarmsByDevice, null);
});

test('does not reuse future inventory when the hub clock moves backwards', async () => {
  let now = 100_000;
  const { client } = clientFor([{ body: token }, { body: inventory }, { body: { results: [] } }], () => now);
  await client.getInventory();
  now -= 60_000;
  assert.deepEqual(await client.getInventory(), { fetchedAt: now, rows: [] });
});

test('contradictory alert pagination cannot produce a false clear or seed the cache', async () => {
  const row = { category: 'INSIGHT' };
  for (const metadata of [{ totalPages: 0 }, { limit: 0 }, { limit: '1' }, { limit: -1 }]) {
    const { client } = clientFor([
      { body: token }, { body: { results: [row], ...metadata } }, { body: { results: [] } },
    ]);
    await assert.rejects(client.getPropertyMaintenance('SYNTHETIC-A'), /incomplete property alert/);
    assert.equal((await client.getPropertyMaintenance('SYNTHETIC-A')).activeByDevice.size, 0);
  }
});
