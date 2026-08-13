const nestedMutationHelperSource = String.raw`
const crypto = require('node:crypto');
const fs = require('node:fs');
const readline = require('node:readline');
const SHA = /^[a-f0-9]{64}$/u;
const MAX_LINE = 400000;
const MAX_CHUNK = 256 * 1024;
function fail() { throw new Error('nested_mutation_failed'); }
function exact(value, keys) {
  if (value === null || typeof value !== 'object' || Array.isArray(value) ||
    Object.keys(value).sort().join('\0') !== [...keys].sort().join('\0')) fail();
}
function same(stat, dev, ino) { return String(stat.dev) === dev && String(stat.ino) === ino; }
function emit(value) { fs.writeSync(1, JSON.stringify(value) + '\n'); }
function nofollow() { return typeof fs.constants.O_NOFOLLOW === 'number' ? fs.constants.O_NOFOLLOW : 0; }
function directoryFlag() { return typeof fs.constants.O_DIRECTORY === 'number' ? fs.constants.O_DIRECTORY : 0; }
function safe(value) {
  return typeof value === 'string' && value.length > 0 && value !== '.' && value !== '..' &&
    !value.includes('/') && !value.includes('\\') && !value.includes('\0') && Buffer.byteLength(value) <= 255;
}
const [dev, ino, operation, name, sizeRaw, digest] = process.argv.slice(1);
if (!/^\d+$/u.test(dev) || !/^\d+$/u.test(ino) || !safe(name)) fail();
const root = fs.statSync('.');
if (!root.isDirectory() || !same(root, dev, ino)) fail();
if (!['artifact', 'list', 'mkdir', 'rmdir', 'unlink'].includes(operation)) fail();
if (operation === 'artifact' && (!/^\d+$/u.test(sizeRaw) || !SHA.test(digest))) fail();
const size = Number(sizeRaw);
if (operation === 'artifact' && (!Number.isSafeInteger(size) || size < 0)) fail();
const candidate = '.onepix-publish-' + crypto.randomUUID();
let fd;
let identity;
let total = 0;
const hash = crypto.createHash('sha256');
let state = 'pinned';
emit({ type: 'pinned' });
const lines = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
(async () => {
  for await (const line of lines) {
    if (Buffer.byteLength(line) > MAX_LINE) fail();
    const command = JSON.parse(line);
    if (state === 'pinned') {
      exact(command, ['type']); if (command.type !== 'commit') fail();
      if (operation === 'list') {
        const entries = fs.readdirSync('.').sort().map((entry) => {
          if (!safe(entry)) fail();
          const stat = fs.lstatSync(entry);
          if (stat.isSymbolicLink() || (!stat.isFile() && !stat.isDirectory())) fail();
          return { dev: String(stat.dev), ino: String(stat.ino), kind: stat.isFile() ? 'file' : 'directory',
            name: entry };
        });
        emit({ entries, type: 'done' }); process.exitCode = 0; lines.close(); continue;
      }
      if (operation === 'unlink' || operation === 'rmdir') {
        if (!/^\d+$/u.test(sizeRaw) || !/^\d+$/u.test(digest)) fail();
        const entry = fs.lstatSync(name);
        if (!same(entry, sizeRaw, digest) || entry.isSymbolicLink() ||
          (operation === 'unlink' ? !entry.isFile() : !entry.isDirectory())) fail();
        if (operation === 'unlink') fs.unlinkSync(name); else fs.rmdirSync(name);
        const parentFd = fs.openSync('.', fs.constants.O_RDONLY | directoryFlag() | nofollow());
        try { fs.fsyncSync(parentFd); } finally { fs.closeSync(parentFd); }
        emit({ type: 'done' }); process.exitCode = 0; lines.close(); continue;
      }
      if (operation === 'mkdir') {
        fs.mkdirSync(name, { mode: 0o700 });
        const made = fs.lstatSync(name);
        if (!made.isDirectory() || made.isSymbolicLink()) fail();
        const parentFd = fs.openSync('.', fs.constants.O_RDONLY | directoryFlag() | nofollow());
        try { fs.fsyncSync(parentFd); } finally { fs.closeSync(parentFd); }
        emit({ dev: String(made.dev), ino: String(made.ino), type: 'done' });
        process.exitCode = 0; lines.close(); continue;
      }
      fd = fs.openSync(candidate,
        fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY | nofollow(), 0o600);
      const opened = fs.fstatSync(fd);
      if (!opened.isFile() || opened.nlink !== 1 || opened.size !== 0) fail();
      identity = { dev: String(opened.dev), ino: String(opened.ino) };
      state = 'writing'; emit({ type: 'ready' }); continue;
    }
    if (command && command.type === 'chunk') {
      if (state !== 'writing') fail();
      exact(command, ['data', 'type']);
      const bytes = Buffer.from(command.data, 'base64');
      if (bytes.length > MAX_CHUNK || total + bytes.length > size) fail();
      let offset = 0;
      while (offset < bytes.length) offset += fs.writeSync(fd, bytes, offset, bytes.length - offset);
      total += bytes.length; hash.update(bytes); continue;
    }
    if (command && command.type === 'finish') {
      if (state !== 'writing') fail();
      exact(command, ['type']);
      if (total !== size || hash.digest('hex') !== digest) fail();
      fs.fsyncSync(fd);
      const current = fs.lstatSync(candidate); const handle = fs.fstatSync(fd);
      if (current.nlink !== 1 || handle.nlink !== 1 || !same(current, identity.dev, identity.ino) ||
        !same(handle, identity.dev, identity.ino) || fs.existsSync(name)) fail();
      fs.closeSync(fd);
      fd = undefined; state = 'before-rename'; emit({ type: 'before-rename' }); continue;
    }
    exact(command, ['type']); if (command.type !== 'commit' || state !== 'before-rename') fail();
    const current = fs.lstatSync(candidate);
    if (current.nlink !== 1 || !same(current, identity.dev, identity.ino) || fs.existsSync(name)) fail();
    fs.renameSync(candidate, name);
    const published = fs.lstatSync(name);
    if (!published.isFile() || published.nlink !== 1 || !same(published, identity.dev, identity.ino)) fail();
    const parentFd = fs.openSync('.', fs.constants.O_RDONLY | directoryFlag() | nofollow());
    try { fs.fsyncSync(parentFd); } finally { fs.closeSync(parentFd); }
    emit({ bytes: total, dev: identity.dev, ino: identity.ino, sha256: digest, type: 'done' });
    process.exitCode = 0; lines.close();
  }
})().catch(() => process.exit(1));
`;

