'use strict';

const assert = require('node:assert/strict');
const { EventEmitter, once } = require('node:events');
const { existsSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const flowManifest = require('../drivers/homelink-device/driver.flow.compose.json');
const { FakeHomeyObject, loadAdapter } = require('../qa/load-homey-adapter');
const { HomeLinkMqtt, readMqttCredentials } = require('../lib/homelink-mqtt');
const { deviceId } = require('../lib/identity');

test('pairs HomeLINK hardware with the correct bundled icon and unchanged device data', async () => {
  const expected = new Map([
    ['Ei1000G', '/icons/ei1000g.svg'],
    ['Ei1020', '/icons/environment-sensor.svg'],
    ['Ei1025', '/icons/environment-sensor.svg'],
    ['Ei3014', '/icons/ei3014.svg'],
    ['Ei3016', '/icons/ei3016.svg'],
    ['Ei3018', '/icons/ei3018.svg'],
    ['Ei3028', '/icons/ei3028.svg'],
    ['Ei3030', '/icons/ei3030.svg'],
    ['Ei450', '/icons/ei450.svg'],
    ['Unknown model', '/icon.svg'],
  ]);
  const devices = new Map(Array.from(expected.keys(), (model, index) => [
    index, { id: 'test-' + index, model, name: model },
  ]));
  const Driver = loadAdapter('../drivers/homelink-device/driver', 'Driver', FakeHomeyObject);
  const driver = new Driver({ app: { discover: async () => ({ devices }) } });

  const pairs = await driver.onPairListDevices();
  assert.deepEqual(pairs, Array.from(devices.values(), ({ id, model, name }) => ({
    name,
    data: { id, model },
    icon: expected.get(model),
  })));
  const assets = path.resolve(__dirname, '../drivers/homelink-device/assets');
  for (const { icon } of pairs) {
    assert.ok(existsSync(path.join(assets, icon)), 'Missing pairing icon ' + icon);
  }
});

test('adds Ei1025 measurements through normal pairing and clears them after a failed refresh', { timeout: 5000 }, async (t) => {
  const settings = new EventEmitter();
  settings.get = (key) => key === 'homelink_web_api' ? { clientId: 'synthetic', clientSecret: 'synthetic' } : undefined;
  const homey = {
    settings, setInterval: t.mock.fn(), clearInterval: t.mock.fn(),
    clock: { getTimezone: () => 'Europe/London' },
  };
  const property = 'SYNTHETIC-ENV-HOME';
  const serial = 'SYNTHETIC-ENV-SENSOR';
  const propertyLink = 'property/' + property;
  const deviceLink = 'device/' + serial;
  let now = Date.parse('2026-11-24T12:15:00Z');
  let failReadings = false;
  t.mock.method(Date, 'now', () => now);
  t.mock.method(globalThis, 'fetch', async (url) => {
    const { pathname, searchParams } = new URL(url);
    if (pathname === '/oauth2') return Response.json({ accessToken: 'synthetic' });
    if (pathname.endsWith('/alerts')) return Response.json({ results: [] });
    if (pathname.endsWith('/readings')) {
      assert.equal(searchParams.get('date'), '2026-11-24');
      if (failReadings) return new Response(null, { status: 503 });
      return Response.json([
        ['temperature', 'celsius', 21.5], ['humidity', 'rh %', 57], ['co2', 'ppm', 810],
      ].map(([name, unit, value]) => ({
        type: 'environment-' + name + '-indoor',
        unit,
        devices: [{
          count: 1,
          serialNumber: serial,
          _rel: { device: deviceLink, property: propertyLink },
          values: [{ value, readingDate: '2026-11-24T12:00:00Z' }],
        }],
      })));
    }
    return Response.json({ results: [{
      model: 'Ei1025', modelType: 'ENVCO2SENSOR', serialNumber: serial, status: { operationalStatus: 'GOOD' },
      _rel: { property: propertyLink, readings: { co2Readings: deviceLink + '/readings/environment-co2-indoor' } },
    }] });
  });
  const App = loadAdapter('../app', 'App', FakeHomeyObject);
  const Driver = loadAdapter('../drivers/homelink-device/driver', 'Driver', FakeHomeyObject);
  const Device = loadAdapter('../drivers/homelink-device/device', 'Device', FakeHomeyObject);
  const app = new App(homey);
  homey.app = app;
  app.onInit();
  t.after(() => app.onUninit());
  const driver = new Driver(homey);
  const [pair] = await driver.onPairListDevices();
  assert.deepEqual(pair.data, { id: deviceId(serial), model: 'Ei1025' });
  const device = new Device(homey);
  device.driver = driver;
  const metrics = new Map();
  const updates = new EventEmitter();
  device.getData = () => pair.data;
  let available = false;
  device.getAvailable = () => available;
  device.setUnavailable = async () => { available = false; };
  device.setAvailable = async () => { available = true; updates.emit('available'); };
  device.hasCapability = () => false;
  device.addCapability = t.mock.fn(async () => {});
  device.getCapabilityOptions = () => ({});
  device.setCapabilityOptions = t.mock.fn(async () => {});
  device.getCapabilityValue = (id) => metrics.get(id);
  device.setCapabilityValue = async (id, value) => { metrics.set(id, value); updates.emit(id, value); };

  const paired = once(updates, 'available');
  await device.onInit();
  await paired;
  await new Promise(setImmediate);
  assert.equal(metrics.get('measure_temperature'), 21.5);
  assert.equal(metrics.get('measure_humidity'), 57);
  assert.equal(metrics.get('measure_co2'), 810);
  assert.equal(metrics.get('homelink_readings_sampled_at'), '2026-11-24T12:00:00.000Z');
  assert.equal(metrics.get('homelink_readings_sampled_at_display'), '24 Nov 12:00');
  const ids = device.addCapability.mock.calls.map((call) => call.arguments[0]);
  assert.ok(ids.includes('measure_co2'));
  assert.equal(ids.includes('alarm_co'), false);

  failReadings = true;
  now += 300_000;
  const cleared = once(updates, 'homelink_readings_sampled_at_display');
  const [poll] = homey.setInterval.mock.calls[0].arguments;
  poll();
  assert.deepEqual(await cleared, ['Unknown']);
  assert.equal(metrics.get('homelink_readings_sampled_at'), 'Unknown');
  assert.equal(metrics.get('measure_co2'), null);
  assert.equal(metrics.get('homelink_operational_status'), 'Good');
  assert.equal(available, true);
});

test('coalesces MQTT hints into REST refreshes and keeps polling after removal and rate limiting', { timeout: 5000 }, async (t) => {
  const webKey = { clientId: 'synthetic', clientSecret: 'synthetic' };
  let mqttKey = { clientId: 'synthetic', username: 'synthetic', password: 'synthetic', topicRoot: 'synthetic' };
  let broker;
  const connect = t.mock.fn(() => {
    broker = new EventEmitter();
    broker.end = t.mock.fn();
    broker.subscribe = (topics, options, callback) => callback(null, topics.map((topic) => ({ topic, qos: options.qos })));
    return broker;
  });
  class LocalMqtt extends HomeLinkMqtt {
    constructor(key, onHint) { super(key, onHint, connect); }
  }
  const App = loadAdapter('../app', 'App', FakeHomeyObject, {
    './lib/homelink-mqtt': { HomeLinkMqtt: LocalMqtt, readMqttCredentials },
  });
  const settings = new EventEmitter();
  settings.get = (key) => ({ homelink_web_api: webKey, homelink_mqtt: mqttKey })[key];
  const timers = new Map();
  const homey = {
    settings, setInterval: t.mock.fn(), clearInterval: t.mock.fn(),
    setTimeout(callback, delay) {
      const timer = Symbol();
      timers.set(timer, { callback, delay });
      return timer;
    },
    clearTimeout(timer) { timers.delete(timer); },
  };
  let now = 10_000;
  t.mock.method(Date, 'now', () => now);
  function runTimer(delay) {
    assert.equal(timers.size, 1);
    const [[id, timer]] = timers;
    assert.equal(timer.delay, delay);
    timers.delete(id);
    now += delay;
    timer.callback();
  }
  let reads = 0;
  let alerts = 0;
  let limit = false;
  const serial = 'SYNTHETIC-MQTT-DEVICE';
  t.mock.method(globalThis, 'fetch', async (url) => {
    const { pathname } = new URL(url);
    if (pathname === '/oauth2') return Response.json({ accessToken: 'synthetic' });
    if (pathname.endsWith('/alerts')) {
      alerts += 1;
      return Response.json({ results: [] });
    }
    reads += 1;
    if (limit) return new Response(null, { status: 429, headers: { 'Retry-After': '60' } });
    return Response.json({ results: [{ model: 'Ei3030', serialNumber: serial, _rel: { property: 'property/SYNTHETIC-HOME' } }] });
  });
  const app = new App(homey);
  app.onInit();
  t.after(() => app.onUninit());
  assert.deepEqual(app.getEventStatus(), { state: 'waiting' });
  assert.equal(connect.mock.callCount(), 0);

  const samples = new EventEmitter();
  const device = {
    getData: () => ({ id: deviceId(serial), model: 'Ei3030' }),
    invalidateObservations() {},
    async setUnavailable() { samples.emit('unavailable'); },
    async applyInventory(_record, _fetchedAt, maintenance) { samples.emit('sample', maintenance); },
  };
  const settle = () => new Promise(setImmediate);
  let applied = once(samples, 'sample');
  app.addDevice(device);
  await applied;
  await settle();
  assert.equal(reads, 1);
  assert.equal(alerts, 1);
  broker.emit('connect');
  assert.deepEqual(app.getEventStatus(), { state: 'listening' });
  const hint = () => broker.emit('message', 'synthetic/alert/active/anything', Buffer.from('{"eventTypeId":"CO_ALARM"}'));
  hint();
  hint();
  applied = once(samples, 'sample');
  runTimer(2000);
  assert.deepEqual((await applied)[0].alarmsByDevice, new Map());
  await settle();
  assert.equal(reads, 2);
  assert.equal(alerts, 2);

  limit = true;
  hint();
  hint();
  const unavailable = once(samples, 'unavailable');
  runTimer(30_000);
  await unavailable;
  await settle();
  assert.equal(reads, 3);
  assert.equal(alerts, 2);
  hint();
  assert.equal([...timers.values()][0].delay, 60_000);
  limit = false;

  mqttKey = undefined;
  settings.emit('unset', 'homelink_mqtt');
  assert.equal(timers.size, 0);
  assert.equal(broker.end.mock.callCount(), 1);
  assert.deepEqual(app.getEventStatus(), { state: 'disabled' });
  hint();
  assert.equal(timers.size, 0);

  now += 60_000;
  applied = once(samples, 'sample');
  const [poll] = homey.setInterval.mock.calls[0].arguments;
  poll();
  await applied;
  assert.equal(reads, 4);
  assert.equal(alerts, 3, 'recovery requires a post-outage baseline');
});

test('pairs, migrates, dispatches gated Flow cards, and recovers without replaying', { timeout: 5000 }, async (t) => {
  const settings = new EventEmitter();
  let credentials = { clientId: 'test-id', clientSecret: 'test-secret' };
  let now = 10_000;
  let alertsAvailable = true;
  let preview = false;
  let alertIds = ['initial-event'];
  let alarms = [['existing-fire', 'FIRE_ALARM']];
  settings.get = (key) => key === 'homelink_alarm_flow_preview' ? preview : credentials;
  t.mock.method(Date, 'now', () => now);
  t.mock.method(globalThis, 'fetch', async (url) => {
    const { hostname, pathname } = new URL(url);
    if (hostname === 'auth.live.homelync.io') {
      return Response.json({ accessToken: 'synthetic' });
    }
    if (pathname === '/v1/property/SYNTHETIC-HOME/alerts') {
      if (!alertsAvailable) return Response.json({}, { status: 503 });
      const shared = {
        type: 'DEVICE',
        status: 'ACTIVE',
        serialNumber: 'SYNTHETIC-ADAPTER',
        propertyReference: 'SYNTHETIC-HOME',
        _rel: { device: 'device/SYNTHETIC-ADAPTER', property: 'property/SYNTHETIC-HOME' },
      };
      const results = [
        ...alertIds.map((id) => ({ ...shared, id, category: 'PRIORITY_MAINTENANCE', eventType: 'HEAD_REMOVED' })),
        ...alarms.map(([id, eventType, eventTypeId]) => ({ ...shared, id, category: 'ALARM', eventType, eventTypeId })),
      ];
      return Response.json({ count: results.length, results });
    }
    return Response.json({ results: [{
      model: 'Ei3030',
      serialNumber: 'SYNTHETIC-ADAPTER',
      status: { operationalStatus: 'GOOD', lastTestedDate: '1969-12-31' },
      replaceDate: '1970-01-03T00:00:00Z',
      _rel: { property: 'property/SYNTHETIC-HOME' },
    }] });
  });

  const flowEvents = new EventEmitter();
  const conditionListeners = new Map();
  const homey = {
    settings,
    setInterval: t.mock.fn(),
    clearInterval: t.mock.fn(),
    clock: { getTimezone: () => 'Europe/London' },
    flow: {
      getDeviceTriggerCard: (id) => {
        const card = flowManifest.triggers.find((trigger) => trigger.id === id);
        assert.ok(card, 'Missing trigger in Homey Compose: ' + id);
        return {
          trigger: async (device, tokens) => {
            assert.deepEqual(Object.keys(tokens).sort(), card.tokens.map((token) => token.name).sort());
            flowEvents.emit(id, { device, tokens });
          },
        };
      },
      getConditionCard: (id) => {
        assert.ok(flowManifest.conditions.some((card) => card.id === id), 'Missing condition in Homey Compose: ' + id);
        return { registerRunListener: (listener) => conditionListeners.set(id, listener) };
      },
    },
  };
  const App = loadAdapter('../app', 'App', FakeHomeyObject);
  const Driver = loadAdapter('../drivers/homelink-device/driver', 'Driver', FakeHomeyObject);
  const Device = loadAdapter('../drivers/homelink-device/device', 'Device', FakeHomeyObject);
  const app = new App(homey);
  homey.app = app;
  app.onInit();
  assert.equal(app.alarmPreviewSince, null);
  t.after(() => app.onUninit());

  const driver = new Driver(homey);
  driver.onInit();
  const [pair] = await driver.onPairListDevices();
  assert.equal(pair.name, 'Ei3030');
  assert.deepEqual(Object.keys(pair.data), ['id', 'model']);
  const device = new Device(homey);
  device.driver = driver;
  device.error = t.mock.fn();
  const events = new EventEmitter();
  const capabilities = new Map();
  let available = false;
  const existingCapabilities = new Set(['homelink_maintenance_alerts']);
  device.hasCapability = (id) => existingCapabilities.has(id);
  device.addCapability = t.mock.fn(async (id) => { existingCapabilities.add(id); });
  device.getCapabilityOptions = () => ({});
  device.setCapabilityOptions = t.mock.fn(async () => {});
  device.getData = () => pair.data;
  device.getAvailable = () => available;
  device.getCapabilityValue = (id) => capabilities.get(id);
  device.setCapabilityValue = async (id, value) => { capabilities.set(id, value); events.emit(id, value); };
  device.setAvailable = async () => { available = true; events.emit('available'); };
  device.setUnavailable = async (message) => { available = false; events.emit('unavailable', message); };

  const triggers = [];
  for (const { id } of flowManifest.triggers) {
    flowEvents.on(id, (event) => triggers.push({ id, ...event }));
  }
  const updated = once(events, 'available');
  await device.onInit();
  await updated;
  assert.equal(capabilities.get('homelink_operational_status'), 'Good');
  assert.equal(capabilities.get('homelink_last_seen'), 'Unknown');
  assert.equal(capabilities.get('homelink_last_seen_display'), 'Unknown');
  assert.match(capabilities.get('homelink_retrieved_at'), /Z$/);
  assert.equal(capabilities.get('homelink_retrieved_at_display'), '1 Jan 01:00');
  assert.equal(capabilities.get('homelink_last_tested'), '1969-12-31');
  assert.equal(capabilities.get('homelink_last_tested_display'), '31 Dec 1969');
  assert.equal(capabilities.get('homelink_replace_by'), '1970-01-03T00:00:00Z');
  assert.equal(capabilities.get('homelink_replace_by_display'), '3 Jan 1970');
  assert.equal(capabilities.get('homelink_maintenance_alerts'), '1 active');
  assert.deepEqual(device.addCapability.mock.calls.map(call => call.arguments[0]), [
    'homelink_maintenance_retrieved_at',
    'homelink_last_seen_display',
    'homelink_last_tested_display',
    'homelink_replace_by_display',
    'homelink_retrieved_at_display',
    'homelink_maintenance_retrieved_at_display',
  ]);
  assert.ok(device.setCapabilityOptions.mock.calls.every(({ arguments: [id, options] }) =>
    id.endsWith('_display') && options.preventTag && options.preventInsights));
  assert.equal(device.setCapabilityOptions.mock.callCount(), 5);
  assert.equal(globalThis.fetch.mock.callCount(), 3);
  const active = conditionListeners.get('homelink_maintenance_active');
  const dataAvailable = conditionListeners.get('homelink_maintenance_data_available');
  assert.equal(await active({ device }), true);
  assert.equal(await dataAvailable({ device }), true);
  const replacementDue = conditionListeners.get('homelink_replacement_due');
  const testReminder = conditionListeners.get('homelink_test_reminder');
  assert.equal(await replacementDue({ device, days: 2 }), true);
  assert.equal(await replacementDue({ device, days: 1 }), false);
  assert.equal(await testReminder({ device, days: 1 }), true);
  assert.equal(await testReminder({ device, days: 2 }), false);
  assert.equal(triggers.length, 0);

  const [poll] = homey.setInterval.mock.calls[0].arguments;
  const reported = once(flowEvents, 'homelink_maintenance_reported');
  now += 300_000;
  alertIds = ['new-event'];
  poll();
  assert.deepEqual((await reported)[0], {
    device,
    tokens: { new_count: 1, active_count: 1, observed_at: new Date(now).toISOString() },
  });

  const cleared = once(flowEvents, 'homelink_maintenance_cleared');
  now += 300_000;
  alertIds = [];
  poll();
  assert.deepEqual((await cleared)[0], {
    device,
    tokens: { previous_count: 1, observed_at: new Date(now).toISOString() },
  });
  assert.equal(await active({ device }), false);

  const missingAlerts = once(events, 'homelink_maintenance_retrieved_at_display');
  now += 300_000;
  alertsAvailable = false;
  poll();
  assert.equal((await missingAlerts)[0], 'Unknown');
  assert.equal(capabilities.get('homelink_maintenance_retrieved_at'), 'Unknown');
  assert.equal(capabilities.get('homelink_maintenance_alerts'), 'Unknown');
  assert.equal(capabilities.get('homelink_operational_status'), 'Good');
  assert.equal(available, true);
  assert.equal(await dataAvailable({ device }), false);
  await assert.rejects(active({ device }), /maintenance data is unavailable/);

  const recovered = once(events, 'homelink_maintenance_retrieved_at_display');
  now += 60_000;
  alertsAvailable = true;
  alertIds = ['first-after-gap'];
  poll();
  await recovered;
  assert.equal(capabilities.get('homelink_maintenance_retrieved_at'), new Date(now).toISOString());
  assert.equal(await active({ device }), true);
  assert.equal(triggers.length, 2);

  now += 1;
  preview = true;
  settings.emit('set', 'homelink_alarm_flow_preview');
  await new Promise(setImmediate);
  assert.equal(app.alarmPreviewSince, now);
  assert.equal(capabilities.get('homelink_maintenance_retrieved_at'), new Date(now).toISOString());
  const seeded = once(events, 'homelink_maintenance_retrieved_at_display');
  now += 300_000;
  poll();
  await seeded;
  assert.equal(triggers.length, 2);

  const co = once(flowEvents, 'homelink_co_reported');
  now += 300_000;
  alarms = [...alarms, ['new-co', 'CO_ALARM']];
  poll();
  assert.deepEqual((await co)[0], { device, tokens: { new_count: 1, observed_at: new Date(now).toISOString() } });

  const fire = once(flowEvents, 'homelink_fire_reported');
  now += 300_000;
  alarms = [['new-fire', 'FIRE_ALARM'], ['new-co', 'CO_ALARM'], ['repeat', 'CO_ALARM'], ['repeat', 'CO_ALARM']];
  poll();
  assert.deepEqual((await fire)[0], { device, tokens: { new_count: 1, observed_at: new Date(now).toISOString() } });
  assert.deepEqual(triggers.slice(2).map(({ id }) => id), ['homelink_co_reported', 'homelink_fire_reported', 'homelink_co_reported']);

  const invalid = once(events, 'homelink_maintenance_retrieved_at_display');
  now += 300_000;
  alarms = [['invalid', 'CO_ALARM', 'FIRE_ALARM']];
  poll();
  await invalid;
  const afterInvalid = once(events, 'homelink_maintenance_retrieved_at_display');
  now += 300_000;
  alarms = [['after-invalid', 'FIRE_ALARM']];
  poll();
  await afterInvalid;
  assert.equal(triggers.length, 5);

  preview = false;
  settings.emit('unset', 'homelink_alarm_flow_preview');
  assert.equal(app.alarmPreviewSince, null);
  const afterDisable = once(events, 'homelink_maintenance_retrieved_at_display');
  now += 300_000;
  alarms = [['disabled', 'FIRE_ALARM'], ['disabled-co', 'CO_ALARM']];
  poll();
  await afterDisable;
  assert.equal(triggers.length, 5);

  const unavailable = once(events, 'unavailable');
  credentials = undefined;
  settings.emit('unset', 'homelink_web_api');
  assert.match((await unavailable)[0], /Add HomeLINK Web API credentials/);
  assert.equal(available, false);
  await assert.rejects(replacementDue({ device, days: 2 }), /recent HomeLINK inventory update/);
  await assert.rejects(testReminder({ device, days: 1 }), /recent HomeLINK inventory update/);
  await assert.rejects(driver.onPairListDevices(), /Add HomeLINK Web API credentials/);
  const { report } = await require('../api').getSupportReport({ homey });
  assert.match(report, /Web API inventory — Web API key not configured/);
  assert.match(report, /0\/1 paired devices with usable data/);
  assert.deepEqual(report.match(/Last successful read .+/g), Array(3).fill('Last successful read Unavailable'));
});

test('connection checks reject a candidate without replacing saved access', async (t) => {
  const api = require('../api');
  const manifest = require('../.homeycompose/app.json');
  const settings = new EventEmitter();
  const saved = { clientId: 'saved-id', clientSecret: 'saved-secret' };
  settings.get = (key) => key === 'homelink_web_api' ? saved : undefined;
  settings.set = t.mock.fn();
  const homey = { settings, setInterval: t.mock.fn(), clearInterval: t.mock.fn() };
  const App = loadAdapter('../app', 'App', FakeHomeyObject);
  const app = new App(homey);
  homey.app = app;
  assert.deepEqual(manifest.api.checkConnection, { method: 'POST', path: '/connection/check', public: false });
  assert.deepEqual(manifest.api.getConnectionStatus, { method: 'GET', path: '/connection', public: false });
  assert.deepEqual(manifest.api.getSupportReport, { method: 'GET', path: '/diagnostics', public: false });
  let now = 0;
  t.mock.method(Date, 'now', () => now);
  const fetch = t.mock.method(globalThis, 'fetch', async (url, options) => {
    const parsed = new URL(url);
    const clientId = parsed.searchParams.get('client');
    if (clientId === 'rate-limit') {
      return Response.json({}, { status: 429, headers: { 'Retry-After': '120' } });
    }
    if (clientId === 'bad-id') return Response.json({ error: 'SYNTHETIC-VENDOR-SECRET' }, { status: 403 });
    if (clientId) return Response.json({ accessToken: clientId });
    const model = options.headers.Authorization === 'Bearer saved-id' ? 'Ei3030' : 'Ei3028';
    return Response.json({ results: [{ model, serialNumber: 'SYNTHETIC-PRIVATE-SERIAL' }] });
  });
  app.onInit();
  t.after(() => app.onUninit());
  assert.deepEqual(app.getConnectionStatus(), { state: 'waiting' });

  const candidate = (clientId) => api.checkConnection({ homey, body: { clientId, clientSecret: 'candidate-secret' } });
  await assert.rejects(candidate('bad-id'), { message: 'HomeLINK denied access. Check the Web API credentials and scope.' });
  const check = await candidate('candidate-id');
  assert.deepEqual(check.summary.models, [{ model: 'Ei3028', count: 1, pairable: true, pairableCount: 1 }]);
  assert.doesNotMatch(JSON.stringify(check), /candidate-secret|SYNTHETIC-PRIVATE-SERIAL/);
  assert.deepEqual(app.getConnectionStatus(), { state: 'waiting' });
  const waiting = (await api.getSupportReport({ homey })).report;
  assert.match(waiting, /Web API inventory — Waiting for the first read/);
  assert.match(waiting, /No applicable devices paired/);
  assert.deepEqual(waiting.match(/Last successful read .+/g), Array(3).fill('Last successful read Unavailable'));
  assert.equal(settings.set.mock.callCount(), 0);

  await assert.rejects(candidate('rate-limit'), /rate limited/);
  const attempts = fetch.mock.callCount();
  now += 119_999;
  await assert.rejects(candidate('candidate-id'), /rate limited/);
  assert.equal(fetch.mock.callCount(), attempts);
  now += 1;
  const savedInventory = await app.discover();
  assert.deepEqual([...savedInventory.devices.values()].map((row) => row.model), ['Ei3030']);
  assert.equal((await api.getConnectionStatus({ homey })).state, 'available');
  now += 180_001;
  assert.deepEqual(app.getConnectionStatus(), { state: 'stale', fetchedAt: 120_000 });
  assert.match((await api.getSupportReport({ homey })).report, /Web API inventory — Stale/);
});

test('a saved key can show detected models before pairing without starting background polling', async (t) => {
  const settings = new EventEmitter();
  settings.get = (key) => key === 'homelink_web_api' ? { clientId: 'test', clientSecret: 'test' } : undefined;
  const homey = { settings, setInterval: t.mock.fn(), clearInterval() {} };
  const App = loadAdapter('../app', 'App', FakeHomeyObject);
  homey.app = new App(homey);
  const fetch = t.mock.method(globalThis, 'fetch', async (url) => new URL(url).pathname === '/oauth2'
    ? Response.json({ accessToken: 'synthetic' })
    : Response.json({ results: [{ serialNumber: 'SYNTHETIC-GW', model: 'Ei1000G' }] }));
  homey.app.onInit();
  t.after(() => homey.app.onUninit());
  const api = require('../api');
  const status = await api.getConnectionStatus({ homey });
  assert.equal(status.state, 'available');
  assert.equal(status.summary.pairable, 1);
  assert.ok(status.modelArtwork.Ei1000G);
  assert.equal(fetch.mock.callCount(), 2);
  await api.getConnectionStatus({ homey });
  const [poll] = homey.setInterval.mock.calls[0].arguments;
  poll();
  await new Promise(setImmediate);
  assert.equal(fetch.mock.callCount(), 2);
});
