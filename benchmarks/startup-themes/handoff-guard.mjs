// Kept outside the controller's process group. A closed private IPC pipe
// releases the exact polling managers the controller had suspended.
import {execFileSync} from 'node:child_process';
const stopped=new Map();
process.on('message',row=>{
  if(row.held)stopped.set(row.pid,row.identity);else stopped.delete(row.pid);
  process.send({ack:row.pid});
});
process.on('disconnect',()=>{
  for(const [pid,identity] of stopped){
    try {
      const current=execFileSync('ps',['-p',String(pid),'-o','lstart=,command='],{encoding:'utf8'}).trim();
      if(current===identity)process.kill(pid,'SIGCONT');
    }catch{}
  }
});
