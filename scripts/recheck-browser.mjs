import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { createStore } from '../lib/storage.mjs';

const [runId,nodeId,artifactKey,revision,...words]=process.argv.slice(2),reason=words.join(' ');
if(!runId || !nodeId || !artifactKey || !/^[a-z0-9][a-z0-9-]{0,62}$/i.test(revision || '') || !reason || reason.length>1000)
  throw new Error('Usage: node scripts/recheck-browser.mjs RUN_ID NODE_ID ARTIFACT_KEY VERIFIER_REVISION "reason for this targeted recheck"');
const store=createStore(resolve(process.env.GVC_DATA_DIR||'.gvc')),run=store.loadRun(runId);
const node=run?.nodes?.find(n=>n.id===nodeId),prior=node?.iterations?.find(i=>i.artifactKey===artifactKey);
if(run?.status!=='running' || !prior?.evaluationKey || store.loadArtifact(runId,artifactKey)?.runtime?.kind!=='web')
  throw new Error('Choose a previously evaluated browser source in the active run.');
const id=createHash('sha256').update(runId+'/'+nodeId+'/'+artifactKey+'/'+revision).digest('hex').slice(0,24),key='browser-recheck-'+id;
if(!store.loadArtifact(runId,key)) store.saveArtifact(runId,key,{id,runId,nodeId,artifactKey,revision,reason});
console.log(JSON.stringify({id,nodeId,artifactKey,revision,queued:!node.rechecks?.some(r=>r.id===id)}));
