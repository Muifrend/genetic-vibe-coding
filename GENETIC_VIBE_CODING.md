# Genetic Vibe Coding

## Concept

Genetic Vibe Coding turns implementation choices into a search over working alternatives. A user supplies an initial specification describing the desired behavior. When the implementation encounters a meaningful choice that would normally lead to a question such as “Should I use approach A, B, or C?”, the system can explore all three approaches in parallel instead of immediately asking the user to choose.

Each alternative becomes a branch of the evolving implementation. Branches can encounter further choices and produce their own alternatives. After a configured depth or budget is reached, an orchestrator evaluates the candidates, selects the best three, and continues the search from those survivors. The cycle repeats until a stopping condition is met, after which the strongest implementation is presented to the user.

## Workflow

1. **Specify behavior.** The user describes the desired outcome, constraints, and any available acceptance criteria.
2. **Identify choices.** An implementation model identifies consequential decisions where several reasonable approaches satisfy the specification.
3. **Branch in parallel.** Each approach is implemented in an isolated branch or workspace, starting from the same parent state. Start with three alternatives and expand each parent into two children by default.
4. **Expand candidates.** Each branch can make further choices and create descendants, up to a configured exploration depth or budget.
5. **Evaluate and select.** The orchestrator compares candidates against the original specification, constraints, and evidence from validation. It retains up to the best three candidates.
6. **Continue or finish.** The survivors are explored further until the stopping condition is reached. The orchestrator then presents the selected implementation and the evidence behind the choice.

## Roles

- **Orchestrator:** Manages the search, decides when to branch and select, assigns work, enforces budgets, and ranks candidates.
- **Implementation models:** Build and refine alternatives in isolated workspaces. Open-source models are preferred for parallel exploration when they can perform the work adequately and reduce cost.
- **User:** Provides the behavioral specification and constraints, and reviews the final result. The system may still need to ask about missing requirements or decisions that cannot safely be inferred.

## Selection criteria

Candidates should be judged against the same criteria, weighted for the task:

- Correctness and coverage of the requested behavior.
- Compliance with explicit constraints and acceptance criteria.
- Results of relevant tests and checks.
- Simplicity, maintainability, and fit with the existing project.
- Performance, reliability, usability, and security where relevant.
- Cost and complexity of continuing from the candidate.

A candidate that fails a required constraint should not advance merely because it scores well on other qualities. Selection should preserve useful diversity among strong candidates where practical, so the search does not converge prematurely on nearly identical approaches.

## Cost controls

- Set limits on branching factor, depth, total candidates, model usage, and elapsed time.
- Use lower-cost open-source models for parallel implementation where appropriate, reserving more capable models for orchestration or difficult work.
- Run inexpensive checks early and stop candidates that fail essential requirements.
- Avoid branching on trivial decisions or exploring equivalent alternatives repeatedly.
- Keep the number of surviving candidates bounded: the default selection retains the best three, or fewer if fewer viable candidates remain.

## Isolation and traceability

Each candidate should have an isolated working state so parallel changes do not interfere. Record its parent, the choice it represents, changes made, validation results, cost, and selection outcome. This lineage makes the search reviewable and allows a surviving candidate to be resumed from its own state.

## Stopping and final result

For stopping and final result we will have: I have an open API key that's set up. This will just say this will be the judge for whether an implementation can stop and in its outputs it should say the reasons why it's not okay or it's okay to stop. Did it fulfill every criterion? We kind of make it so that the implementer doesn't judge its own output.



## Open design questions

- How should the system detect choices worth branching on, and when should it ask the user instead?
- What exploration depth and resource budgets should be the defaults?
- How should candidates be evaluated consistently, especially for subjective qualities?
- Which open-source models and execution environments are suitable for implementation and testing?
- How should branch diversity be measured and preserved during selection?
- Should useful changes from different branches ever be combined, and how would conflicts be resolved?

## Refined product workflow

The starting point is a person with an idea, a project, or something they want to implement. Before implementation, the system conducts a requirements interview to understand the problem and gather as much relevant behavioral detail as possible. It asks about desired outcomes, inputs and outputs, expected behavior, edge cases, and acceptance criteria. It can also clarify genuine constraints the person has, but it should not ask them to choose implementation approaches or make technical design decisions.

Once the system has enough understanding to produce a usable behavioral specification, it begins a one-shot implementation run: the user does not have to guide technical decisions throughout the run. The orchestrator explores and selects branches internally, then presents multiple working outputs that satisfy the same behavioral criteria through different implementations. The earlier references to presenting a single strongest implementation should be understood in light of this goal of delivering a small set of distinct alternatives. If essential behavioral requirements remain unclear, the system should resolve them during the interview or make any necessary assumptions visible.

### Distinct branch directions

Branches can deliberately pursue different priorities while all remaining accountable to the same required behavior. Possible directions include:

- **Long-term maintainability:** Favor clarity, modularity, and ease of future changes.
- **Long-term correctness:** Favor robust handling of edge cases, explicit invariants, and sustained reliability.
- **Ambitious implementation:** Explore a more forward-looking or capable design where it serves the stated behavior.
- **Simplicity:** Favor a smaller, direct implementation with fewer moving parts.

