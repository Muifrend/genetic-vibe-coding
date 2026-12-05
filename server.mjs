import http from 'node:http'
import { randomUUID } from 'node:crypto'
import { readFile,readdir,access } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { resolve, join } from 'node:path'
import { applyHeldOutReview, applyReviewFailures } from './lib/independent-review.mjs'
import { selectCandidates } from './lib/diversity.mjs'
import { restoreSelectionComparisons } from './lib/selection-comparison.mjs'
import { createStore } from './lib/storage.mjs'
import { liveProgress } from './lib/run-progress.mjs'
import { createPreviewPool,linkedProjectShell } from './lib/previews.mjs'
import { createCandidateArchive } from './lib/archive.mjs'
import { interview, providerCapabilities, RetryableProviderError } from './lib/providers.mjs'
import { defaults, newRun, executeRun, bestParents } from './lib/search.mjs'
import { createComparison, assertTrialAllowed, attachTrial, applyEffort, snapshotComparison } from './lib/effort.mjs'

const root = fileURLToPath(new URL('.', import.meta.url))
const assets = { '/model-identity.js': ['model-identity.js', 'text/javascript; charset=utf-8'], '/model-badges.css': ['model-badges.css', 'text/css; charset=utf-8'], '/': ['index.html', 'text/html; charset=utf-8'], '/index.html': ['index.html', 'text/html; charset=utf-8'], '/app.js': ['app.js', 'text/javascript; charset=utf-8'], '/style.css': ['style.css', 'text/css; charset=utf-8'] }
const clone = value => structuredClone(value)
const safeId = /^[A-Za-z0-9_-]+$/

