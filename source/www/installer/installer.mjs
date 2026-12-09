import { Updater, PORT_RE } from './transport.mjs';
import { BackupConnection, captureBackup } from './fm1backup.js';
import { isSupportedSource, requireCheck, validateTarget } from './package.mjs';

const el = id => document.getElementById(id);
const target = el('target'), connect = el('connect'), backup = el('backup'), save = el('save-backup');
const install = el('install'), state = el('state'), progress = el('progress'), hash = el('hash');
const haveSamples = el('have-samples'), ready = el('ready');
let up, source, firmware, archiveUrl, archived = false, busy = false;
const say = message => { state.textContent = message; };
const meter = value => { progress.hidden = false; progress.value = value; };
const same = (a, b) => a.id === b.id && a.input.id === b.input.id && a.output.id === b.output.id;
const needsBackup = () => Boolean(source?.name);
const checkpointKey = 'jazzy-local-install-sha256';

class ReviewedUpdater extends Updater {
  async find(filter, opts) {
    singlePort(this.access);
    const found = await super.find(filter, { ...opts, others: false });
    if (found && this.expected) {
      const checked = this.expected;
      this.expected = undefined;
      if (!same(checked, { id: found.id.text, input: found.link.input, output: found.link.output })) {
        found.link.close();
        throw new Error('The FM-1 changed after review. Reconnect and back up again.');
      }
    }
    return found;
  }
}

function sync() {
  target.disabled = connect.disabled = busy;
  backup.disabled = busy || !needsBackup();
  install.disabled = busy || !source || !firmware || (needsBackup() && !archived) || !haveSamples.checked || !ready.checked;
}
function reset() {
  source = firmware = undefined;
  archived = false;
  if (archiveUrl) URL.revokeObjectURL(archiveUrl);
  save.hidden = progress.hidden = true;
  hash.textContent = '';
  sync();
}
function singlePort(access) {
  const live = group => [...group.values()].filter(p => p.state === 'connected' && PORT_RE.test(p.name || ''));
  const inputs = live(access.inputs).length, outputs = live(access.outputs).length;
  requireCheck(inputs <= 1 && outputs <= 1, 'Connect only one responding FM-1 and close duplicate MIDI connections.');
}
async function identify() {
  singlePort(up.access);
  const device = await up.find(() => true, { tries: 1, others: false });
  requireCheck(device, 'No responding FM-1. Check the cable and device mode.');
  const {input, output} = device.link;
  const id = device.id.text;
  device.link.close();
  if (id.startsWith('ota-')) {
    requireCheck(firmware && id === 'ota-' + firmware.product && localStorage.getItem(checkpointKey) === firmware.sha256,
      'The loader has no matching checkpoint in this browser. Resume from the original installer and package.');
    return { id, name: '', input, output, resume: true };
  }
  let name = '';
  if (id !== 'FM-1_015' && id !== 'FM-1_016') {
    const link = new BackupConnection(input, output);
    try {
      const info = await link.request([1, []], { timeout: 1800, retries: 1 });
      name = String.fromCharCode(...info.slice(0, info.indexOf(0)));
    } finally { link.close(); }
  }
  requireCheck(isSupportedSource(id, name, target.value), 'The installer does not support switching from this firmware to the selected target.');
  return { id, name, input, output };
}
async function run(action) {
  if (busy) return;
  busy = true; sync();
  try { await action(); }
  catch (e) { say(e.message); }
  finally { busy = false; sync(); }
}

