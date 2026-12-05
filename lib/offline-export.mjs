// Exercise the same static files the user downloads. The temporary server is
// also Chromium's deny-by-default proxy; the only reachable HTTP origin is
// this particular package in its own fresh browser profile.
import http from 'node:http';
import {extname} from 'node:path';
import {projectFiles} from './archive.mjs';

export function offlineRequirement(name) {
  if (!/\b(?:offline|disconnected|air[- ]gapped|without (?:an? |the )?(?:network|internet)(?: connection| access)?)\b/i.test(name)) return false;
  if (/\b(?:need not|does not have to|not required to|cannot|can't|does not work|unsupported)\b.{0,35}\boffline/i.test(name)) return false;
  return /\b(?:usable|available|use|work\w*|function\w*|operat\w*|open\w*|load\w*|run\w*|access\w*|edit\w*|sav\w*|search\w*|creat\w*|retriev\w*|persist\w*|support\w*)\b.{0,75}\b(?:offline|disconnected|air[- ]gapped|without (?:an? |the )?(?:network|internet))\b|\b(?:offline|disconnected|air[- ]gapped)\b.{0,45}\b(?:use|access|work\w*|open\w*|load\w*|edit\w*|sav\w*|search\w*|operat\w*|capab\w*)/i.test(name);
}

const mime={'.html':'text/html','.htm':'text/html','.js':'text/javascript','.mjs':'text/javascript','.css':'text/css','.json':'application/json','.webmanifest':'application/manifest+json','.svg':'image/svg+xml','.txt':'text/plain','.csv':'text/csv','.xml':'application/xml'};
export async function serveOfflineExport(artifact,requirements) {
  const files=projectFiles(artifact);
  const preloaded=requirements.some(c=>/after.{0,30}(?:first|initial|online|load|install)|(?:preload|service.worker|previously (?:opened|visited|loaded|cached)|progressive web app)/i.test(c));
  let origin,disconnected=false;
  const server=http.createServer((req,res)=>{
    let target;
    try {target=new URL(req.url,origin);} catch {res.writeHead(400).end();return;}
    if(target.origin!==origin || req.headers.host!==new URL(origin).host || !['GET','HEAD'].includes(req.method)){
      res.writeHead(403).end();return;
    }
    if(preloaded && disconnected){res.writeHead(503).end();return;}
    let path;
    try{path=decodeURIComponent(target.pathname.slice(1)) || artifact.runtime.entry;}catch{res.writeHead(400).end();return;}
    if(!Object.hasOwn(files,path)){res.writeHead(404).end();return;}
    res.writeHead(200,{'Content-Type':mime[extname(path).toLowerCase()] || 'application/octet-stream',
      'X-Content-Type-Options':'nosniff',
      'Content-Security-Policy':"default-src 'self' data: blob:; script-src 'self' 'unsafe-inline' blob:; style-src 'self' 'unsafe-inline'; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
    });
    res.end(req.method==='HEAD'?undefined:files[path]);
  });
  server.on('connect',(_request,socket)=>socket.destroy());
  server.on('upgrade',(_request,socket)=>socket.destroy());
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  origin='http://127.0.0.1:'+server.address().port;
  return {origin,preloaded,entry:origin+'/'+artifact.runtime.entry.split('/').map(encodeURIComponent).join('/'),
    disconnect(){disconnected=true;},
    async close(){await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});}};
}
