// The opening brief and operator notes are visible to the participant.
// Held-out scenarios below are runner-only and never submitted to the interviewer or builder.
// {key} is a different, reproducible record name on every run and candidate.
export const themes = [
  {
    id: 'data-center', title: 'Data Center Supply Chain',
    brief: 'I buy parts for data-center builds. Build me a usable browser app for spotting shortages before racks go in and tracking the purchase decisions I made.',
    persona: 'I handle rack power and network parts. Give me an editable, named part with demand, stock and confirmed inbound quantities. The shortage is max(0, demand minus stock minus confirmed inbound). Show the computed shortfall together with that part in a saved record. I need to mark it ordered, keep it visible with its new status, and see a few realistic sample parts when I start.',
  },
  {
    id: 'space', title: 'Startups in a World with Cheap Access to Space',
    brief: 'I coordinate rideshare payloads. Give our small launch team a browser app to prepare a payload manifest and see which payloads are ready to fly.',
    persona: 'The unit of work is a named payload with a mass in kilograms. We add a few payloads to a mission, see each mass on the manifest, then mark a payload flight-ready after integration. I need the ready status visible on its record later. Use fictional missions and credible example payloads. This is a coordination app.',
  },
  {
    id: 'experts', title: '$15/hour Experts',
    brief: 'I run short, low-cost office hours with paid experts. Make a browser app to book a session and track what each one costs.',
    persona: 'An organizer books an expert using a free-text topic as the booking name and a duration in minutes. The hourly rate is a flat $15, prorated by the minute. Show the quoted fee in the saved booking, then let us mark a booking complete after the conversation. Include a few believable sample experts. A real checkout is outside this prototype.',
  },
  {
    id: 'robots', title: 'American-Made Robots',
    brief: 'I supervise a domestic assembly line. Build a browser app that helps two shifts hand off robot maintenance work and see what was actually fixed.',
    persona: 'Technicians open a named work order, attach a free-text fault observation and choose a work cell. A technician marks the order repaired after the fix. The next shift should see the title, original fault note and repaired status on that work order. Use credible, fictional work cells and normal plant maintenance sample records.',
  },
  {
    id: 'writing', title: 'LLMs That Write Well',
    brief: 'I edit product copy written with language models. Give me a browser workspace where I can review a draft, revise it, and pick copy I would actually publish.',
    persona: 'An editor names a draft, types the original copy and saves it. Then edit the copy and save an updated version under the same title. A return to the reader or version view should show the updated text. Seed contrasting before-and-after examples with actual prose. The prototype can work locally with supplied drafts.',
  },
  {
    id: 'benefits', title: 'Plaid for Government Benefits',
    brief: 'I operate a benefits data-sharing pilot. Build a browser app where a participant can see which partner has consent to access their data and withdraw that consent.',
    persona: 'Use entirely fictional records. The operator can create a grant for a freely named partner organization, select a scope, and see that grant as active. Revoking it keeps a visible audit record with the partner name and revoked status. A participant should immediately see who can access what without navigating a large policy document.',
  },
  {
    id: 'infrastructure', title: 'Financial Services for Physical Infrastructure',
    brief: 'I administer payments for infrastructure construction projects. Build a browser app that lets our team track milestone payment requests and their approval.',
    persona: 'We record a milestone draw with a free-text name and a dollar amount against a sample project. The register or detail view should show the name and amount. A reviewer can approve a submitted draw and return later to see the approved state. Use fictional projects and amounts; this prototype tracks decisions in one browser.',
  },
  {
    id: 'vertical-models', title: 'Vertical Foundation Models',
    brief: 'I evaluate a vision model for industrial inspection. Give my review team a browser app for tracking disputed predictions and leaving a human-verified defect label.',
    persona: 'A reviewer adds a named inspection sample, records a free-text model prediction, then replaces or supplements it with a free-text human-corrected label. Display the saved sample name and both stages in a review record. Include plausible precision manufacturing examples; the model outputs in this prototype are supplied data.',
  },
  {
    id: 'local-government', title: 'AI for Local Governments',
    brief: 'I run a city service desk. Make a usable browser app for taking resident service requests and showing our staff which issues have been resolved.',
    persona: 'A clerk gives a request a free-text title and a street location. The case list or case detail shows both after saving. The clerk can resolve a case and reopen its details to show the resolved state. Use synthetic addresses and sample requests; triage suggestions can be simple and transparent.',
  },
  {
    id: 'air-gapped', title: 'AI for Air-Gapped Environments',
    brief: 'I maintain a local knowledge library in a disconnected field office. Build a browser app where the next shift can find the current wording of an operational memo.',
    persona: 'An operator enters a named memo with a body, saves it locally, and retrieves it by title. They can revise that body and find the updated wording through the same search. Include a few useful fictional field memos and visible search results. Keep the interface usable without external services or assets.',
  },
  {
    id: 'own-intelligence', title: 'Own Your Own Intelligence',
    brief: 'I run models on my own hardware. Give me a browser app to compare my local model profiles and choose which profile my workspace should use by default.',
    persona: 'I register profiles by a free-text name with their context window in tokens. Show this window on the saved profile and let me activate one profile as the workspace default. Its name and active status must be clear after I return to the profile list. Use realistic sample profiles; managing profile metadata is enough.',
  }
];

