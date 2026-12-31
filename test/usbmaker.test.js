const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const usb = require('../src/core/usbmaker');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'pm-usb-'));
const zip = Buffer.alloc(1000, 3);
const good = crypto.createHash('sha256').update(zip).digest('hex');
const release = [{ tag_name: 'usb-1.0.9', assets: [{ name: 'PortalMonitorUSB.zip', size: zip.length, browser_download_url: 'zip' }, { name: 'PortalMonitorUSB.zip.sha256', browser_download_url: 'sum' }] }];
const fetcher = (sum) => async (url) => (url.includes('/releases') ? new Response(JSON.stringify(release)) : new Response(url === 'sum' ? `${sum}  x` : zip));

test('only writable drives are offered and small ones are marked', () => {
  const list = usb.drives(JSON.stringify([{ number: 1, id: 'a', name: 'Big', size: 16e9, letters: 'E', readOnly: false }, { number: 2, id: 'b', name: 'Locked', size: 16e9, readOnly: true }, { number: 3, id: 'c', name: '', size: 1e9, letters: [] }]));
  assert.deepStrictEqual(list.map((d) => [d.name, d.small, d.letters]), [['Big', false, ['E']], ['USB drive 3', true, []]]);
  assert.deepStrictEqual(usb.drives(''), []);
});

test('a download whose fingerprint does not match is thrown away', async () => {
  const dir = tmp();
  const found = await usb.latest(fetcher(good));
  assert.strictEqual(found.version, '1.0.9');
  await assert.rejects(usb.download(fetcher('0'.repeat(64)), found, dir), /failed its check/);
  assert.deepStrictEqual(fs.readdirSync(dir), []);
  assert.strictEqual((await usb.download(fetcher(good), found, dir)).sum, good);
});

test('the admin script checks the drive again and takes only clean values', () => {
  const script = usb.writeScript({ number: 2, id: "it's", size: 16e9, file: 'C:\\x.zip', sum: good });
  assert.ok(script.includes("-ne 'it''s'") && script.includes("$d.BusType -ne 'USB'") && script.includes('$d.IsBoot'));
  assert.ok(script.indexOf('exit 2') < script.indexOf('Clear-Disk') && script.indexOf('exit 3') < script.indexOf('Clear-Disk'));
  assert.ok(script.indexOf("$ErrorActionPreference='Stop'") < script.indexOf('Get-Disk'), 'a failed check would be carried past');
  assert.throws(() => usb.writeScript({ number: '2; Clear-Disk 0', id: 'a', size: 1, file: 'x', sum: good }));
});

test('a stick is only made when the drive is still there and its name was typed', async () => {
  let ran = 0;
  const maker = usb.createMaker({ dir: tmp(), fetch: fetcher(good), elevated: async () => { ran++; throw Object.assign(new Error('Windows did not allow it'), { cause: 'exit 4: ' }); },
    ask: async () => JSON.stringify([{ number: 2, id: 'a', name: 'Stick', size: 16e9, letters: [] }]) });
  await assert.rejects(maker.start(2, 'a', 'Other'), /name does not match/);
  await assert.rejects(maker.start(0, 'a', 'Stick'), /gone/);
  assert.strictEqual(maker.job(), null);
  await maker.start(2, 'a', 'stick');
  for (let i = 0; i < 100 && !maker.job().done; i++) await new Promise((r) => setTimeout(r, 20));
  assert.strictEqual(ran, 1);
  assert.strictEqual(maker.job().error, 'The stick could not be erased');
});

test('reports on a stick are listed newest first', () => {
  const root = tmp();
  for (const [pc, when] of [['pc-1', 1000], ['pc-2', 2000]]) {
    fs.mkdirSync(path.join(root, 'reports', pc), { recursive: true });
    fs.writeFileSync(path.join(root, 'reports', pc, 'report.html'), 'x');
    fs.utimesSync(path.join(root, 'reports', pc, 'report.html'), when, when);
  }
  assert.deepStrictEqual(usb.reports([root, path.join(root, 'none')]).map((r) => r.pc), ['pc-2', 'pc-1']);
});
