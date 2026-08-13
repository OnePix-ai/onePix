export const projectOutputHelperSource = String.raw`
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');

const OUTPUT = '生成结果';
const TEMP_PREFIX = '.onepix-publish-';
const TASK = /^task_[a-z0-9]{26}$/u;
const SHA = /^[a-f0-9]{64}$/u;
const RESERVED = /^(?:aux|con|nul|prn|com[1-9]|lpt[1-9])(?:\..*)?$/iu;
const MAX_LINE = 400000;
const MAX_CHUNK = 256 * 1024;
const MAX_TOTAL = 512 * 1024 * 1024;
const MAX_ARTIFACTS = 16384;

let state = 'enter';
let manifest = [];
let taskId = '';
let outputIdentity;
let outputFd;
let temporaryName;
let temporaryIdentity;
let temporaryRealPath;
let finalIdentity;
let currentArtifact;
let currentIndex = 0;
let currentDepth = 0;
let currentParentIdentity;
let currentParentRealPath;
let currentFile;
let currentFileName;
let currentHash;
let currentBytes = 0;
let ownedFinal = false;
let currentCandidateRelative;
const ownedDirectories = new Map();
const ownedFiles = new Map();

function exact(value, keys) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) fail();
  const actual = Object.keys(value).sort().join('\0');
  if (actual !== [...keys].sort().join('\0')) fail();
}
function fail() { throw new Error('publication_failed'); }
function code(error) { return error && typeof error === 'object' ? error.code : undefined; }
function identity(stat) { return { dev: String(stat.dev), ino: String(stat.ino) }; }
function same(stat, expected) {
  return String(stat.dev) === expected.dev && String(stat.ino) === expected.ino;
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
function lstatOptional(value) {
  try { return fs.lstatSync(value); }
  catch (error) { if (code(error) === 'ENOENT') return undefined; throw error; }
}
function assertDirectory(value, expected) {
  const stat = fs.lstatSync(value);
  if (!stat.isDirectory() || stat.isSymbolicLink() || (expected && !same(stat, expected))) fail();
  return stat;
}
function assertCurrent(expected, expectedRealPath) {
  const stat = fs.statSync('.');
  if (!stat.isDirectory() || !same(stat, expected)) fail();
  if (expectedRealPath !== undefined && fs.realpathSync('.') !== expectedRealPath) fail();
}
function syncCurrent() {
  const fd = fs.openSync('.', fs.constants.O_RDONLY | directoryFlag() | nofollow());
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}
function syncOutput() { fs.fsyncSync(outputFd); }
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
    seen.add(key);
    total += entry.size;
    return Object.freeze({ path: entry.path, sha256: entry.sha256, size: entry.size });
  });
}
function writeAll(fd, bytes) {
  let offset = 0;
  while (offset < bytes.length) offset += fs.writeSync(fd, bytes, offset, bytes.length - offset);
}
function openRegular(value, expectedSize) {
  const before = fs.lstatSync(value);
  if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.size !== expectedSize) fail();
  const fd = fs.openSync(value, fs.constants.O_RDONLY | nofollow());
  const opened = fs.fstatSync(fd);
  if (!opened.isFile() || opened.nlink !== 1 || opened.size !== expectedSize || !same(opened, identity(before))) {
    fs.closeSync(fd); fail();
  }
  return { before, fd, opened };
}
function digestFile(value, record) {
  const opened = openRegular(value, record.size);
  const hash = crypto.createHash('sha256');
  const chunk = Buffer.allocUnsafe(Math.min(MAX_CHUNK, Math.max(1, record.size)));
  let total = 0;
  try {
    for (;;) {
      const count = fs.readSync(opened.fd, chunk, 0, chunk.length, null);
      if (count === 0) break;
      total += count;
      if (total > record.size) fail();
      hash.update(chunk.subarray(0, count));
    }
    const after = fs.fstatSync(opened.fd);
    const current = fs.lstatSync(value);
    if (total !== record.size || hash.digest('hex') !== record.sha256 ||
      after.nlink !== 1 || current.nlink !== 1 || !same(after, identity(opened.opened)) ||
      !same(current, identity(opened.opened))) fail();
  } finally { fs.closeSync(opened.fd); }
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
function verifyTreeHere() {
  const directories = expectedTree();
  const records = new Map(manifest.map((record) => [record.path, record]));
  function visit(relative, expectedIdentity) {
    assertCurrent(expectedIdentity);
    const expected = directories.get(relative);
    if (expected === undefined) fail();
    const names = fs.readdirSync('.').sort();
    if (names.join('\0') !== [...expected].sort().join('\0')) fail();
    for (const name of names) {
      const childRelative = relative ? relative + '/' + name : name;
      const record = records.get(childRelative);
      if (record !== undefined) { digestFile(name, record); continue; }
      const stat = assertDirectory(name);
      const childIdentity = identity(stat);
      process.chdir(name);
      try { visit(childRelative, childIdentity); } finally { process.chdir('..'); }
      assertCurrent(expectedIdentity); assertDirectory(name, childIdentity);
    }
  }
  visit('', identity(fs.statSync('.')));
}
function ensureArtifactParent(record) {
  assertCurrent(temporaryIdentity, temporaryRealPath);
  const segments = record.path.split('/');
  const fileName = segments.pop();
  let expected = temporaryRealPath;
  currentDepth = 0;
  for (const segment of segments) {
    let stat = lstatOptional(segment);
    if (stat === undefined) {
      fs.mkdirSync(segment, { mode: 0o700 });
      stat = assertDirectory(segment);
      syncCurrent();
    }
    if (!stat.isDirectory() || stat.isSymbolicLink()) fail();
    const expectedIdentity = identity(stat);
    process.chdir(segment);
    expected = path.join(expected, segment);
    assertCurrent(expectedIdentity, expected);
    currentDepth += 1;
    const relativeDirectory = segments.slice(0, currentDepth).join('/');
    const previous = ownedDirectories.get(relativeDirectory);
    if (previous !== undefined && !same(stat, previous)) fail();
    ownedDirectories.set(relativeDirectory, expectedIdentity);
  }
  currentParentIdentity = identity(fs.statSync('.'));
  currentParentRealPath = expected;
  currentFileName = fileName;
}
function ascendToTemporary() {
  for (let index = 0; index < currentDepth; index += 1) process.chdir('..');
  currentDepth = 0;
  assertCurrent(temporaryIdentity, temporaryRealPath);
}
function emitNextArtifact() {
  if (currentIndex >= manifest.length) {
    assertCurrent(temporaryIdentity, temporaryRealPath);
    syncCurrent();
    process.chdir('..');
    assertCurrent(outputIdentity);
    state = 'before-final-rename';
    emit({ phase: 'before-final-rename', temporary_path: temporaryName, type: 'phase' });
    return;
  }
  currentArtifact = manifest[currentIndex];
  ensureArtifactParent(currentArtifact);
  state = 'before-artifact-open';
  emit({ index: currentIndex, phase: 'before-artifact-open', relative_path: currentArtifact.path,
    temporary_path: temporaryName, type: 'phase' });
}
function ownedTree() {
  const directories = new Map();
  for (const relative of ownedDirectories.keys()) directories.set(relative, new Set());
  for (const relative of [...ownedDirectories.keys(), ...ownedFiles.keys()]) {
    if (relative === '') continue;
    const segments = relative.split('/');
    const name = segments.pop();
    const parent = segments.join('/');
    if (!directories.has(parent)) return undefined;
    directories.get(parent).add(name);
  }
  return directories;
}
function treeIsExactlyOwned(rootIdentity = finalIdentity) {
  try {
    const expected = ownedTree();
    if (expected === undefined) return false;
    function visit(relative, expectedIdentity) {
      assertCurrent(expectedIdentity);
      const expectedNames = expected.get(relative);
      if (expectedNames === undefined) return false;
      const names = fs.readdirSync('.').sort();
      if (names.join('\0') !== [...expectedNames].sort().join('\0')) return false;
      for (const name of names) {
        const childRelative = relative ? relative + '/' + name : name;
        const stat = fs.lstatSync(name);
        const fileIdentity = ownedFiles.get(childRelative);
        if (fileIdentity !== undefined) {
          if (!stat.isFile() || stat.isSymbolicLink() || !same(stat, fileIdentity)) return false;
          continue;
        }
        if (!stat.isDirectory()) return false;
        const child = ownedDirectories.get(childRelative);
        if (child === undefined || !same(stat, child)) return false;
        process.chdir(name);
        const safe = visit(childRelative, child);
        process.chdir('..');
        assertCurrent(expectedIdentity);
        if (!safe || !same(fs.lstatSync(name), child)) return false;
      }
      return true;
    }
    return visit('', rootIdentity);
  } catch { return false; }
}
function removeOwnedContents(relative, expectedIdentity) {
  assertCurrent(expectedIdentity);
  const expected = ownedTree();
  if (expected === undefined) fail();
  const names = fs.readdirSync('.').sort();
  const expectedNames = expected.get(relative);
  if (expectedNames === undefined || names.join('\0') !== [...expectedNames].sort().join('\0')) fail();
  for (const name of names) {
    const childRelative = relative ? relative + '/' + name : name;
    const fileIdentity = ownedFiles.get(childRelative);
    if (fileIdentity !== undefined) {
      const current = fs.lstatSync(name);
      if (!current.isFile() || current.isSymbolicLink() || !same(current, fileIdentity)) fail();
      fs.unlinkSync(name);
      continue;
    }
    const directoryIdentity = ownedDirectories.get(childRelative);
    if (directoryIdentity === undefined) fail();
    assertDirectory(name, directoryIdentity);
    process.chdir(name); removeOwnedContents(childRelative, directoryIdentity); process.chdir('..');
    assertCurrent(expectedIdentity); assertDirectory(name, directoryIdentity); fs.rmdirSync(name);
  }
  syncCurrent();
}
function cleanupOwned() {
  if (ownedFinal) {
    if (same(fs.statSync('.'), finalIdentity)) {
      if (!treeIsExactlyOwned(finalIdentity)) return;
      removeOwnedContents('', finalIdentity);
      process.chdir('..');
    } else {
      assertCurrent(outputIdentity);
      const current = lstatOptional(taskId);
      if (current !== undefined && same(current, finalIdentity)) {
        process.chdir(taskId); assertCurrent(finalIdentity);
        if (!treeIsExactlyOwned()) return;
        removeOwnedContents('', finalIdentity); process.chdir('..');
      }
    }
    assertCurrent(outputIdentity);
    const current = lstatOptional(taskId);
    if (current !== undefined && same(current, finalIdentity)) fs.rmdirSync(taskId);
    syncCurrent();
    return;
  }
  if (temporaryIdentity !== undefined) {
    if (currentDepth > 0) ascendToTemporary();
    if (same(fs.statSync('.'), temporaryIdentity)) {
      if (!treeIsExactlyOwned(temporaryIdentity)) return;
      removeOwnedContents('', temporaryIdentity);
      process.chdir('..');
    } else {
      assertCurrent(outputIdentity);
    }
    assertCurrent(outputIdentity);
    const current = lstatOptional(temporaryName);
    if (current !== undefined && same(current, temporaryIdentity)) fs.rmdirSync(temporaryName);
    syncCurrent();
  }
}
function beginFailure() {
  if ((temporaryIdentity !== undefined || ownedFinal) && state !== 'cleanup') {
    state = 'cleanup';
    emit({ phase: 'before-final-cleanup', temporary_path: temporaryName, type: 'phase' });
  } else {
    emit({ type: 'failed' });
    process.exitCode = 1;
  }
}

const rootStat = fs.statSync('.');
if (!rootStat.isDirectory()) fail();
emit({ dev: String(rootStat.dev), ino: String(rootStat.ino), type: 'hello' });

const lines = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
(async () => {
  for await (const line of lines) {
    try {
      if (Buffer.byteLength(line, 'utf8') > MAX_LINE) fail();
      const command = JSON.parse(line);
      if (command && command.type === 'abort') { exact(command, ['type']); beginFailure(); continue; }
      if (state === 'enter') {
        exact(command, ['type']); if (command.type !== 'enter') fail();
        let output = lstatOptional(OUTPUT);
        if (output === undefined) { fs.mkdirSync(OUTPUT, { mode: 0o700 }); output = assertDirectory(OUTPUT); syncCurrent(); }
        if (!output.isDirectory() || output.isSymbolicLink()) fail();
        outputIdentity = identity(output);
        process.chdir(OUTPUT); assertCurrent(outputIdentity);
        outputFd = fs.openSync('.', fs.constants.O_RDONLY | directoryFlag() | nofollow());
        if (!same(fs.fstatSync(outputFd), outputIdentity)) fail();
        state = 'begin'; emit({ ...outputIdentity, type: 'ready' }); continue;
      }
      if (state === 'begin') {
        exact(command, ['artifacts', 'task_id', 'type']);
        if (command.type !== 'begin' || !TASK.test(command.task_id)) fail();
        taskId = command.task_id; manifest = validateManifest(command.artifacts);
        const existing = lstatOptional(taskId);
        if (existing !== undefined) {
          if (!existing.isDirectory() || existing.isSymbolicLink()) fail();
          const existingIdentity = identity(existing);
          process.chdir(taskId); assertCurrent(existingIdentity); verifyTreeHere(); process.chdir('..');
          assertCurrent(outputIdentity); assertDirectory(taskId, existingIdentity);
          finalIdentity = existingIdentity;
          state = 'existing'; emit({ type: 'existing' }); continue;
        }
        temporaryName = TEMP_PREFIX + crypto.randomUUID();
        fs.mkdirSync(temporaryName, { mode: 0o700 });
        temporaryIdentity = identity(assertDirectory(temporaryName));
        ownedDirectories.set('', temporaryIdentity);
        process.chdir(temporaryName); assertCurrent(temporaryIdentity);
        temporaryRealPath = fs.realpathSync('.'); currentIndex = 0; emitNextArtifact(); continue;
      }
      if (state === 'existing') {
        exact(command, ['type']);
        if (command.type !== 'continue') fail();
        assertCurrent(outputIdentity); assertDirectory(taskId, finalIdentity);
        state = 'accept'; emit({ type: 'verified' }); continue;
      }
      if (state === 'before-artifact-open') {
        exact(command, ['index', 'type']);
        if (command.type !== 'artifact-begin' || command.index !== currentIndex) fail();
        assertCurrent(currentParentIdentity, currentParentRealPath);
        if (lstatOptional(currentFileName) !== undefined) fail();
        currentFile = TEMP_PREFIX + crypto.randomUUID();
        const fd = fs.openSync(currentFile,
          fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY | nofollow(), 0o600);
        const opened = fs.fstatSync(fd);
        if (!opened.isFile() || opened.nlink !== 1 || opened.size !== 0) { fs.closeSync(fd); fail(); }
        currentFile = { fd, identity: identity(opened), name: currentFile };
        currentCandidateRelative = currentArtifact.path.split('/').slice(0, -1)
          .concat(currentFile.name).join('/');
        ownedFiles.set(currentCandidateRelative, currentFile.identity);
        currentHash = crypto.createHash('sha256'); currentBytes = 0; state = 'artifact-data'; continue;
      }
      if (state === 'artifact-data') {
        if (command.type === 'chunk') {
          exact(command, ['data', 'type']);
          if (typeof command.data !== 'string' || command.data.length > 350000 ||
            !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u.test(command.data)) fail();
          const bytes = Buffer.from(command.data, 'base64');
          if (bytes.length > MAX_CHUNK || currentBytes + bytes.length > currentArtifact.size) fail();
          writeAll(currentFile.fd, bytes); currentHash.update(bytes); currentBytes += bytes.length; continue;
        }
        exact(command, ['type']); if (command.type !== 'artifact-end') fail();
        if (currentBytes !== currentArtifact.size || currentHash.digest('hex') !== currentArtifact.sha256) fail();
        fs.fsyncSync(currentFile.fd);
        const opened = fs.fstatSync(currentFile.fd);
        const current = fs.lstatSync(currentFile.name);
        if (opened.nlink !== 1 || current.nlink !== 1 || opened.size !== currentArtifact.size ||
          !same(opened, currentFile.identity) || !same(current, currentFile.identity)) fail();
        fs.closeSync(currentFile.fd); currentFile.fd = undefined;
        state = 'before-artifact-rename';
        emit({ index: currentIndex, phase: 'before-artifact-rename', relative_path: currentArtifact.path,
          temporary_path: temporaryName, type: 'phase' }); continue;
      }
      if (state === 'before-artifact-rename') {
        exact(command, ['type']); if (command.type !== 'continue') fail();
        assertCurrent(currentParentIdentity, currentParentRealPath);
        const candidate = fs.lstatSync(currentFile.name);
        if (!candidate.isFile() || candidate.isSymbolicLink() || candidate.nlink !== 1 ||
          !same(candidate, currentFile.identity) || lstatOptional(currentFileName) !== undefined) fail();
        fs.renameSync(currentFile.name, currentFileName);
        const published = fs.lstatSync(currentFileName);
        if (!published.isFile() || published.nlink !== 1 || !same(published, currentFile.identity)) fail();
        ownedFiles.delete(currentCandidateRelative); currentCandidateRelative = undefined;
        ownedFiles.set(currentArtifact.path, currentFile.identity);
        syncCurrent(); ascendToTemporary(); currentIndex += 1; emitNextArtifact(); continue;
      }
      if (state === 'before-final-rename') {
        exact(command, ['type']); if (command.type !== 'continue') fail();
        assertCurrent(outputIdentity);
        const candidate = assertDirectory(temporaryName, temporaryIdentity);
        if (lstatOptional(taskId) !== undefined) fail();
        fs.renameSync(temporaryName, taskId);
        finalIdentity = identity(assertDirectory(taskId, identity(candidate)));
        ownedFinal = true; temporaryIdentity = undefined;
        process.chdir(taskId); assertCurrent(finalIdentity);
        state = 'after-final-rename'; emit({ phase: 'after-final-rename-before-parent-sync', type: 'phase' }); continue;
      }
      if (state === 'after-final-rename') {
        exact(command, ['type']); if (command.type !== 'continue') fail();
        assertCurrent(finalIdentity); syncOutput(); state = 'after-parent-sync';
        emit({ phase: 'after-parent-sync-before-reopen', type: 'phase' }); continue;
      }
      if (state === 'after-parent-sync') {
        exact(command, ['type']); if (command.type !== 'continue') fail();
        assertCurrent(finalIdentity);
        state = 'before-tree'; emit({ phase: 'after-reopen-before-tree-verify', type: 'phase' }); continue;
      }
      if (state === 'before-tree') {
        exact(command, ['type']); if (command.type !== 'continue') fail();
        assertCurrent(finalIdentity); verifyTreeHere(); state = 'project-postcheck';
        emit({ phase: 'before-project-postcheck', type: 'phase' }); continue;
      }
      if (state === 'project-postcheck') {
        exact(command, ['type']); if (command.type !== 'continue') fail();
        assertCurrent(finalIdentity); state = 'stability'; emit({ phase: 'before-stability-check', type: 'phase' }); continue;
      }
      if (state === 'stability') {
        exact(command, ['type']); if (command.type !== 'continue') fail();
        assertCurrent(finalIdentity); process.chdir('..'); assertCurrent(outputIdentity);
        assertDirectory(taskId, finalIdentity); state = 'accept'; emit({ type: 'verified' }); continue;
      }
      if (state === 'accept') {
        exact(command, ['type']); if (command.type !== 'accept') fail();
        assertCurrent(outputIdentity); assertDirectory(taskId, finalIdentity);
        state = 'release'; emit({ type: 'accepted' }); continue;
      }
      if (state === 'release') {
        exact(command, ['type']); if (command.type !== 'release') fail();
        assertCurrent(outputIdentity); assertDirectory(taskId, finalIdentity);
        fs.closeSync(outputFd); outputFd = undefined;
        emit({ type: 'success' }); process.exitCode = 0; lines.close(); continue;
      }
      if (state === 'cleanup') {
        exact(command, ['type']); if (command.type !== 'continue') fail();
        try { cleanupOwned(); } catch {}
        if (outputFd !== undefined) { try { fs.closeSync(outputFd); } catch {} outputFd = undefined; }
        emit({ type: 'failed' }); process.exitCode = 1; lines.close(); continue;
      }
      fail();
    } catch {
      if (currentFile && currentFile.fd !== undefined) { try { fs.closeSync(currentFile.fd); } catch {} currentFile.fd = undefined; }
      beginFailure();
    }
  }
})().catch(() => { try { emit({ type: 'failed' }); } catch {} process.exit(1); });
`;