export const projectOutputHelperSource = String.raw`
const crypto = require('node:crypto');
const childProcess = require('node:child_process');
const fs = require('node:fs');
const readline = require('node:readline');
const NESTED_SOURCE = ${JSON.stringify(nestedMutationHelperSource)};

const OUTPUT = '生成结果';
const TEMP_PREFIX = '.onepix-publish-';
const RECOVERY_PREFIX = '.onepix-recovery-';
const TASK = /^task_[a-z0-9]{26}$/u;
const SHA = /^[a-f0-9]{64}$/u;
const RESERVED = /^(?:aux|con|nul|prn|com[1-9]|lpt[1-9])(?:\..*)?$/iu;
const MAX_LINE = 400000;
const MAX_CHUNK = 256 * 1024;
const MAX_TOTAL = 512 * 1024 * 1024;
const MAX_ARTIFACTS = 16384;
const MAX_RECOVERY_SLOTS = 2;

let state = process.argv[1] === 'bootstrap' ? 'bootstrap' : 'begin';
let manifest = [];
let taskId = '';
let rootIdentity;
let temporaryName;
let temporaryIdentity;
let finalIdentity;
let ownedPublicName;
let currentArtifact;
let currentIndex = 0;
let currentFile;
let currentHash;
let currentBytes = 0;
let nestedWorker;
let pendingDirectory;
let cleanupSlot;
let cleanupPublicName;
let cleanupExpectedIdentity;
let cleanupRetained = false;
const ownedDirectories = new Map();
const ownedFiles = new Map();

function exact(value, keys) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) fail();
  if (Object.keys(value).sort().join('\0') !== [...keys].sort().join('\0')) fail();
}
function fail() { throw new Error('publication_failed'); }
function code(error) { return error && typeof error === 'object' ? error.code : undefined; }
function identity(stat) { return { dev: String(stat.dev), ino: String(stat.ino) }; }
function same(stat, expected) {
  return expected !== undefined && String(stat.dev) === expected.dev && String(stat.ino) === expected.ino;
}
function emit(value) { fs.writeSync(1, JSON.stringify(value) + '\n'); }
function nofollow() { return typeof fs.constants.O_NOFOLLOW === 'number' ? fs.constants.O_NOFOLLOW : 0; }
function directoryFlag() { return typeof fs.constants.O_DIRECTORY === 'number' ? fs.constants.O_DIRECTORY : 0; }
function safeSegment(value) {
  return typeof value === 'string' && value.length > 0 && value !== '.' && value !== '..' &&
    !value.includes('/') && !value.includes('\\') && !value.includes('\0') &&
    !value.includes(':') && !/[ .]$/u.test(value) && !RESERVED.test(value) &&
    Buffer.byteLength(value, 'utf8') <= 255;
}
function safeRelative(value) {
  return typeof value === 'string' && Buffer.byteLength(value, 'utf8') <= 4096 &&
    value.split('/').every(safeSegment);
}
function joinRelative(...parts) {
  const joined = parts.filter(Boolean).join('/');
  if (!safeRelative(joined)) fail();
  return joined;
}
function lstatOptional(value) {
  try { return fs.lstatSync(value); }
  catch (error) { if (code(error) === 'ENOENT') return undefined; throw error; }
}
function assertDirectory(value, expected) {
  if (value !== '.' && !safeRelative(value)) fail();
  const stat = fs.lstatSync(value);
  if (!stat.isDirectory() || stat.isSymbolicLink() || (expected && !same(stat, expected))) fail();
  return stat;
}
function assertCurrent() {
  const stat = fs.statSync('.');
  if (!stat.isDirectory() || !same(stat, rootIdentity)) fail();
}
function openDirectory(value, expected) {
  if (value !== '.' && !safeRelative(value)) fail();
  const before = assertDirectory(value, expected);
  const fd = fs.openSync(value, fs.constants.O_RDONLY | directoryFlag() | nofollow());
  const opened = fs.fstatSync(fd);
  if (!opened.isDirectory() || !same(opened, identity(before))) { fs.closeSync(fd); fail(); }
  return { fd, identity: identity(opened) };
}
function syncDirectory(value) {
  const opened = openDirectory(value);
  try { fs.fsyncSync(opened.fd); } finally { fs.closeSync(opened.fd); }
}
function syncCurrent() {
  const fd = fs.openSync('.', fs.constants.O_RDONLY | directoryFlag() | nofollow());
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}
function validateManifest(value) {
  if (!Array.isArray(value) || value.length > MAX_ARTIFACTS) fail();
  let total = 0;
  const seen = new Set();
  return value.map((entry) => {
    exact(entry, ['path', 'sha256', 'size']);
    if (!safeRelative(entry.path) || !SHA.test(entry.sha256) ||
      !Number.isSafeInteger(entry.size) || entry.size < 0 || entry.size > MAX_TOTAL - total) fail();
    const key = entry.path.toLowerCase();
    if (seen.has(key)) fail();
    seen.add(key); total += entry.size;
    return Object.freeze({ path: entry.path, sha256: entry.sha256, size: entry.size });
  });
}
function writeAll(fd, bytes) {
  let offset = 0;
  while (offset < bytes.length) offset += fs.writeSync(fd, bytes, offset, bytes.length - offset);
}
function scrubbedEnvironment() {
  const result = {};
  for (const key of ['COMSPEC', 'PATH', 'PATHEXT', 'SYSTEMROOT', 'TEMP', 'TMP', 'TMPDIR', 'WINDIR']) {
    if (process.env[key] !== undefined) result[key] = process.env[key];
  }
  if (process.versions.electron) result.ELECTRON_RUN_AS_NODE = '1';
  return result;
}
function spawnNested(cwd, args, requiredIdentity) {
  if (cwd !== '.' && !safeRelative(cwd)) fail();
  const parent = openDirectory(cwd);
  const expected = identity(fs.fstatSync(parent.fd));
  if (requiredIdentity !== undefined &&
    (expected.dev !== requiredIdentity.dev || expected.ino !== requiredIdentity.ino)) {
    fs.closeSync(parent.fd); fail();
  }
  const child = childProcess.spawn(process.execPath, ['-e', NESTED_SOURCE,
    expected.dev, expected.ino, ...args], {
    cwd, env: scrubbedEnvironment(), shell: false, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true,
  });
  fs.closeSync(parent.fd);
  child.stdout.setEncoding('utf8');
  let buffer = '';
  const queue = [];
  const readers = [];
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    for (;;) {
      const newline = buffer.indexOf('\n');
      if (newline < 0) break;
      const frame = JSON.parse(buffer.slice(0, newline)); buffer = buffer.slice(newline + 1);
      const reader = readers.shift(); if (reader) reader.resolve(frame); else queue.push(frame);
    }
  });
  let exited = false;
  let exitError;
  child.once('exit', (exitCode) => {
    exited = true;
    if (exitCode !== 0) exitError = new Error('nested_exit');
    while (readers.length) readers.shift().reject(exitError || new Error('nested_eof'));
  });
  const next = () => {
    if (queue.length) return Promise.resolve(queue.shift());
    if (exited) return Promise.reject(exitError || new Error('nested_eof'));
    return new Promise((resolve, reject) => readers.push({ reject, resolve }));
  };
  const send = (value) => child.stdin.write(JSON.stringify(value) + '\n');
  return { child, next, send };
}
function expectedTree() {
  const directories = new Map([['', new Set()]]);
  for (const record of manifest) {
    const segments = record.path.split('/');
    let parent = '';
    for (const segment of segments.slice(0, -1)) {
      directories.get(parent).add(segment);
      parent = parent ? parent + '/' + segment : segment;
      if (!directories.has(parent)) directories.set(parent, new Set());
    }
    directories.get(parent).add(segments[segments.length - 1]);
  }
  return directories;
}
function openRegular(value, record, requireSingleLink) {
  if (!safeRelative(value)) fail();
  const before = fs.lstatSync(value);
  if (!before.isFile() || before.isSymbolicLink() || before.size !== record.size ||
    (requireSingleLink && before.nlink !== 1)) fail();
  const fd = fs.openSync(value, fs.constants.O_RDONLY | nofollow());
  const opened = fs.fstatSync(fd);
  if (!opened.isFile() || opened.size !== record.size || !same(opened, identity(before)) ||
    (requireSingleLink && opened.nlink !== 1)) { fs.closeSync(fd); fail(); }
  return { fd, identity: identity(opened) };
}
function digestFile(value, record, requireSingleLink = true) {
  const opened = openRegular(value, record, requireSingleLink);
  const hash = crypto.createHash('sha256');
  const chunk = Buffer.allocUnsafe(Math.min(MAX_CHUNK, Math.max(1, record.size)));
  let total = 0;
  try {
    for (;;) {
      const count = fs.readSync(opened.fd, chunk, 0, chunk.length, null);
      if (count === 0) break;
      total += count; if (total > record.size) fail();
      hash.update(chunk.subarray(0, count));
    }
    const after = fs.fstatSync(opened.fd);
    const current = fs.lstatSync(value);
    if (total !== record.size || hash.digest('hex') !== record.sha256 ||
      !same(after, opened.identity) || !same(current, opened.identity) ||
      (requireSingleLink && (after.nlink !== 1 || current.nlink !== 1))) fail();
  } finally { fs.closeSync(opened.fd); }
}
function verifyTree(root, expectedIdentity, requireSingleLink = true) {
  assertCurrent();
  assertDirectory(root, expectedIdentity);
  const directories = expectedTree();
  const records = new Map(manifest.map((record) => [record.path, record]));
  function visit(relative) {
    const directory = relative ? joinRelative(root, relative) : root;
    const expectedNames = directories.get(relative);
    if (expectedNames === undefined) fail();
    const names = fs.readdirSync(directory).sort();
    if (names.join('\0') !== [...expectedNames].sort().join('\0')) fail();
    for (const name of names) {
      const childRelative = relative ? relative + '/' + name : name;
      const child = joinRelative(root, childRelative);
      const record = records.get(childRelative);
      if (record !== undefined) { digestFile(child, record, requireSingleLink); continue; }
      assertDirectory(child); visit(childRelative);
    }
  }
  visit('');
  assertDirectory(root, expectedIdentity);
}
function assertOwnedParents(record) {
  let relative = '';
  for (const segment of record.path.split('/').slice(0, -1)) {
    relative = relative ? relative + '/' + segment : segment;
    const full = joinRelative(temporaryName, relative);
    const expected = ownedDirectories.get(relative);
    if (expected === undefined) return { full, relative };
    assertDirectory(full, expected);
  }
  return undefined;
}
function emitArtifactStep() {
  if (currentIndex >= manifest.length) {
    assertCurrent(); assertDirectory(temporaryName, temporaryIdentity); syncDirectory(temporaryName);
    state = 'before-final-rename';
    emit({ phase: 'before-final-rename', temporary_path: temporaryName, type: 'phase' });
    return;
  }
  currentArtifact = manifest[currentIndex];
  const missing = assertOwnedParents(currentArtifact);
  if (missing !== undefined) {
    pendingDirectory = missing;
    state = 'before-parent-mkdir';
    emit({ directory_path: missing.relative, index: currentIndex, phase: 'before-artifact-parent-mkdir',
      relative_path: currentArtifact.path, temporary_path: temporaryName, type: 'phase' });
    return;
  }
  state = 'before-artifact-open';
  emit({ index: currentIndex, phase: 'before-artifact-open', relative_path: currentArtifact.path,
    temporary_path: temporaryName, type: 'phase' });
}
function recoveryNames() {
  const prefix = RECOVERY_PREFIX + taskId + '-';
  return fs.readdirSync('.').filter((name) => name.startsWith(prefix));
}
async function retryRecoveries() {
  const recoveries = recoveryNames();
  if (recoveries.length > MAX_RECOVERY_SLOTS) fail();
  for (const name of recoveries) {
    if (!safeSegment(name)) fail();
    try {
      const root = assertDirectory(name);
      verifyTree(name, identity(root), false);
      await removeExclusive(name, identity(root));
    } catch {}
  }
  if (recoveryNames().length >= MAX_RECOVERY_SLOTS) fail();
}
async function nestedOperation(cwd, args, keys, requiredIdentity) {
  const worker = spawnNested(cwd, args, requiredIdentity);
  const pinned = await worker.next(); exact(pinned, ['type']); if (pinned.type !== 'pinned') fail();
  worker.send({ type: 'commit' });
  const result = await worker.next(); exact(result, keys); worker.child.stdin.end(); return result;
}
async function removeExclusive(root, expectedRoot) {
  async function visit(relative, expectedDirectory) {
    const directory = relative ? joinRelative(root, relative) : root;
    const currentDirectory = fs.lstatSync(directory);
    if (!currentDirectory.isDirectory() || currentDirectory.isSymbolicLink() ||
      !same(currentDirectory, expectedDirectory)) fail();
    const listed = await nestedOperation(directory, ['list', 'root'], ['entries', 'type'], expectedDirectory);
    if (listed.type !== 'done' || !Array.isArray(listed.entries)) fail();
    for (const entry of listed.entries) {
      exact(entry, ['dev', 'ino', 'kind', 'name']);
      if (!safeSegment(entry.name) || !['directory', 'file'].includes(entry.kind) ||
        !/^\d+$/u.test(entry.dev) || !/^\d+$/u.test(entry.ino)) fail();
      if (entry.kind === 'directory') {
        const child = relative ? joinRelative(relative, entry.name) : entry.name;
        await visit(child, { dev: entry.dev, ino: entry.ino });
        await nestedOperation(directory, ['rmdir', entry.name, entry.dev, entry.ino], ['type']);
      } else {
        await nestedOperation(directory, ['unlink', entry.name, entry.dev, entry.ino], ['type']);
      }
    }
  }
  await visit('', expectedRoot);
  const rootEntry = fs.lstatSync(root);
  if (!rootEntry.isDirectory() || !same(rootEntry, expectedRoot)) fail();
  await nestedOperation('.', ['rmdir', root, expectedRoot.dev, expectedRoot.ino], ['type']);
}
function restoreOrRetain() {
  if (lstatOptional(cleanupPublicName) === undefined) {
    fs.renameSync(cleanupSlot, cleanupPublicName); syncCurrent();
  } else {
    cleanupRetained = true;
  }
}
function beginFailure() {
  if (nestedWorker !== undefined) {
    try { nestedWorker.child.kill('SIGKILL'); } catch {}
    nestedWorker = undefined;
  }
  if (ownedPublicName === undefined || state === 'cleanup-before-detach' ||
    state === 'cleanup-after-detach') {
    emit({ recovery_retained: cleanupRetained, type: 'failed' });
    process.exitCode = 1; lines.close(); return;
  }
  cleanupPublicName = ownedPublicName;
  cleanupExpectedIdentity = ownedPublicName === temporaryName ? temporaryIdentity : finalIdentity;
  state = 'cleanup-before-detach';
  emit({ phase: 'before-cleanup-detach', public_name: cleanupPublicName, type: 'phase' });
}

rootIdentity = identity(fs.statSync('.'));
if (!fs.statSync('.').isDirectory()) fail();
emit({ dev: rootIdentity.dev, ino: rootIdentity.ino, type: 'hello' });

const lines = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
(async () => {
  for await (const line of lines) {
    try {
      if (Buffer.byteLength(line, 'utf8') > MAX_LINE) fail();
      const command = JSON.parse(line);
      if (command && command.type === 'abort') { exact(command, ['type']); beginFailure(); continue; }
      if (state === 'bootstrap') {
        exact(command, ['type']); if (command.type !== 'prepare-output') fail();
        assertCurrent(); state = 'bootstrap-mkdir';
        emit({ phase: 'before-output-mkdir', type: 'phase' }); continue;
      }
      if (state === 'bootstrap-mkdir') {
        exact(command, ['type']); if (command.type !== 'continue') fail();
        assertCurrent();
        let output = lstatOptional(OUTPUT);
        if (output === undefined) { fs.mkdirSync(OUTPUT, { mode: 0o700 }); syncCurrent(); output = assertDirectory(OUTPUT); }
        if (!output.isDirectory() || output.isSymbolicLink()) fail();
        const outputIdentity = identity(output);
        const opened = openDirectory(OUTPUT, outputIdentity); fs.closeSync(opened.fd);
        emit({ dev: outputIdentity.dev, ino: outputIdentity.ino, type: 'ready' });
        process.exitCode = 0; lines.close(); continue;
      }
      if (state === 'begin') {
        exact(command, ['artifacts', 'task_id', 'type']);
        if (command.type !== 'begin' || !TASK.test(command.task_id)) fail();
        assertCurrent(); taskId = command.task_id; manifest = validateManifest(command.artifacts);
        await retryRecoveries();
        const existing = lstatOptional(taskId);
        if (existing !== undefined) {
          if (!existing.isDirectory() || existing.isSymbolicLink()) fail();
          finalIdentity = identity(existing); verifyTree(taskId, finalIdentity);
          state = 'existing'; emit({ type: 'existing' }); continue;
        }
        state = 'before-temporary-mkdir';
        emit({ phase: 'before-temporary-mkdir', type: 'phase' }); continue;
      }
      if (state === 'existing') {
        exact(command, ['type']); if (command.type !== 'continue') fail();
        assertCurrent(); verifyTree(taskId, finalIdentity);
        state = 'verified'; emit({ type: 'verified' }); continue;
      }
      if (state === 'before-temporary-mkdir') {
        exact(command, ['type']); if (command.type !== 'continue') fail();
        assertCurrent(); temporaryName = TEMP_PREFIX + crypto.randomUUID();
        if (lstatOptional(temporaryName) !== undefined) fail();
        fs.mkdirSync(temporaryName, { mode: 0o700 });
        temporaryIdentity = identity(assertDirectory(temporaryName));
        ownedPublicName = temporaryName; ownedDirectories.set('', temporaryIdentity);
        currentIndex = 0; emitArtifactStep(); continue;
      }
      if (state === 'before-parent-mkdir') {
        exact(command, ['type']); if (command.type !== 'continue') fail();
        assertCurrent(); assertDirectory(temporaryName, temporaryIdentity);
        const parent = pendingDirectory.relative.split('/').slice(0, -1).join('/');
        const parentPath = parent ? joinRelative(temporaryName, parent) : temporaryName;
        const parentIdentity = parent ? ownedDirectories.get(parent) : temporaryIdentity;
        assertDirectory(parentPath, parentIdentity);
        const leaf = pendingDirectory.relative.split('/').at(-1);
        nestedWorker = spawnNested(parentPath, ['mkdir', leaf]);
        const pinned = await nestedWorker.next(); exact(pinned, ['type']); if (pinned.type !== 'pinned') fail();
        state = 'before-nested-parent-mkdir';
        emit({ directory_path: pendingDirectory.relative, index: currentIndex,
          phase: 'after-artifact-parent-pinned-before-mkdir', relative_path: currentArtifact.path,
          temporary_path: temporaryName, type: 'phase' }); continue;
      }
      if (state === 'before-nested-parent-mkdir') {
        exact(command, ['type']); if (command.type !== 'continue') fail();
        nestedWorker.send({ type: 'commit' });
        const frame = await nestedWorker.next();
        exact(frame, ['dev', 'ino', 'type']); if (frame.type !== 'done') fail();
        ownedDirectories.set(pendingDirectory.relative, { dev: frame.dev, ino: frame.ino });
        nestedWorker.child.stdin.end(); pendingDirectory = undefined; emitArtifactStep(); continue;
      }
      if (state === 'before-artifact-open') {
        exact(command, ['index', 'type']);
        if (command.type !== 'artifact-begin' || command.index !== currentIndex) fail();
        assertCurrent(); assertOwnedParents(currentArtifact);
        const parent = currentArtifact.path.split('/').slice(0, -1).join('/');
        const parentPath = parent ? joinRelative(temporaryName, parent) : temporaryName;
        const leaf = currentArtifact.path.split('/').at(-1);
        nestedWorker = spawnNested(parentPath,
          ['artifact', leaf, String(currentArtifact.size), currentArtifact.sha256]);
        const pinned = await nestedWorker.next(); exact(pinned, ['type']); if (pinned.type !== 'pinned') fail();
        state = 'before-nested-artifact-open';
        emit({ index: currentIndex, phase: 'after-artifact-parent-pinned-before-open',
          relative_path: currentArtifact.path, temporary_path: temporaryName, type: 'phase' }); continue;
      }
      if (state === 'before-nested-artifact-open') {
        exact(command, ['type']); if (command.type !== 'continue') fail();
        nestedWorker.send({ type: 'commit' });
        const ready = await nestedWorker.next(); exact(ready, ['type']); if (ready.type !== 'ready') fail();
        currentBytes = 0; state = 'artifact-data';
        emit({ index: currentIndex, phase: 'after-artifact-open-before-write',
          relative_path: currentArtifact.path, temporary_path: temporaryName, type: 'phase' }); continue;
      }
      if (state === 'artifact-data') {
        if (command && command.type === 'chunk') {
          exact(command, ['data', 'type']);
          if (typeof command.data !== 'string' || command.data.length > 350000 ||
            !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u.test(command.data)) fail();
          const bytes = Buffer.from(command.data, 'base64');
          if (bytes.length > MAX_CHUNK || currentBytes + bytes.length > currentArtifact.size) fail();
          nestedWorker.send(command); currentBytes += bytes.length; continue;
        }
        exact(command, ['type']); if (command.type !== 'artifact-end') fail();
        if (currentBytes !== currentArtifact.size) fail();
        nestedWorker.send({ type: 'finish' });
        const ready = await nestedWorker.next(); exact(ready, ['type']); if (ready.type !== 'before-rename') fail();
        state = 'before-artifact-rename';
        emit({ index: currentIndex, phase: 'before-artifact-rename', relative_path: currentArtifact.path,
          temporary_path: temporaryName, type: 'phase' }); continue;
      }
      if (state === 'before-artifact-rename') {
        exact(command, ['type']); if (command.type !== 'continue') fail();
        assertCurrent(); nestedWorker.send({ type: 'commit' });
        const done = await nestedWorker.next();
        exact(done, ['bytes', 'dev', 'ino', 'sha256', 'type']);
        if (done.type !== 'done' || done.bytes !== currentArtifact.size || done.sha256 !== currentArtifact.sha256) fail();
        ownedFiles.set(currentArtifact.path, { dev: done.dev, ino: done.ino });
        nestedWorker.child.stdin.end(); nestedWorker = undefined;
        currentIndex += 1; emitArtifactStep(); continue;
      }
      if (state === 'before-final-rename') {
        exact(command, ['type']); if (command.type !== 'continue') fail();
        assertCurrent(); verifyTree(temporaryName, temporaryIdentity);
        if (lstatOptional(taskId) !== undefined) fail();
        fs.renameSync(temporaryName, taskId);
        finalIdentity = identity(assertDirectory(taskId, temporaryIdentity));
        ownedPublicName = taskId; temporaryIdentity = undefined;
        state = 'after-final-rename';
        emit({ phase: 'after-final-rename-before-parent-sync', type: 'phase' }); continue;
      }
      if (state === 'after-final-rename') {
        exact(command, ['type']); if (command.type !== 'continue') fail();
        assertCurrent(); syncCurrent(); state = 'after-parent-sync';
        emit({ phase: 'after-parent-sync-before-reopen', type: 'phase' }); continue;
      }
      if (state === 'after-parent-sync') {
        exact(command, ['type']); if (command.type !== 'continue') fail();
        assertCurrent(); const reopened = openDirectory(taskId, finalIdentity); fs.closeSync(reopened.fd);
        state = 'before-tree'; emit({ phase: 'after-reopen-before-tree-verify', type: 'phase' }); continue;
      }
      if (state === 'before-tree') {
        exact(command, ['type']); if (command.type !== 'continue') fail();
        assertCurrent(); verifyTree(taskId, finalIdentity); state = 'project-postcheck';
        emit({ phase: 'before-project-postcheck', type: 'phase' }); continue;
      }
      if (state === 'project-postcheck') {
        exact(command, ['type']); if (command.type !== 'continue') fail();
        assertCurrent(); assertDirectory(taskId, finalIdentity); state = 'stability';
        emit({ phase: 'before-stability-check', type: 'phase' }); continue;
      }
      if (state === 'stability') {
        exact(command, ['type']); if (command.type !== 'continue') fail();
        assertCurrent(); verifyTree(taskId, finalIdentity); state = 'verified'; emit({ type: 'verified' }); continue;
      }
      if (state === 'verified') {
        exact(command, ['type']); if (command.type !== 'commit') fail();
        assertCurrent(); assertDirectory(taskId, finalIdentity); verifyTree(taskId, finalIdentity);
        syncDirectory(taskId); syncCurrent();
        emit({ type: 'success' }); process.exitCode = 0; lines.close(); continue;
      }
      if (state === 'cleanup-before-detach') {
        exact(command, ['type']); if (command.type !== 'continue') fail();
        assertCurrent(); cleanupSlot = RECOVERY_PREFIX + taskId + '-' + crypto.randomUUID();
        if (lstatOptional(cleanupSlot) !== undefined) fail();
        const publicEntry = lstatOptional(cleanupPublicName);
        if (publicEntry === undefined || !publicEntry.isDirectory() ||
          !same(publicEntry, cleanupExpectedIdentity)) fail();
        fs.renameSync(cleanupPublicName, cleanupSlot); syncCurrent();
        state = 'cleanup-after-detach'; emit({ phase: 'after-cleanup-detach', public_name: cleanupPublicName,
          type: 'phase' }); continue;
      }
      if (state === 'cleanup-after-detach') {
        exact(command, ['type']); if (command.type !== 'continue') fail();
        assertCurrent();
        try {
          const opened = openDirectory(cleanupSlot);
          const matches = same(fs.fstatSync(opened.fd), cleanupExpectedIdentity);
          fs.closeSync(opened.fd);
          if (!matches) restoreOrRetain();
          else {
            try {
              verifyTree(cleanupSlot, cleanupExpectedIdentity, false);
              await removeExclusive(cleanupSlot, cleanupExpectedIdentity);
            } catch {
              if (ownedPublicName === temporaryName) {
                try { await removeExclusive(cleanupSlot, cleanupExpectedIdentity); }
                catch { cleanupRetained = lstatOptional(cleanupSlot) !== undefined; }
              } else restoreOrRetain();
            }
          }
        } catch { cleanupRetained = lstatOptional(cleanupSlot) !== undefined; }
        ownedPublicName = undefined;
        emit({ recovery_retained: cleanupRetained, type: 'failed' });
        process.exitCode = 1; lines.close(); continue;
      }
      fail();
    } catch {
      if (currentFile && currentFile.fd !== undefined) {
        try { fs.closeSync(currentFile.fd); } catch {} currentFile.fd = undefined;
      }
      beginFailure();
    }
  }
})().catch(() => { try { emit({ recovery_retained: cleanupRetained, type: 'failed' }); } catch {} process.exit(1); });
`;
