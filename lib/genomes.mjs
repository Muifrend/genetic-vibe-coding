// Describe observable product choices. The builder translates each one into
// the domain of the brief and the reviewer can exercise it in a working app.
const profiles = [
  {
    priority: 'Long-term maintainability', matches: /maintain|extend|modular/i,
    trait: 'Use consistent controls and rules for related tasks.',
    tradeoff: 'Favor a small set of reusable interactions over special cases.',
    qa: 'Change an existing item and confirm every related view reflects the same rules and values.',
  },
  {
    priority: 'Long-term reliability', matches: /reliab|correct|stabil|recover|resilien/i,
    trait: 'Make interrupted work recoverable and the current state unambiguous.',
    tradeoff: 'Spend an extra interaction on safe recovery when an action could lose work.',
    qa: 'Interrupt a real task with an invalid entry or a navigation change, then finish it without losing accepted work.',
  },
  {
    priority: 'Ambitious interpretation', matches: /ambiti|explor|creative|experiment/i,
    trait: 'Let a user explore a meaningful alternative and inspect the consequence before committing.',
    tradeoff: 'Dedicate working space to comparing outcomes and making the result actionable.',
    qa: 'Alter a meaningful choice and inspect the resulting difference before committing to it.',
  },
  {
    priority: 'Speed for repeat users', matches: /speed|rapid|efficien|expert/i,
    trait: 'Keep context and useful defaults across successive primary actions.',
    tradeoff: 'Allocate first-screen space to repeat actions and compact controls.',
    qa: 'Complete the primary action twice and verify the second task reuses relevant context.',
  },
  {
    priority: 'Accessible first use', matches: /accessib|onboard|inclusive|learnab/i,
    trait: 'Expose the next action, accessible labels, focus order and recovery instructions at the point of use.',
    tradeoff: 'Prefer legibility and a short focus path over information density.',
    qa: 'Finish the main task with a keyboard, including recovering from a validation error where applicable.',
  },
  {
    priority: 'Auditability', matches: /audit|trace|accountab|transparen/i,
    trait: 'Expose the inputs and decisions behind a concrete result.',
    tradeoff: 'Keep evidence visible alongside the result, even when that requires more space.',
    qa: 'Inspect a finished result and trace one meaningful value or decision back to its origin.',
  },
  {
    priority: 'Simplicity', matches: /simplic|minimal|focus/i,
    trait: 'Lead with one clear task and reveal secondary choices when they become relevant.',
    tradeoff: 'Give advanced controls a secondary position to shorten first use.',
    qa: 'Identify the primary action on first entry and finish it using only the necessary controls.',
  },
];
export const defaultDirections = profiles.map(profile => profile.priority);
const workflows = [
  {name:'Split workspace', opening:'Keep the object being worked on and its editable detail visible together.'},
  {name:'Guided task', opening:'Start in a single focused task and carry its result into the next relevant step.'},
  {name:'Collection board', opening:'Start from the domain objects or states and let the user choose one to act on.'},
  {name:'Editable worksheet', opening:'Work directly in a record row and see how editing one value changes its result.'},
  {name:'Decision comparison', opening:'Compare the current state with a proposed change and apply the chosen result.'},
  {name:'Activity ledger', opening:'Open a recorded event, inspect its source object and carry out its next action.'},
];
const interactions = [
  'Edit the relevant object in place and immediately show the effect.',
  'Guide one decision at a time and carry the confirmed result forward.',
  'Select a real object or state first, then reveal its relevant actions.',
  'Show the before and after states together when a choice changes the outcome.',
];
export function genomeFor({parent = null, slot = 0, generation = 0, directions = defaultDirections, sequence = 0} = {}) {
  const goals = directions.length ? directions : defaultDirections;
  const prior = parent?.genome;
  const priorGoal = prior?.priority || parent?.direction;
  const priorIndex = goals.indexOf(priorGoal);
  // One child explores the inherited priority. Its siblings try other goals
  // while retaining the parent's working traits.
  const base = priorIndex >= 0 ? priorIndex : (parent?.sequence ?? 0) % goals.length;
  const shift = Math.max(0,generation - 1);
  const advance = parent && slot && goals.length > 1 ? 1 + (shift + slot - 1) % (goals.length - 1) : slot;
  const priority = goals[(base + advance) % goals.length];
  const profile = profiles.find(entry => entry.matches.test(priority));
  const trait = profile?.trait || 'Make “' + priority + '” observable in a task the brief asks the user to complete.';
  const inheritedTraits = [...new Set([...(prior?.inheritedTraits || []), prior?.trait || priorGoal].filter(Boolean))].slice(-2);
  const priorLayout = prior?.layoutIndex ?? ((parent?.sequence ?? sequence) % workflows.length);
  const layoutIndex = (parent ? priorLayout + 1 + slot : slot) % workflows.length;
  const workflow = workflows[layoutIndex];
  const interactionOffset = parent ? (parent.sequence ?? 0) + generation : 0;
  const interaction = interactions[(interactionOffset + slot) % interactions.length];
  const tradeoff = profile?.tradeoff || 'Give this priority a visible part of the main workflow while preserving the shared acceptance criteria.';
  const qaTargets = [
    profile?.qa || 'Demonstrate a concrete action or result where “' + priority + '” changes the experience.',
    workflow.opening,
  ];
  return {priority, generation, layoutIndex, workflow:workflow.name, interaction, trait, inheritedTraits, tradeoff,
    mutation:workflow.opening + ' ' + interaction, qaTargets};
}