// This service accepts injected storage, previews, clock and executor for socket-free tests.
export async function createService({ store = createStore(process.env.GVC_DATA_DIR || join(root, '.gvc'), {sessionFile:process.env.GVC_SESSION_FILE}), previews, origin = 'http://127.0.0.1:4173', capabilities = providerCapabilities, execute = executeRun, now = Date.now, testOverrides = {}, heartbeatMs = 5000 } = {}) {
  const expected = new URL(origin)
  if (!['127.0.0.1', 'localhost'].includes(expected.hostname) || expected.protocol !== 'http:') throw new Error('Dashboard must use a loopback HTTP origin.')
  previews ||= createPreviewPool({ dashboardOrigin: expected.origin })
  // A separately opened product must stay usable when the dashboard switches runs.
  const linkedPreviews=createPreviewPool({dashboardOrigin:expected.origin})
  let comparison = createComparison(), current = null, active = null, backgroundError = null, closed = false
  let previewQueue = Promise.resolve()
  const withPreviews = operation => {
    const next = previewQueue.then(operation)
    previewQueue = next.catch(() => {})
    return next
  }
  const saveSession = () => store.saveSession({ currentId: current?.id || null, comparison, savedAt: now() })
  const persist = run => { store.saveRun(run); saveSession() }
  const session = store.loadSession()
  if (session) {
    comparison = session.comparison
    if (!comparison?.arms?.standard?.phases || !comparison?.arms?.genetic?.phases || !Array.isArray(comparison.order)) throw new Error('Stored comparison is invalid; preserve the data and repair it before restarting.')
    if (comparison.active) {
      const checkpoint = Math.max(comparison.active.startedAt, Number(session.savedAt))
      if (!Number.isFinite(checkpoint)) throw new Error('Stored timer checkpoint is invalid.')
      applyEffort(comparison, { workflow: comparison.active.workflow, action: 'pause' }, checkpoint)
    }
    if (session.currentId) {
      const saved = store.loadRun(session.currentId)
      if (!saved) throw new Error('Stored current run is missing; preserve the data and repair it before restarting.')
      if (saved.mode === 'live') current = saved
    }
    if (current) {
      if (!Array.isArray(current.nodes) || !Array.isArray(current.previewIds) || !Array.isArray(current.outputIds)) throw new Error('Stored current run is invalid.')
      if (current.status === 'running' && !current.config?.cycleLevels) {
        current.status = 'stopped'; current.message = 'Interrupted by server restart. Existing results remain available.'; current.finishedAt = new Date(now()).toISOString()
        for (const n of current.nodes) if (['queued','building','checking'].includes(n.status)) { n.status = 'stopped'; n.reason = 'Interrupted by server restart.' }
        store.saveRun(current)
      }
      await restore(current)
    }
    saveSession()
  }
  async function restore(run) {
    for (const node of run.nodes || []) {
      node.previewUrl = null
      if (!node.sourceUrl) continue
      const artifact = store.loadArtifact(run.id, node.artifactKey || node.id)
      if (!artifact) { node.reason = 'The stored candidate artifact is unavailable.'; continue }
      if (artifact.type === 'project') {
        node.runtime = artifact.runtime
        node.instructions = artifact.instructions
        if (artifact.runtime?.kind !== 'web') {
          node.previewUnavailable = `This ${artifact.runtime.kind} project runs outside a browser. Download its source and follow the included instructions.`
          continue
        }
      }
      try { node.previewUrl = await previews.ensure(run.id, node.artifactKey || node.id, artifact) }
      catch { node.reason = 'The local preview could not be started.' }
    }
    run.previewIds = (run.previewIds || []).filter(id => run.nodes.some(n => n.id === id && n.previewUrl))
    return run
  }
  function reviewedRun(run) {
    if(run && applyReviewFailures(run,store)) {
      run.previewIds=selectCandidates(run.nodes.filter(n=>n.previewUrl),3).map(n=>n.id)
      if(run.status!=='running') {
        run.outputIds=selectCandidates(run.nodes,run.config.outputs).map(n=>n.id)
        if(run.status==='complete' && run.outputIds.length<run.config.outputs) {
          run.reviewInvalidated=true;run.status='failed';run.message='An independent review reproduced a defect. '+run.outputIds.length+' outputs still qualify.'
        }
      }
    }
    return liveProgress(run)
  }
  function state() { return { workspaceVersion: 3, run: reviewedRun(current), comparison: snapshotComparison(comparison, now()), capabilities: capabilities(), defaults } }
  const interviewBusy=new Set()
  async function interviewTurn(body) {
    if (!body || typeof body!=='object') throw new Error('Enter a project brief.')
    let draft
    if (body.id) {
      if (typeof body.id!=='string' || !safeId.test(body.id)) throw new Error('Invalid interview.')
      draft=store.loadInterview(body.id)
      if (!draft || draft.version!==body.version) throw new Error('This interview changed. Reopen it before replying.')
      if (interviewBusy.has(draft.id)) throw new Error('The interviewer is already responding.')
      if (!draft.question) throw new Error('The brief is ready to confirm.')
      if (!body.draft && (typeof body.answer!=='string' || !body.answer.trim() || body.answer.length>2000)) throw new Error('Enter your answer or review the brief.')
      if (body.answer?.trim()) draft.conversation.push({question:draft.question,answer:body.answer.trim()})
    } else {
      if (typeof body.brief!=='string' || !body.brief.trim() || body.brief.length>6000) throw new Error('Enter a brief of up to 6000 characters.')
      draft={id:randomUUID(),version:0,brief:body.brief.trim(),conversation:[],usage:[]}
    }
    interviewBusy.add(draft.id)
    try {
      const args={...draft,draft:body.draft===true || draft.conversation.length>=8,onUsage:u=>draft.usage.push({...u,nodeId:'interview'})}
      let reply
      try {reply=await interview(args)} catch(error) {
        if (!(error instanceof RetryableProviderError)) throw error
        reply=await interview({...args,correction:error.correction})
      }
      Object.assign(draft,reply,{version:draft.version+1})
      store.saveInterview(draft)
      return draft
    } finally {interviewBusy.delete(draft.id)}
  }
  function prepareRun(input) {
    const options = { workflow: 'genetic', trackEffort: input.mode === 'live', ...input, mode: 'live' }
    if (input.parentRunId === undefined && input.revision === undefined && input.parentNodeId === undefined) {
      if (!input.interviewId) {
        if (input.continueRunId) throw new Error('Confirm the brief before continuing saved candidates.')
        if (options.trackEffort && comparison.brief && options.brief===comparison.brief) {
          const run=newRun({...options,brief:'Paired specification'})
          run.brief=comparison.brief
          return {run}
        }
        return {run:newRun(options)}
      }
      const draft=store.loadInterview(input.interviewId)
      if (!draft || draft.question || draft.version!==input.interviewVersion) throw new Error('Review and confirm the completed interview.')
      const run=newRun({...options,brief:draft.brief,criteria:input.criteria ?? draft.criteria})
      run.interview={...draft,confirmedAt:new Date(now()).toISOString()}
      run.brief=[draft.brief,...draft.conversation.map(x=>x.question+'\n'+x.answer),
        draft.assumptions.length?'Confirmed assumptions\n'+draft.assumptions.join('\n'):''].filter(Boolean).join('\n\n')
      run.interview.confirmedCriteria=[...run.criteria]
      run.usage.push(...draft.usage)
      if (input.continueRunId) {
        if (run.trackEffort || run.workflow!=='genetic') throw new Error('Choose an unmeasured genetic build to continue saved candidates.')
        const previous=store.loadRun(input.continueRunId)
        if (!previous || previous.status==='running' || previous.mode!=='live') throw new Error('Choose a finished live run.')
        const seedSources=bestParents(previous.nodes).map(node=>({node,source:store.loadArtifact(previous.id,node.artifactKey || node.id)})).filter(s=>s.source?.type==='project')
        if (!seedSources.length) throw new Error('No saved source is available for continuation.')
        run.continuation={runId:previous.id,seeds:seedSources.map(s=>s.node.id)}
        return {run,seedSources}
      }
      return {run}
    }
    if (typeof input.parentRunId !== 'string' || !safeId.test(input.parentRunId) ||
        typeof input.revision !== 'string' || !input.revision.trim() || input.revision.length > 6000) {
      throw new Error('Choose a previous build and enter a change of up to 6000 characters.')
    }
    if (input.trackEffort === true) throw new Error('Start a separate build to revise a measured project.')
    const parent = store.loadRun(input.parentRunId)
    if (parent?.mode !== 'live' || parent.status === 'running') throw new Error('Choose a finished build to revise.')
    const savedSources = parent.nodes.filter(node => node.sourceUrl)
    const nodeId = input.parentNodeId ?? parent.outputIds[0] ?? savedSources.at(-1)?.id
    const node = savedSources.find(item => item.id === nodeId)
    if (nodeId !== undefined && !node) throw new Error('The selected implementation is unavailable.')
    const initialSource = node && store.loadArtifact(parent.id, node.artifactKey || node.id)
    if (node && initialSource?.type !== 'project') throw new Error('This implementation has no editable project source.')
    const request = input.revision.trim()
    const {depth:previousDepth,...inherited}=parent.config
    // A new revision uses the current search cycle, including for a legacy fixed-depth parent.
    if (previousDepth!=null && !parent.config.cycleLevels) {
      delete inherited.maxCandidates; delete inherited.timeoutSeconds; delete inherited.branches
    }
    const run = newRun({ ...inherited, ...options, brief: request, workflow: input.workflow ?? parent.workflow,
      trackEffort: false, preset: 'custom', criteria: input.criteria ?? [] })
    // Re-plan the checks against the edited brief. Earlier acceptance criteria
    // may include user-entered details that were never in the original prompt.
    const priorRequirements = parent.criteria.filter(text => !parent.brief.includes(text))
    const brief = [parent.brief, priorRequirements.length && 'Previous acceptance criteria:\n' + priorRequirements.join('\n'),
      'Requested change (overrides earlier requirements where they conflict):\n' + request].filter(Boolean).join('\n\n')
    if (brief.length > 48_000) throw new Error('The combined specification exceeds 48,000 characters. Start a new project with a consolidated brief.')
    run.brief = brief
    run.revision = { runId: parent.id, nodeId: node?.id ?? null, label: node?.label ?? null, request }
    run.turns = [...(parent.turns ?? []), { runId: parent.id, request: parent.revision?.request ?? parent.brief, outputCount: parent.outputIds.length }]
    return { run, initialSource }
  }
  async function launch(input, recovery=null) {
    if (closed) throw new Error('Server is shutting down.')
    if (active) throw new Error('A run is already active.')
    if (!input || typeof input !== 'object' || Array.isArray(input) || (input.mode !== undefined && input.mode !== 'live')) {
      throw new Error('Submit a project brief to start a live build.')
    }
    const { run, initialSource, seedSources } = recovery || prepareRun(input)
    const provider = capabilities()
    if (!provider.live) throw new Error(provider.reason || 'Configure model access to start a build.')
    if (run.trackEffort) assertTrialAllowed(comparison, run)
    if (run.trackEffort && comparison.brief !== null) {
      const pairedId = comparison.arms.standard.runId || comparison.arms.genetic.runId
      const paired = pairedId && (current?.id === pairedId ? current : store.loadRun(pairedId))
      if (pairedId && !paired) throw new Error('The paired trial is missing; preserve the data and repair it before starting another run.')
      const frozenPreset = comparison.preset ?? paired?.preset ?? 'civic'
      if (frozenPreset !== run.preset) throw new Error('Both trials must use the same frozen project type.')
    }
    // Claim the run before yielding so another request cannot pass the guard.
    const previousComparison = clone(comparison)
    if (run.trackEffort && !recovery) {
      attachTrial(comparison, run, now())
      comparison.preset = run.preset
    }
    const oldId = current?.id
    const previous = current
    current = run
    const controller = new AbortController()
    const task = { run, controller, job: null }
    active = task
    try { persist(run) } catch (error) { current = previous; comparison = previousComparison; active = null; throw error }
    task.job = withPreviews(async () => {
      if (oldId && oldId !== run.id) await previews.closeRun?.(oldId)
    }).then(() => {
      controller.signal.throwIfAborted()
      return execute(run, { store, previews, initialSource, seedSources, changed: persist, controller, ...testOverrides })
    }).catch(error => {
      run.status = controller.signal.aborted ? 'stopped' : 'failed'
      run.message = error.message; run.finishedAt = new Date(now()).toISOString()
    }).finally(() => {
      try {
        const arm = comparison.arms[run.workflow]
        if (run.trackEffort && arm.runId === run.id) arm.cost = clone(run.cost)
        persist(run)
      } catch (error) { backgroundError = error.message }
      if (active === task) active = null
    })
    return run
  }
  async function resume() {
    if (current?.status!=='running' || !current.config?.cycleLevels || active) return
    try {
      const previous=current.continuation && store.loadRun(current.continuation.runId)
      const seedSources=(current.continuation?.seeds||[]).map(id=>{
        const node=previous?.nodes.find(n=>n.id===id)
        return {node,source:node && store.loadArtifact(previous.id,node.artifactKey || id)}
      }).filter(seed=>seed.source)
      const revision=current.revision?.nodeId && store.loadRun(current.revision.runId)?.nodes.find(n=>n.id===current.revision.nodeId)
      const initialSource=revision && store.loadArtifact(current.revision.runId,revision.artifactKey || revision.id)
      await launch({}, {run:current,seedSources,initialSource})
    } catch(error) {
      current.status='blocked';current.message='Could not resume this build. '+error.message;persist(current)
    }
  }
  // This is an in-process worker operation. It is intentionally absent from the HTTP router.
  async function continueAfterReview({runId,failures=[],pairs=[]}) {
    if(!current || current.id!==runId) throw new Error('The held-out report does not belong to this worker.');
    if(current.status==='running') throw new Error('Wait for selection before submitting held-out findings.');
    if(active) await active.job;
    if(current.status!=='complete' && !current.reviewInvalidated) return {status:current.status,outputIds:current.outputIds};
    if(!current.config.cycleLevels) return {status:current.status,outputIds:current.outputIds};
    applyHeldOutReview(current,store,{failures,pairs});
    delete current.reviewInvalidated;
    if(current.outputIds.length===current.config.outputs) {
      current.status='complete';current.message=current.outputIds.length+' distinct outputs qualify after independent review.';
      persist(current);return {status:current.status,outputIds:current.outputIds};
    }
    const cfg=current.config;
    const limit=cfg.maxCandidates && current.nodes.length>=cfg.maxCandidates ? 'candidate limit' :
      cfg.timeoutSeconds && now()-Date.parse(current.createdAt)>=cfg.timeoutSeconds*1000 ? 'time limit' :
      cfg.maxUsd && current.cost.knownUsd>=cfg.maxUsd ? 'cost limit' : '';
    if(limit) {
      current.status='stopped';current.message='Configured '+limit+' reached. '+current.outputIds.length+' outputs still qualify after independent review.';
      persist(current);return {status:current.status,outputIds:current.outputIds};
    }
    current.status='running';delete current.finishedAt;
    current.message='Continuing the same search after held-out browser review.';
    persist(current);
    await resume();
    return {status:current.status,outputIds:current.outputIds};
  }
  async function getRun(runId) {
    if (!safeId.test(runId)) throw new Error('Invalid run identifier.')
    if (closed) throw new Error('Server is shutting down.')
    if (current?.id===runId) return reviewedRun(current)
    const run=store.loadRun(runId)
    if (run?.mode!=='live') return null
    restoreSelectionComparisons(run,store)
    for(const node of run.nodes) {
      const browser=node.runtime?.kind==='web' || (!node.runtime && node.previewUrl)
      node.previewUrl=browser && node.sourceUrl ? expected.origin+'/api/runs/'+run.id+'/nodes/'+node.id+'/preview' : null
    }
    return reviewedRun(run)
  }
  async function effort(body) {
    if (body?.action === 'reset' && active?.run.trackEffort && active.run.workflow === body.workflow) throw new Error('Stop the active trial before resetting this arm.')
    if ((body?.action === 'start' && body.phase === 'review') || body?.action === 'verdict') {
      const runId = comparison.arms?.[body.workflow]?.runId
      const trial = runId && (current?.id === runId ? current : store.loadRun(runId))
      if (!trial || !['complete', 'failed', 'stopped','blocked'].includes(trial.status)) throw new Error('Wait until the attached trial has finished before reviewing it.')
    }
    const next = clone(comparison)
    applyEffort(next, body, now())
    if (!next.arms.standard.runId && !next.arms.genetic.runId) next.preset = null
    comparison = next; saveSession()
    return snapshotComparison(comparison, now())
  }
  const timer = heartbeatMs > 0 ? setInterval(() => { try { if (comparison.active) saveSession() } catch (error) { backgroundError = error.message } }, heartbeatMs) : null
  timer?.unref()
  async function handle(request) {
    const { method = 'GET', url = '/', headers = {}, body } = request
    const host = headers.host
    if (host !== expected.host && !(expected.hostname === '127.0.0.1' && host === `localhost:${expected.port}`)) return { status: 403, body: { error: 'Invalid Host header.' } }
    if (host !== expected.host) {
      if (method !== 'GET' || !url.startsWith('/') || url.startsWith('//')) return { status: 403, body: { error: 'Use the canonical loopback origin.' } }
      return { status: 308, body: '', headers: { Location: expected.origin + url } }
    }
    if (method === 'POST') {
      if (headers.origin !== `http://${host}`) return { status: 403, body: { error: 'Invalid request origin.' } }
      if (!/^application\/json(?:\s*;|$)/i.test(headers['content-type'] || '')) return { status: 415, body: { error: 'Expected application/json.' } }
    }
    let pathname
    try { pathname = new URL(url, expected.origin).pathname } catch { return { status: 400, body: { error: 'Invalid URL.' } } }
    try {
      if (backgroundError) throw new Error('Persistence failed: ' + backgroundError)
      if (method === 'GET' && pathname === '/api/state') return { status: 200, body: state() }
      if (method === 'GET' && pathname === '/api/runs') {
        const trialRoot=join(process.env.GVC_DATA_DIR || join(root,'.gvc'),'trials')
        const directories=await readdir(trialRoot,{withFileTypes:true}).catch(error=>{if(error.code==='ENOENT')return [];throw error})
        const galleries=(await Promise.all(directories.filter(dir=>dir.isDirectory() && /^[A-Za-z0-9_-]{1,64}$/.test(dir.name)).map(async dir=>{
          try {await access(join(trialRoot,dir.name,'gallery.html'));return {name:dir.name,url:'/trials/'+dir.name+'/gallery.html'}} catch {return null}
        }))).filter(Boolean)
        return {status:200,body:{runs:store.listRuns().filter(run=>run.mode==='live'),galleries}}
      }
      if (method === 'POST' && pathname === '/api/interviews') return {status:200,body:{interview:await interviewTurn(body)}}
      const interviewPath=/^\/api\/interviews\/([A-Za-z0-9_-]+)$/.exec(pathname)
      if (method==='GET' && interviewPath) {
        const interview=store.loadInterview(interviewPath[1])
        return interview?{status:200,body:{interview}}:{status:404,body:{error:'Interview not found.'}}
      }
      if (method === 'POST' && pathname === '/api/runs') return { status: 201, body: { run: await launch(body) } }
      if (method === 'POST' && pathname === '/api/stop') { if (!active) throw new Error('No active run.'); active.controller.abort(new Error('Stopped by the user.')); return { status: 200, body: { ok: true } } }
      if (method === 'POST' && pathname === '/api/effort') return { status: 200, body: { comparison: await effort(body) } }
      const product=/^\/api\/runs\/([A-Za-z0-9_-]+)\/nodes\/([A-Za-z0-9_-]+)(?:\/versions\/([1-9][0-9]*))?\/(preview|observations|followup-observations|opening\.jpg|working\.jpg|source\.tar)$/.exec(pathname)
      if(method==='GET' && product) {
        const [,runId,nodeId,version,asset]=product
        const node=store.loadRun(runId)?.nodes?.find(n=>n.id===nodeId)
        if(!node) return {status:404,body:{error:'Candidate not found.'}}
        const attempt=version && node.iterations?.find(a=>a.attempt===Number(version))
        const key=version ? (attempt?.artifactKey || (node.artifactKey===nodeId+'-v'+version ? node.artifactKey : null)) : node.artifactKey || nodeId
        if(!key) return {status:404,body:{error:'Candidate version unavailable.'}}
        if(asset==='observations' || asset==='followup-observations' || asset.endsWith('.jpg')) {
          const assessment=attempt || node
          const proofKey=asset==='followup-observations' ? assessment.followupEvidence?.proofKey :
            attempt?.proofKey || (key===(node.artifactKey||node.id) && node.proofKey) || 'evidence-'+key
          const proof=proofKey && store.loadArtifact(runId,proofKey)
          if(asset.endsWith('.jpg')){
            const workingView=assessment.visualReview?.workingView
            const index=asset==='opening.jpg' ? 0 : assessment.visualReview?.ready && workingView>1 ? proof?.views?.indexOf(workingView) : -1
            const frame=proof?.screenshots?.[index]
            return frame ? {status:200,body:Buffer.from(frame,'base64'),headers:{'Content-Type':'image/jpeg',...(proof.views?.[index] && {'X-Observation-View':String(proof.views[index])})}} : {status:404,body:{error:'Reviewed screen unavailable.'}}
          }
          return proof?{status:200,body:proof}:{status:404,body:{error:'Observations unavailable.'}}
        }
        const artifact=store.loadArtifact(runId,key)
        if(!artifact) return {status:404,body:{error:'Candidate source unavailable.'}}
        if(asset==='preview') {
          if(artifact.type==='project' && artifact.runtime?.kind!=='web') return {status:404,body:{error:'This candidate has no browser preview.'}}
          const location=await linkedPreviews.ensure(runId,key,artifact)
          if(artifact.type==='project')return linkedProjectShell({runId,nodeId:key,artifact,previewOrigin:location,dashboardOrigin:expected.origin})
          return {status:302,headers:{Location:location,'Cache-Control':'no-store'},body:''}
        }
        return {status:200,body:createCandidateArchive(artifact,{scope:runId+':'+key}),headers:{'Content-Type':'application/x-tar','Content-Disposition':'attachment; filename="candidate-'+key+'.tar"'}}
      }
      const found = /^\/api\/runs\/([A-Za-z0-9_-]+)$/.exec(pathname)
      if (method === 'GET' && found) { const run = await getRun(found[1]); return run ? { status: 200, body: { run } } : { status: 404, body: { error: 'Run not found.' } } }
      const trialAsset=/^\/trials\/([a-zA-Z0-9_-]{1,64})\/(gallery\.html|[a-z0-9-]+\/attempt-[1-9][0-9]*\/(?:interview\.png|interview\.json|receipt\.json|(?:independent|manual-review)\/(?:[a-zA-Z0-9_-]+\/){0,4}[a-zA-Z0-9_-]+\.(?:md|json|png|jpg)|b[0-9]+\/(?:b[0-9]+-v[1-9][0-9]*\/(?:review-[a-zA-Z0-9_-]+\/)?)?(?:[a-zA-Z0-9_-]+\.jpg|workflow\.json)))$/.exec(pathname)
      if(method==='GET' && trialAsset) {
        const mime={html:'text/html; charset=utf-8',png:'image/png',jpg:'image/jpeg',json:'application/json; charset=utf-8',md:'text/plain; charset=utf-8'}
        try {
          const batchDir=join(process.env.GVC_DATA_DIR || join(root,'.gvc'),'trials',trialAsset[1])
          let contents
          if (trialAsset[2]==='gallery.html') {
            await access(join(batchDir,'gallery.html'))
            const {renderGallery}=await import('./benchmarks/startup-themes/gallery.mjs')
            contents=Buffer.from(await renderGallery({batchDir,dashboard:expected.origin,batch:trialAsset[1]}))
          } else contents=await readFile(join(batchDir,trialAsset[2]))
          return {status:200,body:contents,headers:{'Content-Type':mime[pathname.split('.').at(-1)]}}
        } catch(error) {if(error.code!=='ENOENT') throw error;return {status:404,body:{error:'Trial artifact unavailable.'}}}
      }
      if (method === 'GET' && Object.hasOwn(assets, pathname)) { const [file, type] = assets[pathname]; return { status: 200, body: await readFile(join(root, 'public', file)), headers: { 'Content-Type': type } } }
      return { status: 404, body: { error: 'Not found.' } }
    } catch (error) { return { status: 400, body: { error: error.message } } }
  }
  return { handle, resume, continueAfterReview, async close() { closed = true; if (timer) clearInterval(timer); active?.controller.abort(new Error('Server shutting down.')); await active?.job; await previewQueue; await Promise.all([previews.close(),linkedPreviews.close()]); } }
}

