# Genetic Vibe Coding

Enter a brief in the workspace composer and select **Start interview**. Answer the behavioral questions, review the assumptions and acceptance criteria, then select **Confirm and build**. It plans independent checks, builds alternatives in parallel, and uses the results to refine branches within the run limits. Follow the search on the dashboard, open a browser preview, or download a source project with its run instructions.

## Run locally

Use Node.js 22 or later. Run `npm start` from this directory and open [http://127.0.0.1:4173](http://127.0.0.1:4173). The dashboard, search, source storage, and preview servers run on your computer. Live builds send the brief and relevant source and evidence to your configured model providers. Use `npm run dev` during development to restart the server automatically when backend modules change.

A fresh workspace opens with a blank composer. **Run history** reopens your earlier builds, selected outputs, and evidence.

Configure `SHISA_API_KEY` for branch planning and implementation, and `OPENAI_API_KEY` (or `OPEN_AI_API_KEY`) for independent verification planning and judging. The workspace sends the behavioral interview to OpenAI and stores the conversation locally. Start with `.env.example` when creating a new `.env`. `JUDGE_MODEL` selects the OpenAI judge. For an explicitly configured alternative implementation endpoint, set `IMPLEMENTER_BASE_URL`, `IMPLEMENTER_MODEL`, and its own `IMPLEMENTER_API_KEY`.

Install Chrome or Chromium for browser checks. Set `CHROME_PATH` if the executable is outside the common macOS or Linux locations. For Python and Node CLI checks, start Docker and pre-pull the images you need:

```sh
docker pull python:3.12-slim
docker pull node:22-bookworm-slim
```

The verification runner uses images already present locally, with networking disabled for the checks. `GVC_PYTHON_IMAGE` and `GVC_NODE_IMAGE` can select preloaded alternatives. For another language or a backend test suite, set GVC_SHELL_IMAGE to a trusted local image with sh and its toolchain. Describe the installed tools in GVC_TOOLCHAIN_DESCRIPTION. The factory can compile or test with that image in temporary storage.

## Build, compare, and revise

1. Describe the desired outcome. The interviewer asks about unresolved behavior and produces editable acceptance criteria. **Review brief now** asks it to draft the specification from the conversation so far.
2. Confirm once. The genetic search starts with three alternatives and gives each parent with usable source two children per level. With three levels, a full first cycle explores 3, 6, then 12 candidates.
3. Every genetic branch records the priority, interaction and inherited traits that shape its implementation. Shisa’s live model catalog supplies three coding models with MIT or Apache-2.0 licensed weights: DeepSeek V4.1 Flash 1017, GLM-5.2 and Qwen4-35B-A3B. The run randomizes its starting model, rotates assignments among siblings, and keeps each candidate’s revisions on its assigned model. An explicit IMPLEMENTER_MODEL pins one model. For a browser app, the assigned model builds a draft, Chrome exercises the product, and the reviewer checks the first screen and a working state. Failed checks, weak interfaces and lookalike workflows feed back into up to two revisions per candidate.
4. At each cycle boundary the factory selects up to three parents using observed checks, judge quality and family diversity. If fewer than the requested number of distinct outputs qualify, those parents seed another three levels. Earlier qualifying outputs stay eligible for the final selection.
5. Follow **Lineage** during the search. The header shows the cycle, current generation, finished branches and final output count. A branch can pass QA while its siblings are still building. The coding-model legend uses a purple diamond for DeepSeek, an amber hexagon for GLM and a blue circle for Qwen. Each badge includes its name. Use **Preview** or download the source to try a selected output. **Continue from saved candidates** opens an interview and starts a linked run from saved source. A follow-up change to a specific output starts a revision.


## What the factory verifies

Before a live run generates any source, an independent verification planner derives checks from the confirmed brief. Candidates share the same check plan. A separate judge reviews the source and observed evidence and explains whether each branch is ready. Missing or failing required evidence keeps a project out of the final results. The dashboard shows the shortfall if fewer branches qualify than requested.

| Project type | Available evidence and output |
| --- | --- |
| Static web | A local preview, Chromium walkthroughs with visible controls and screenshots, independent functional and visual verdicts, comparisons of each finalist’s opening screen and task sequence, and downloadable source. |
| Node.js or Python CLI | Isolated checks of process output against planned fixtures, using the local Docker images. Download the source and run the included command with the relevant runtime. |
| Other stacks | The factory packages generated source and setup instructions. A configured shell image can run offline builds or tests in its toolchain. Inspect the branch evidence before relying on an export. |

Search settings control the children per parent, levels per cycle and requested outputs. Candidate count, elapsed time and estimated model spend have optional limits. Zero disables the corresponding limit. **Stop run** ends an active search. A provider or verification blocker is recorded with its reason. For models without built-in rates, set the relevant `IMPLEMENTER_` or `JUDGE_` `INPUT_USD_PER_MILLION` and `OUTPUT_USD_PER_MILLION` values in `.env`. Unknown pricing or missing usage appears as unknown. A positive cap declines calls whose cost cannot be budgeted.

Runs, source artifacts, and effort records are stored in `.gvc/` by default. Set `GVC_DATA_DIR` to choose another directory. When the local server reopens an interrupted cycle-based build, it restores previews and continues from the saved generation. The reviewed source, iteration history and screenshots are persisted. Candidate links reopen the stored implementation on an isolated local preview. A provider request interrupted before its result was saved may be issued again. A deliberately stopped run remains stopped. The sandbox provides each revision its own scoped local and session storage. The preview and separately served export have independent browser storage, so the exported copy starts with its own data.

## Compare human effort

Open **Effort comparison** to launch a measured trial. The Standard arm advances along one implementation path. The Genetic arm builds branches in parallel and can refine candidates from their parent source. For a paired experiment, the first arm gathers the brief and the second confirms the same frozen specification. Record active requirements, implementation, and review time, including the time needed to try every output and choose among alternatives. Pause timing during model work and record the participant’s verdict and unfinished work. You can build other projects from the workspace while retaining the pair's recorded brief and effort.

The second arm benefits from a finished brief and the participant’s familiarity with the task. A single pair illustrates one experience, with the order recorded, and cannot establish a general effort advantage. See the [demo protocol](demo.md).

## Live trial evidence

**Run evidence** shows the selection, independent checks, and provider calls. Open a candidate to see its implementation and judge calls. Each new call records the responding host, HTTP status, request and completion identifiers when available, and reported token counts. A connection failure records that no HTTP response was received. Source downloads and browser previews belong to the run that produced them. A pinned preview preserves its URL and its browser storage across dashboard restarts. Oversized coding replies switch to a file plan and individually checkpointed source files. New model receipts identify the validated source version.

The [design notes](GENETIC_VIBE_CODING.md) describe the original search concept, and the [demo protocol](demo.md) describes how to compare participant effort.
