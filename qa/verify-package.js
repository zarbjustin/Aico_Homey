'use strict';

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const build = path.join(root, '.homeybuild');
const exists = (relative) => fs.existsSync(path.join(build, relative));
const read = (relative) => JSON.parse(fs.readFileSync(path.join(build, relative), 'utf8'));
const sha256 = (value) => createHash('sha256').update(value).digest('hex');

function packageContents(directory, prefix = '', entries = []) {
  for (const item of fs.readdirSync(directory, { withFileTypes: true })) {
    const local = path.join(directory, item.name);
    const relative = prefix + item.name;
    if (item.isDirectory()) {
      packageContents(local, relative + '/', entries);
    } else if (item.isSymbolicLink()) {
      entries.push([relative, 'link', sha256(fs.readlinkSync(local))]);
    } else {
      assert.ok(item.isFile(), 'Unexpected entry in Homey build: ' + relative);
      entries.push([relative, 'file', sha256(fs.readFileSync(local))]);
    }
  }
  return entries;
}

assert.ok(exists('app.json'), 'Build the app with the Homey CLI before checking the package.');
const manifest = read('app.json');
const packageJson = read('package.json');
const lock = read('package-lock.json');
assert.deepEqual(manifest, require('../app.json'), 'The package manifest must match the generated app manifest.');
assert.equal(manifest.version, packageJson.version);
assert.equal(lock.version, packageJson.version);
assert.equal(manifest.id, packageJson.name);
assert.deepEqual(manifest.platforms, ['local']);
assert.ok(Object.values(manifest.api).every(({ public: isPublic }) => isPublic === false));

const dependencies = Object.entries(lock.packages).filter(([relative, entry]) => relative && !entry.dev && !entry.optional);
for (const [relative, entry] of dependencies) {
  assert.ok(exists(relative + '/package.json'), 'Missing production dependency ' + relative);
  assert.equal(read(relative + '/package.json').version, entry.version, 'Locked dependency mismatch for ' + relative);
}
for (const [relative, entry] of Object.entries(lock.packages)) {
  if (entry.dev) assert.equal(exists(relative), false, 'Development dependency must stay out of the package: ' + relative);
}
for (const file of ['qa', 'test', 'docs', '.git', '.env', 'env.json', 'private', 'diagnostics']) {
  assert.equal(exists(file), false, 'Development or private files must stay out of the package: ' + file);
}

const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
function verifyImage(relative, width, height, source = relative) {
  const data = fs.readFileSync(path.join(build, relative));
  assert.ok(data.subarray(0, png.length).equals(png), 'Expected PNG at ' + relative);
  assert.equal(data.toString('ascii', 12, 16), 'IHDR', relative);
  assert.equal(data.readUInt32BE(16), width, relative + ' width');
  assert.equal(data.readUInt32BE(20), height, relative + ' height');
  assert.ok(data.equals(fs.readFileSync(path.join(root, source))), 'Stale packaged image ' + relative);
  return sha256(data);
}

// Homey validates dimensions but cannot tell a product photo from an illustration.
const rejected = new Set([
  'a052b11857485091f08c3d72adc64d9fb9009dfd3dbf97a28a89868e6f5cafdb',
  'a5c5812543b5c857258fe8a787edbd6f6556171e982450756e8f4604b902a4ed',
  'db892a4a9b2653e8c99cd7c12b3e6932834e2956944492e2eea2976c94fd2c40',
  '7bc6e5b806a65258bd65bfee61a368778a32144a5bc04894555a451389a5d35d',
  '000340cc28c1d2692b200b923bb798313c945b2afb23abc5cbb362d692fa0943',
  '263ba01f760e5dc59e5dc3711661f0aa82057ee648233adca304a1c342689c40',
]);
const illustrations = [];
const driver = manifest.drivers.find(({ id }) => id === 'homelink-device');
for (const [folder, images, sizes] of [
  ['assets/images', manifest.images, [[250, 175], [500, 350], [1000, 700]]],
  ['drivers/homelink-device/assets/images', driver.images, [[75, 75], [500, 500], [1000, 1000]]],
]) {
  for (const [index, name] of ['small', 'large', 'xlarge'].entries()) {
    const relative = folder + '/' + name + '.png';
    assert.equal(images[name], '/' + relative);
    if (rejected.has(verifyImage(relative, ...sizes[index]))) illustrations.push(relative);
  }
}
if (illustrations.length) {
  console.warn('Store submission blocked. Replace ' + illustrations.length + ' rejected illustration exports with cleared photographs.');
  if (process.argv.includes('--submission')) process.exitCode = 1;
}

for (const widget of ['overview', 'service']) {
  assert.ok(manifest.widgets[widget], 'Missing widget manifest for ' + widget);
  const folder = 'widgets/' + widget + '/';
  assert.ok(exists(folder + 'public/index.html'));
  for (const theme of ['light', 'dark']) {
    const preview = 'preview-' + theme + '.png';
    verifyImage(folder + '__assets__/' + preview, 1024, 1024, folder + preview);
  }
}

console.log('Homey package ' + manifest.version + ' verified with ' + dependencies.length + ' locked production dependencies and both widgets.');

const entries = packageContents(build);
entries.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
const fingerprint = sha256(JSON.stringify(entries));
console.log('Build staging content SHA-256 ' + fingerprint);

if (process.env.GITHUB_STEP_SUMMARY) {
  const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, [
    '## Homey package check',
    '',
    '| Field | Value |',
    '| --- | --- |',
    '| Checked out commit | `' + commit + '` |',
    '| Homey app | `' + manifest.id + '` |',
    '| Version | ' + manifest.version + ' |',
    '| Locked production dependencies checked | ' + dependencies.length + ' |',
    '| Staged files and links | ' + entries.length + ' |',
    '| Build staging content SHA-256 | `' + fingerprint + '` |',
    '',
  ].join('\n') + '\n');
}