export async function startApp({ port = Number(process.env.PORT || 4173), ...options } = {}) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid dashboard port.')
  const origin = `http://127.0.0.1:${port}`
  const service = await createService({ ...options, origin })
  const server = http.createServer(async (req, res) => {
    let body
    if (req.method === 'POST') {
      const chunks = []; let bytes = 0
      try {
        for await (const chunk of req) { bytes += chunk.length; if (bytes > 100_000) { res.writeHead(413); res.end('Request too large'); return } chunks.push(chunk) }
        body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      } catch { res.writeHead(400); res.end('Invalid JSON'); return }
    }
    const result = await service.handle({ method: req.method, url: req.url, headers: req.headers, body })
    const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-src http://127.0.0.1:*; connect-src 'self'; base-uri 'none'; object-src 'none'", ...result.headers }
    const payload = Buffer.isBuffer(result.body) ? result.body : JSON.stringify(result.body)
    if (!headers['Content-Type']) headers['Content-Type'] = 'application/json; charset=utf-8'
    res.writeHead(result.status, headers); res.end(payload)
  })
  try { await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve) }) } catch (error) { await service.close(); throw error }
  await service.resume()
  return { server, service, async close() { await service.close(); await new Promise(resolve => server.close(resolve)) } }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { process.loadEnvFile?.(join(root, '.env')) } catch (error) { if (error.code !== 'ENOENT') throw error }
  startApp().then(({ server }) => console.log(`Genetic Vibe Coding running at http://127.0.0.1:${server.address().port}`)).catch(error => { console.error(error.message); process.exitCode = 1 })
}
