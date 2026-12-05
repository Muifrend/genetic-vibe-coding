import { createServer } from 'node:net';
import { once } from 'node:events';
import { startApp } from '../../server.mjs';

if (!/^session-[\w-]+\.json$/.test(process.env.GVC_SESSION_FILE || '')) throw new Error('A dedicated worker session file is required.');
let app;
for(let attempt=0;attempt<5;attempt++) {
  const reservation=createServer();
  reservation.listen(0,'127.0.0.1');
  await once(reservation,'listening');
  const port=reservation.address().port;
  await new Promise(resolve=>reservation.close(resolve));
  try {app=await startApp({port}); break;}
  catch(error){if(error.code!=='EADDRINUSE'||attempt===4)throw error;}
}
process.send({origin:'http://127.0.0.1:'+app.server.address().port});
process.on('message', async message=>{
  if(message?.kind==='held-out-review'){
    try {
      const result=await app.service.continueAfterReview(message.review);
      process.send({kind:'held-out-result',requestId:message.requestId,result});
    } catch(error){process.send({kind:'held-out-result',requestId:message.requestId,error:error.message});}
    return;
  }
  if(message==='shutdown'){await app.close();process.exit(0);}
});
process.on('disconnect',()=>process.exit(0));