The run checks Shisa’s catalog for three coding models with permissively licensed weights, picks a random starting position, and alternates the models among sibling branches. Each candidate keeps its assigned model through QA revisions. The lineage shows a model-specific symbol and text label alongside the separate genome and status indicators. Role-by-role provider receipts identify the model that actually responded.

These are candidate directions rather than decisions imposed on the user. The orchestrator can choose and adapt them to the project, preserve meaningful differences during selection, and explain the tradeoffs in the final outputs. No branch direction excuses failing the shared behavioral criteria. The independent judge described above evaluates whether each implementation is ready to stop and explains its decision.

## Research-informed implementation proposals

The questions above about implementation are for the system to investigate and decide, rather than ask the end user. The following are starting proposals to validate experimentally, not established optimal settings.

- **When to branch:** Branch on decisions with materially different plausible implementations and meaningful consequences for the stated behavior or long-term qualities. Keep routine decisions within a branch. Ask the user only when a missing behavioral requirement or constraint materially changes the desired outcome.
- **Initial search budget:** Start with three parallel candidates and expand two children per parent for three levels per cycle. Retain the strongest three parents and repeat the cycle until enough distinct outputs qualify or an explicit resource limit or external blocker intervenes. These are provisional defaults; measure solution quality, latency, and actual cost before tuning. Parallel exploration and selection are supported as a research direction by [CodeMonkeys](https://doi.org/10.48550/arXiv.2501.14723), but its results do not establish these particular defaults.
- **Evaluation:** Translate each behavioral criterion into a traceable check where possible. Run the same independent acceptance and regression tests for all candidates, then provide results and a consistent quality rubric to the separate OpenAI API judge. Have the judge report each criterion as satisfied, failed, or not verified, with evidence and a stop/continue reason. Passing tests and an LLM judgment are evidence, not proof of correctness. Research on [SWE-bench evaluation reliability](https://arxiv.org/abs/2609.08149) illustrates the risk of flawed tasks and evaluation leakage.
- **Models and environments:** Benchmark a suitable open-weight coding model such as [Qwen3-Coder-Next](https://huggingface.co/Qwen/Qwen3-Coder-Next) against alternatives on representative tasks, comparing total inference and infrastructure cost as well as quality. Hardware requirements and deployment costs need measurement. A serving option is [vLLM](https://docs.vllm.ai/en/stable/serving/openai_compatible_server/). Use [Git worktrees](https://git-scm.com/docs/git-worktree) for separate candidate states and isolated execution environments with explicit [resource limits](https://docs.docker.com/engine/containers/resource_constraints/).
- **Diversity:** Record each candidate's design direction and compare its architecture and tradeoffs as well as its diff. Among candidates passing required checks, favor strong solutions with meaningfully different tradeoffs. Multi-objective selection methods such as [NSGA-II](https://doi.org/10.1109/4235.996017) provide a useful reference, although their effectiveness for this project remains to be tested.
- **Combining branches:** Treat each surviving branch as a complete candidate by default. Optionally try combining compatible changes in a separate descendant using Git merge or [cherry-pick](https://git-scm.com/docs/git-cherry-pick), resolve conflicts there, and rerun the full independent evaluation. Preserve the original candidates if the combination fails.

## Behavioral question for the project owner

- How many completed implementation options should the user receive by default at the end: three, matching the number of survivors, or a different number?

## Dashboard and configurable defaults

Provide a simple dashboard where the person can configure a run before implementation:

- **Levels per cycle.** The default is three. Selection happens at cycle boundaries, and the survivors seed the next cycle if the requested outputs are still missing.
- **Final outputs:** How many distinct completed implementations to present. Default: three, subject to that many viable implementations being available.
- **Children per parent.** After the three initial candidates, each parent produces two children by default.
- **Branch directions:** What qualities or approaches the branches should pursue. The initial editable options are long-term maintainability, long-term correctness, ambitious implementation, and simplicity. The orchestrator selects or adapts directions for the available branches; the person can change them.

These are defaults, not fixed requirements. All branches must satisfy the same behavioral specification regardless of their direction. If fewer viable implementations are available than requested, the result should state how many were produced and why. The dashboard configuration resolves the earlier question about the number of final outputs: three by default, configurable by the person.

### Search visualization

The dashboard should include a simple visual tree showing implementation branches, their parent-child relationships, and which candidates are still running, selected, or stopped. Highlight the final outputs so the person can see how they emerged from the search. Keep the visualization easy to understand at a glance.

### Live previews of leading branches

Alongside the search tree, the dashboard should show three implementation previews side by side. Run each selected implementation on its own local server and embed it in an iframe in the dashboard. Select the three highest-fitness eligible branches, display each branch's fitness score and direction, and update the previews as the leading branches change. If fewer than three eligible branches are available, show the available previews and indicate why the others are unavailable. The number of preview slots is three by default; the configured final-output count remains a separate setting.

Fitness should be computed consistently from the agreed behavioral criteria and evaluation evidence, with the same scoring rubric applied across branches. Required criteria remain hard gates: a branch that fails one cannot outrank a compliant branch simply through other scores. Display the score together with the criteria and checks behind it, and mark incomplete or unverified assessments clearly. The independent judge evaluates the evidence and explains its assessment; an implementer does not judge its own output.

For projects without a browser-accessible interface, or when a branch cannot start, show a clear unavailable status and the relevant run or evaluation details in its preview slot.