connect.addEventListener('click', () => run(async () => {
  reset(); say('Checking the selected package and the FM-1…');
  requireCheck(navigator.requestMIDIAccess, 'Use Chrome or Edge with USB MIDI support.');
  const access = () => navigator.requestMIDIAccess({ sysex: true });
  const midi = await access();
  const manifestResponse = await fetch('manifest.json', { cache: 'no-store' });
  requireCheck(manifestResponse.ok, 'The firmware download information is unavailable.');
  const meta = (await manifestResponse.json())[target.value];
  const response = await fetch(meta.url, { cache: 'no-store' });
  requireCheck(response.ok, 'The selected firmware download is unavailable.');
  firmware = await validateTarget(new Uint8Array(await response.arrayBuffer()), meta, target.value);
  up = new ReviewedUpdater(midi, undefined, { refresh: access });
  source = await identify();
  hash.textContent = firmware.sha256;
  say(source.id + ' confirmed. ' + (source.resume ? 'The matching interrupted write is ready to resume.' :
    needsBackup() ? 'Create and save a musical backup before installation.' : 'Confirm your readiness before installation.'));
}));

backup.addEventListener('click', () => run(async () => {
  archived = false;
  if (archiveUrl) URL.revokeObjectURL(archiveUrl);
  save.hidden = true;
  const check = await identify();
  requireCheck(same(source, check), 'The device changed. Connect and check it again.');
  const link = new BackupConnection(source.input, source.output);
  try {
    const file = await captureBackup((req, opts) => link.request(req, opts), source.name, (done, total) => {
      meter(total ? 100 * done / total : 0);
      say('Reading and checking the musical archive…');
    }, { complete: true });
    requireCheck(file.objects.length > 0, 'The musical backup was empty.');
    archiveUrl = URL.createObjectURL(new Blob([JSON.stringify(file)], {type: 'application/json'}));
    save.href = archiveUrl;
    save.download = source.id + '-musical-backup.json';
    save.hidden = false;
    say('The musical archive passed its CRC checks. Save the file, then confirm readiness.');
  } finally { link.close(); }
}));
save.addEventListener('click', () => { archived = true; sync(); });
install.addEventListener('click', () => run(async () => {
  requireCheck(source && firmware && (!needsBackup() || archived) && haveSamples.checked && ready.checked, 'Complete the review before writing.');
  requireCheck(same(source, await identify()), 'The device changed. Reconnect and back up again.');
  const packageToWrite = firmware;
  localStorage.setItem(checkpointKey, firmware.sha256);
  up.expected = source;
  meter(0);
  function transferStatus(stage, value, detail) {
    if (stage === 'start') {
      singlePort(up.access);
      requireCheck(value === source.id, 'The device changed at update entry.');
      say('Starting the update on ' + value + '. Keep USB connected.');
    } else if (stage === 'write') {
      const percent = detail ? Math.min(99, Math.round(100 * (detail.address + detail.bytes) / detail.imageBytes)) : 0;
      meter(Math.max(progress.value, percent));
      say('Writing and verifying firmware and bundled data. Keep USB connected.');
    } else if (stage !== 'done') say('Update phase: ' + stage + '. Keep USB connected.');
  }
  try {
    if (source.resume) {
      requireCheck(await up.resume(packageToWrite.image, transferStatus, packageToWrite.product), 'The write is incomplete. Reconnect and check the same package.');
    } else {
      await up.install(packageToWrite.image, packageToWrite.product, transferStatus);
    }
  } finally {
    firmware = undefined;
    up.expected = undefined;
  }
  if (target.value === 'jazzy') {
    const device = await identify();
    const link = new BackupConnection(device.input, device.output);
    try {
      const reply = await link.request([80, []], { timeout: 8000 });
      requireCheck(device.id === packageToWrite.product && reply.join(',') === '83,73,88,51,0,3',
        'JAZZY restarted, but both embedded sample banks could not be verified.');
    } finally { link.close(); }
  }
  meter(100);
  localStorage.removeItem(checkpointKey);
  say(packageToWrite.product + ' verified after restart.' + (target.value === 'jazzy' ? ' Amen and Think are readable.' : ''));
  source = undefined;
}));
target.addEventListener('change', () => { reset(); say('Check the newly selected package and device.'); });
haveSamples.addEventListener('change', sync);
ready.addEventListener('change', sync);
sync();
