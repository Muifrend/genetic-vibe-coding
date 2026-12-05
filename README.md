# Genetic Vibe Coding

[![Verify the hackathon demo](https://github.com/Muifrend/genetic-vibe-coding/actions/workflows/ci.yml/badge.svg)](https://github.com/Muifrend/genetic-vibe-coding/actions/workflows/ci.yml)

Describe what your software should do in a behavioral interview. Confirm the brief once, then let the factory plan acceptance checks, explore implementation choices, and build in parallel. The dashboard traces each branch from its parent to its evaluation. Open verified browser apps or download complete source projects with their own run instructions.

## Run locally

Use Node.js 22 or later. Run `npm start` and open [http://127.0.0.1:4173](http://127.0.0.1:4173). The workspace opens with a civic rehearsal that needs no credentials. Use **Configure run** to try another bundled example or start a provider-backed custom project.

For live runs, copy `.env.example` to `.env` and set `OPENAI_API_KEY` (the alias `OPEN_AI_API_KEY` also works). Set `SHISA_API_KEY` to use Shisa for planning and implementation. With only the OpenAI key, distinct OpenAI models handle implementation and judging. Set `IMPLEMENTER_BASE_URL`, `IMPLEMENTER_MODEL`, and `IMPLEMENTER_API_KEY` to use another compatible endpoint. `JUDGE_MODEL` overrides the separate OpenAI judge and must differ from the implementation model.

Install Chrome or Chromium for browser checks. Set `CHROME_PATH` if the executable is outside the common macOS or Linux locations. For Python and Node CLI checks, start Docker and pre-pull the images you need:

```sh
docker pull python:3.12-slim
docker pull node:22-bookworm-slim
```

The verification runner uses images already present locally, with networking disabled for the checks. `GVC_PYTHON_IMAGE` and `GVC_NODE_IMAGE` can select preloaded alternatives. For another language or a backend test suite, set GVC_SHELL_IMAGE to a trusted local image with sh and its toolchain. Describe the installed tools in GVC_TOOLCHAIN_DESCRIPTION. The factory can compile or test with that image in temporary storage.

## Two-minute walkthrough

1. Open the seeded **Civic service requests** rehearsal. Submit a broken streetlight report, use the worker view to mark it **In progress**, then track the reference as a resident.
2. Open a node in **Search lineage** to see its parent, implementation direction, and checks. Open **Run evidence** to see the selected projects and download a source tar. Extract it and follow its included run instructions to run it separately from the factory.
3. For a different runtime, choose **Data center procurement planner**. Its Python CLI reads a JSON inventory snapshot and returns shortages and latest order dates. Docker-backed checks cover delivery cutoffs, date arithmetic, and sorting. The **Shared expense splitter** and **Text statistics CLI** rehearsals provide another example of each runtime.
4. To create something new, choose **Custom project** and **Provider-backed trial**. Describe the intended users, inputs and outputs, edge cases, and acceptance criteria. Confirm the brief and launch once. The model calls may take longer than the rehearsal walkthrough.

Rehearsals use bundled candidate source and example checks without provider calls or recorded participant effort.

## What the factory verifies

Before a live run generates any source, an independent verification planner derives checks from the confirmed brief. Candidates share the same check plan. A separate judge reviews the source and observed evidence and explains whether each branch is ready. Missing or failing required evidence keeps a project out of the final results. The dashboard shows the shortfall if fewer branches qualify than requested.

| Project type | Available evidence and output |
| --- | --- |
| Static web | A local browser preview, independent browser interactions when Chromium is available, and a downloadable source tree. |
| Node.js or Python CLI | Isolated checks of process output against planned fixtures, using the local Docker images. Download the source and run the included command with the relevant runtime. |
| Other stacks | The factory packages generated source and setup instructions. A configured shell image can run offline builds or tests in its toolchain. Inspect the branch evidence before relying on an export. |

Run settings bound candidates, branching depth, time, and estimated model spend. A dollar limit of `0` disables that cap. For models without built-in rates, set the relevant `IMPLEMENTER_` or `JUDGE_` `INPUT_USD_PER_MILLION` and `OUTPUT_USD_PER_MILLION` values in `.env`. Unknown pricing or missing usage appears as unknown. A positive cap declines calls whose cost cannot be budgeted.

Runs, source artifacts, and effort records are stored in `.gvc/` by default. Set `GVC_DATA_DIR` to choose another directory. A restart restores stored artifacts and can restart previews, but an interrupted search stops at its saved state. Browser storage belongs to the preview or separately served export, so the exported copy starts with its own data.

## Compare human effort

The Standard arm advances along one implementation path. The Genetic arm builds branches in parallel and can refine candidates from their parent source. For a paired experiment, the first arm gathers the brief and the second confirms the same frozen specification. Record active requirements, implementation, and review time, including the time needed to try every output and choose among alternatives. Pause timing during model work and record the participant’s verdict and unfinished work.

The second arm benefits from a finished brief and the participant’s familiarity with the task. A single pair illustrates one experience, with the order recorded, and cannot establish a general effort advantage. See the [demo protocol](demo.md).

## Checks and benchmark

- `npm test` runs the automated suite.
- `npm run test:browser` exercises the dashboard and previews in Chromium. It needs permission to bind local ports.
- `npm run benchmark` runs the data center procurement benchmark against independent candidates and a deliberately broken control. It requires Docker and the preloaded Python image and makes no provider calls. See the [benchmark results](benchmarks/supply/README.md) for acceptance evidence and its scope.

The [design notes](GENETIC_VIBE_CODING.md) describe the search and the original civic demonstration.
