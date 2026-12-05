import { chmodSync, closeSync, linkSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'

const validId = /^[A-Za-z0-9_-]+$/
function id(value) {
  if (typeof value !== 'string' || !validId.test(value)) throw new Error('Invalid storage identifier; use only letters, numbers, underscores, and hyphens.')
  return value
}
function object(value, name) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`Invalid ${name}: expected an object.`)
  return value
}
function encode(value, name) {
  object(value, name)
  let text
  try { text = JSON.stringify(value) } catch (error) { throw new Error(`Invalid ${name}: ${error.message}`) }
  // Validate the serialized representation, since only JSON can be recovered.
  if (!text || !JSON.parse(text) || typeof JSON.parse(text) !== 'object' || Array.isArray(JSON.parse(text))) throw new Error(`Invalid ${name}: cannot serialize as JSON.`)
  return text + '\n'
}
function read(path, name, validate) {
  let text
  try { text = readFileSync(path, 'utf8') } catch (error) { if (error.code === 'ENOENT') return null; throw error }
  try {
    const value = JSON.parse(text)
    object(value, name)
    validate?.(value)
    return value
  } catch (error) { throw new Error(`Invalid stored ${name} at ${path}: ${error.message}`, { cause: error }) }
}
function tempFile(dir, contents) {
  const temp = join(dir, `.tmp-${randomUUID()}`)
  const fd = openSync(temp, 'wx', 0o600)
  try { writeFileSync(fd, contents, 'utf8') } catch (error) { try { unlinkSync(temp) } catch {} throw error } finally { closeSync(fd) }
  return temp
}
function atomicWrite(dir, destination, contents) {
  const temp = tempFile(dir, contents)
  try { renameSync(temp, destination) } finally { try { unlinkSync(temp) } catch (e) { if (e.code !== 'ENOENT') throw e } }
}
function validateSession(session) {
  if (!Object.hasOwn(session, 'currentId') || (session.currentId !== null && (typeof session.currentId !== 'string' || !validId.test(session.currentId)))) throw new Error('Invalid session currentId.')
  if (!Object.hasOwn(session, 'comparison') || !Object.hasOwn(session, 'savedAt')) throw new Error('Invalid session: comparison and savedAt are required.')
}

export function createStore(directory, {sessionFile = 'session.json'} = {}) {
  if (!/^session(?:-[A-Za-z0-9_-]+)?\.json$/.test(sessionFile)) throw new Error('Invalid session filename.')
  if (typeof directory !== 'string' || !directory) throw new Error('Storage directory is required.')
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  chmodSync(directory, 0o700)
  const runs = join(directory, 'runs'), artifacts = join(directory, 'artifacts')
  for (const path of [runs, artifacts]) { mkdirSync(path, { recursive: true, mode: 0o700 }); chmodSync(path, 0o700) }
  const runPath = runId => join(runs, `${id(runId)}.json`)
  const artifactDir = runId => join(artifacts, id(runId))
  const artifactPath = (runId, nodeId) => join(artifactDir(runId), `${id(nodeId)}.json`)
  function loadRun(runId) {
    return read(runPath(runId), 'run', value => { if (value.id !== runId) throw new Error('Run identifier does not match its filename.') })
  }
  const interviews = join(directory,'interviews')
  return {
    loadInterview(key) { return read(join(interviews,id(key)+'.json'),'interview') },
    saveInterview(draft) {
      mkdirSync(interviews,{recursive:true,mode:0o700})
      atomicWrite(interviews,join(interviews,id(draft.id)+'.json'),encode(draft,'interview'))
    },
    saveRun(run) {
      object(run, 'run')
      const path = runPath(run.id)
      read(path, 'run', value => { if (value.id !== run.id) throw new Error('Run identifier does not match its filename.') })
      atomicWrite(runs, path, encode(run, 'run'))
    },
    loadRun,
    listSelectionComparisons(runId) {
      const dir=artifactDir(runId);
      let files;
      try {files=readdirSync(dir)} catch(error) {if(error.code==='ENOENT')return [];throw error}
      return files.filter(file=>/^selection-pair-[a-f0-9]{28}\.json$/.test(file)).map(file=>read(join(dir,file),'selection comparison'))
    },
    listReviewedPairs(runId) {
      const dir=artifactDir(runId);
      let files;
      try {files=readdirSync(dir)} catch(error) {if(error.code==='ENOENT')return [];throw error}
      return files.filter(file=>/^outside-pair-[a-f0-9]+\.json$/.test(file)).map(file=>read(join(dir,file),'independent comparison'))
    },
    listBrowserRechecks(runId) {
      let entries;
      try {entries=readdirSync(artifactDir(runId),{withFileTypes:true})} catch(error) {if(error.code==='ENOENT')return [];throw error}
      return entries.filter(e=>e.isFile() && /^browser-recheck-[a-zA-Z0-9_-]+\.json$/.test(e.name))
        .map(e=>read(artifactPath(runId,e.name.slice(0,-5)),'browser recheck')).sort((a,b)=>a.id.localeCompare(b.id))
    },
    listRuns() {
      const summaries = []
      for (const entry of readdirSync(runs, { withFileTypes: true })) {
        if (!entry.isFile() || !/^[A-Za-z0-9_-]+\.json$/.test(entry.name)) continue
        const run = loadRun(entry.name.slice(0, -5))
        if (run) summaries.push({
          id: run.id, brief: run.brief, createdAt: run.createdAt, mode: run.mode,
          workflow: run.workflow, status: run.status, outputCount: run.outputIds?.length ?? 0,
        })
      }
      return summaries.sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? '') || a.id.localeCompare(b.id))
    },
    saveArtifact(runId, nodeId, artifact) {
      const path = artifactPath(runId, nodeId)
      const content = encode(artifact, 'artifact')
      const proposed = JSON.parse(content)
      const existing = read(path, 'artifact')
      if (existing !== null) {
        if (!isDeepStrictEqual(existing, proposed)) throw new Error('Artifact is immutable and already exists with different content.')
        return
      }
      // A hard link installs the completed temp file atomically and refuses to
      // replace an artifact created by a competing process.
      const dir = artifactDir(runId)
      mkdirSync(dir, { recursive: true, mode: 0o700 }); chmodSync(dir, 0o700)
      const temp = tempFile(dir, content)
      try {
        try { linkSync(temp, path) } catch (error) {
          if (error.code !== 'EEXIST') throw error
          const raced = read(path, 'artifact')
          if (!isDeepStrictEqual(raced, proposed)) throw new Error('Artifact is immutable and already exists with different content.')
        }
      } finally { unlinkSync(temp) }
    },
    loadArtifact(runId, nodeId) { return read(artifactPath(runId, nodeId), 'artifact') },
    saveSession(session) {
      object(session, 'session'); validateSession(session)
      read(join(directory, sessionFile), 'session', validateSession)
      atomicWrite(directory, join(directory, sessionFile), encode(session, 'session'))
    },
    loadSession() { return read(join(directory, sessionFile), 'session', validateSession) }
  }
}