// A test step describes both what the participant does and the observable product
// result the independent reviewer must see. Seeded workflows can start by reading.
const step=(task,expect,options={})=>({task,expect,...options});
const cases={
  'data-center':[
    step('Register part {key} with demand 73, stock 19 and confirmed inbound 7. Show the saved part and its shortfall.','The saved part {key} has a computed shortfall of 47 for demand 73, stock 19, and confirmed inbound 7.'),
    step('Record an order quantity of 12, note “Supplier follow-up”, and mark that part ordered. Inspect the saved purchase decision.','The same part is visibly ordered with quantity 12 and note Supplier follow-up; its calculated shortfall remains 47.'),
  ],
  space:[
    step('Create an empty mission named Orbit {key} and a payload named {key} weighing 37 kg. Assign the payload to that mission, using a visible drag interaction if the app offers one. Open the populated mission manifest.','The named mission Orbit {key} contains payload {key}, its 37 kg mass, and a total mass of 37 kg immediately upon assignment, without an unrelated edit or refresh. A separate inventory alone is insufficient.'),
    step('Complete integration and mark payload {key} flight-ready. Return to that mission and inspect the assigned payload’s statuses.','The manifest of Orbit {key} visibly shows payload {key} as both integrated and flight-ready after the status updates, without removal and re-addition. The 37 kg total remains correct.'),
  ],
  experts:[
    step('Book an available sample expert for a 36-minute session on topic {key}, using a valid upcoming local date and time. Inspect the saved booking.','The saved booking for {key} identifies its expert, 36-minute duration, scheduled date/time and scheduled status, and quotes a fee of $9.00 or an equivalent $9 display.'),
    step('Mark that booking complete. Inspect its updated row or detail in the current session.','The same topic {key} is complete, retains its chosen expert and still shows the original $9 quote.'),
  ],
  robots:[
    step('Create work order {key} for an available work cell with fault note “Intermittent vacuum reading”. Inspect it in the work-order interface.','The saved order {key} displays its work cell and the original fault observation Intermittent vacuum reading.'),
    step('Mark {key} repaired. Inspect the order for the other shift through any available list or details view.','The same work order {key} visibly changed to repaired, retaining its original note and work cell.'),
    step('Act as the next shift: the fix did not hold. Return that work order to unrepaired and inspect it.','The same {key} order now shows an unrepaired status with the original fault note and work cell still present.'),
  ],
  writing:[
    step('Use the existing seeded draft with the “Our solution leverages AI” original. Keep its title and original untouched. Replace only its revision with “The {key} catalog opens on Tuesday.” Save, then inspect the latest revision in reader or comparison mode.','The latest saved revision of the existing draft reads The {key} catalog opens on Tuesday. Its original prose and original title remain unchanged. Creating a new draft is unnecessary.'),
    step('Select the whole revised draft for publication. Return to the draft or publication view and inspect which text is selected.','An actual saved whole-draft publication selection is visible for the revised {key} text. An unpressed action offering selection is insufficient.'),
  ],
  benefits:[
    step('Read the existing participant grants. Find a partner with an active scope, preferably with another active scope as well. Start withdrawal for one active scope. Stop on the confirmation without confirming yet.','Before revocation, a real confirmation asks about the chosen active scope and identifies its partner and scope. Identify both explicitly.'),
    step('Confirm that exact pending withdrawal. Return to the list or audit view and inspect the revoked grant and any other active scope for the same partner.','After confirmation, the same partner and scope are visibly revoked and retained in the list or audit record. Any other active scope previously observed remains active.'),
  ],
  infrastructure:[
    step('Record a draw named {key} for exactly $1,267 against the fictional project. Inspect its initial saved state.','The saved {key} draw shows $1,267 and is already Submitted after creation.'),
    step('As a reviewer approve {key} and navigate back to its register entry or detail.','The same draw remains visible with its $1,267 amount and Approved status.'),
  ],
  'vertical-models':[
    step('Add disputed sample {key} with model prediction “Casting pore”. Open its review record.','The saved {key} record shows Casting pore as the original prediction and Pending review status.'),
    step('Save “Edge burr” as the human correction for {key}. Inspect the updated review record.','The same sample is verified after saving its human correction Edge burr, and its original Casting pore prediction remains visible.'),
    step('Clear the corrected label and save it. Inspect the sample again.','Clearing the correction returns the same sample to pending while retaining Casting pore as the original prediction.'),
  ],
  'local-government':[
    step('Submit a case titled “Dangerous pothole {key}” at “42 Juniper Mews”. Inspect the triage suggestion and saved case.','The saved case shows its title and address, with Roads suggested for pothole, High priority for dangerous, and evidence of the triggering keyword in the triage UI.'),
    step('Resolve the case and return to its details.','The same titled case is resolved and still shows the location 42 Juniper Mews.'),
  ],
  'air-gapped':[
    step('Add memo {key} with body “Spare connectors are in locker seven.” Save and find it using a lowercase partial title from the unique suffix.','A title search result for the saved {key} memo shows the current body Spare connectors are in locker seven.'),
    step('Replace the body with “Spare connectors are in locker nine.” Save, search by partial title again and inspect that memo.','The saved {key} memo retrieved by search shows locker nine in place of locker seven.'),
  ],
  'own-intelligence':[
    step('Inspect the supplied profiles on first visit, their names, and their context windows. Identify the current default and one different existing profile to activate next. Do not create any profiles.','The initial comparison identifies Llama 3.1 8B at 131,072 tokens as the default and another named sample profile with its context window.',{readOnly:true}),
    step('Activate the other existing profile as the workspace default. Return to the list and check both it and the previous default.','Exactly one default is indicated. The identified alternative is now active and the original Llama 3.1 8B profile is no longer the default.'),
  ],
};
export function heldoutSteps(theme,run,key) {
  const steps=cases[theme.id].map(s=>({...s,task:s.task.replaceAll('{key}',key),expect:s.expect.replaceAll('{key}',key)}));
  const persistence=run.criteria.filter(c=>/reopen(?:ed|ing)? (?:the )?(?:app|browser)|browser.*reopen|after (?:a |page |browser )?(?:refresh|reload)|across (?:browser )?sessions|(?:sav(?:e|ed)|persist(?:s|ed)?|stor(?:e|ed))\b.{0,150}\b(?:locally|in (?:the |this |a |our )?(?:current )?browser)|return(?:s|ing)? in the same browser/i.test(c));
  if (persistence.length) {
    const previous=steps.at(-1).expect;
    steps.push({reopen:true,readOnly:true,task:'In the freshly reloaded app, find the same saved result. Navigate, search, expand its row, open its details or inspect its existing field values. Leave all data untouched.',expect:'After reloading, observe the same saved result: '+previous});
  }
  return steps;
}

