import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)
const desktopRequire = createRequire(new URL('../../apps/desktop/package.json', import.meta.url))
const builderRequire = createRequire(desktopRequire.resolve('electron-builder'))
const builderLibRequire = createRequire(builderRequire.resolve('app-builder-lib'))
const rebuildRequire = createRequire(builderLibRequire.resolve('@electron/rebuild'))
const gypRoot = dirname(rebuildRequire.resolve('node-gyp/package.json'))
const { create: createTar } = createRequire(join(gypRoot, 'package.json'))('tar')

test('node-gyp installs downloaded headers only after archive digest verification', { timeout: 30_000 }, async t => {
  const fixture = await mkdtemp(join(tmpdir(), 'onepix-node-gyp-'))
  t.after(() => rm(fixture, { recursive: true, force: true }))
  const version = '24.11.0'
  const rootName = `node-v${version}`
  const archiveName = `${rootName}-headers.tar.gz`
  const header = '// Valid local fixture header\n'
  await mkdir(join(fixture, rootName, 'include', 'node'), { recursive: true })
  await writeFile(join(fixture, rootName, 'include', 'node', 'node.h'), header)
  const archivePath = join(fixture, archiveName)
  await createTar({ file: archivePath, gzip: true, cwd: fixture }, [rootName])
  const archive = await readFile(archivePath)
  const digest = bytes => createHash('sha256').update(bytes).digest('hex')
  const nodeLib = Buffer.from('fixture Windows import library')
  let archiveDigest = '0'.repeat(64)
  const server = createServer((request, response) => {
    if (request.url?.endsWith(`/${archiveName}`)) {
      response.end(archive)
    } else if (request.url?.endsWith('/SHASUMS256.txt')) {
      response.end(`${archiveDigest}  ${archiveName}\n${digest(nodeLib)}  win-${process.arch}/node.lib\n`)
    } else if (request.url?.endsWith(`/win-${process.arch}/node.lib`)) {
      response.end(nodeLib)
    } else {
      response.statusCode = 404
      response.end()
    }
  })
  t.after(() => {
    server.closeAllConnections()
    return new Promise(resolve => server.close(resolve))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const { port } = server.address()
  const install = devdir => execFileAsync(process.execPath, [
    join(gypRoot, 'bin', 'node-gyp.js'),
    'install',
    version,
    `--dist-url=http://127.0.0.1:${port}`,
    `--devdir=${devdir}`,
    '--loglevel=verbose',
    '--noproxy=127.0.0.1',
  ], { timeout: 20_000 })

  await assert.rejects(install(join(fixture, 'invalid-cache')), error => {
    assert.match(error.stderr, /local checksum .* not match remote/u)
    assert.doesNotMatch(error.stderr, /extracted file from tarball/u)
    return true
  })

  archiveDigest = digest(archive)
  const cache = join(fixture, 'valid-cache')
  const { stderr } = await install(cache)
  assert.match(stderr, /extracted file from tarball/u)
  const cacheVersion = join(cache, version)
  assert.equal(await readFile(join(cacheVersion, 'include', 'node', 'node.h'), 'utf8'), header)
  assert.ok(!(await readdir(cacheVersion)).some(entry => entry.endsWith('.tar.gz')))
})
