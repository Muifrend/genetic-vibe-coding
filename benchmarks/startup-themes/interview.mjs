import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

async function operatorReply(theme, draft, signal) {
  const model = process.env.JUDGE_MODEL || 'gpt-6.1-terra';
  const response = await fetch('https://api.openai.com/v1/chat/completions', {
    method:'POST',redirect:'error',signal:AbortSignal.any([signal,AbortSignal.timeout(180000)]),
    headers:{Authorization:'Bearer '+(process.env.OPENAI_API_KEY || process.env.OPEN_AI_API_KEY),'Content-Type':'application/json'},
    body:JSON.stringify({model,max_completion_tokens:650,messages:[
      {role:'system',content:'Play the operator in a short product interview. Answer the current question directly in conversational first person in at most four sentences. Use the notes as your preferences. Volunteer workflow requirements that have not yet been discussed, especially fields, calculations and state changes. If asked about an unspecified choice, choose a simple local-browser version. Be specific, do not invent integrations, and do not ask another question.'},
      {role:'user',content:JSON.stringify({notes:theme.persona,opening:theme.brief,conversation:draft.conversation,currentQuestion:draft.question})}
    ]})
  });
  if (!response.ok) throw new Error('Interview participant returned HTTP '+response.status);
  const data=await response.json();
  const answer=data.choices?.[0]?.message?.content?.trim();
  if (!answer || answer.length>2000) throw new Error('Interview participant returned an unusable answer.');
  return {answer,model,usage:data.usage,requestId:response.headers.get('x-request-id'),completionId:data.id};
}

async function submit(page,path,action) {
  const [response]=await Promise.all([
    page.waitForResponse(r=>new URL(r.url()).pathname===path && r.request().method()==='POST',{timeout:390000}),action()
  ]);
  const body=await response.json();
  if (!response.ok()) throw new Error(body.error || path+' returned HTTP '+response.status());
  return body;
}

export async function interviewAndLaunch({page,origin,theme,receipt,save,dir,settings,signal,interviewOnly}) {
  if (receipt.interviewId) {
    const saved={id:receipt.interviewId,workflow:'genetic',measured:false};
    await page.addInitScript(({saved,origin})=>{
      if(location.origin===origin)sessionStorage.setItem('gvc-interview',JSON.stringify(saved));
    },{saved,origin});
  }
  await page.goto(origin);
  let draft;
  if(receipt.interviewId) {
    draft=(await (await page.request.get(origin+'/api/interviews/'+encodeURIComponent(receipt.interviewId))).json()).interview;
    if(!draft || draft.brief!==theme.brief)throw new Error('Could not restore the saved interview for this theme.');
  } else {
    await page.locator('#emptyBrief').fill(theme.brief);
    draft=(await submit(page,'/api/interviews',()=>page.locator('#emptyBuild').click())).interview;
    receipt.interviewId=draft.id;
    await save();
  }
  for (;;) {
    if(!draft?.question)break;
    signal.throwIfAborted();
    await page.locator('#answerField:visible').waitFor();
    await page.waitForFunction(q=>document.querySelector('#questionText')?.textContent===q,draft.question);
    const operator=await operatorReply(theme,draft,signal);
    receipt.operatorCalls.push({...operator,question:draft.question});
    await save();
    await page.locator('textarea[name=answer]').fill(operator.answer);
    const button=draft.conversation.length>=2 ? '#draftSpec' : '#launch';
    draft=(await submit(page,'/api/interviews',()=>page.locator(button).click())).interview;
    receipt.transcript=draft.conversation;
    await save();
  }
  if(!draft.conversation.length)throw new Error('The interviewer proposed criteria without asking a question.');
  receipt.transcript=draft.conversation;
  receipt.interviewUsage=draft.usage;
  await page.locator('#reviewSpec:visible').waitFor();
  await page.waitForFunction(criteria=>document.querySelector('#reviewSpec textarea')?.value===criteria.join('\n'),draft.criteria);
  receipt.confirmedCriteria=(await page.locator('#reviewSpec textarea').inputValue()).split('\n');
  if(Object.keys(settings).length) {
    await page.locator('#configDetails summary').click();
    for(const [name,value] of Object.entries(settings))await page.locator('#runForm input[name="'+name+'"]').fill(String(value));
  }
  await page.screenshot({path:join(dir,'interview.png')});
  await writeFile(join(dir,'interview.json'),JSON.stringify({brief:theme.brief,conversation:draft.conversation,criteria:receipt.confirmedCriteria,assumptions:draft.assumptions,usage:draft.usage},null,2));
  await save();
  if(interviewOnly)return null;
  const {run}=await submit(page,'/api/runs',()=>page.locator('#launch').click());
  if(run.interview?.id!==draft.id)throw new Error('The launched run does not identify the confirmed interview.');
  receipt.runId=run.id;
  receipt.config=run.config;
  await save();
  return run;
}