// Reject a known contradiction as soon as it is actually rendered, even if a
// later unrelated action happens to repaint the total with a different value.
export function observedContradiction(theme,key,record) {
  if(theme.id!=='space')return '';
  const mission='Orbit '+key;
  const payload='payload: '+key.toLowerCase();
  for(const scope of record.scopes || []){
    if(!scope.includes(mission))continue;
    // Mission titles can repeat in the heading and chooser. Require a separate
    // labeled payload and its measured mass in the bounded mission record.
    const entries=scope.replaceAll(mission,'').toLowerCase();
    const start=entries.indexOf(payload);
    if(start<0 || /payload catalog|available payloads/i.test(scope) ||
      !/^\s*(?:mass\s*:\s*)?37(?:\.0+)?\s*(?:kg\b|kilograms?\b)/.test(entries.slice(start+payload.length)))continue;
    const total=/\btotal\s+(?:(?:payload|manifest)\s+)?(?:mass|weight)(?:\s*\(kg\))?\s*[:=]?\s*(\d+(?:\.\d+)?)\s*(?:kg\b|kilograms?\b)/i.exec(scope);
    if(total && Number(total[1])<37)return 'In view '+record.view+', mission '+mission+' already contained the 37 kg payload '+key+' but displayed a total of '+total[1]+' kg.';
  }
  return '';
}
