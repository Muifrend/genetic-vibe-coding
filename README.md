# Genetic Vibe Coding

Genetic Vibe Coding turns one behavioral interview into several runnable implementations of the same brief. After the participant confirms what the app should do, the genetic workflow chooses where to branch, generates and evaluates candidates, and presents the qualifying apps without further design decisions from the participant. The dashboard shows how each app emerged, and each final app can be opened directly or downloaded as source.

The hackathon demo builds a browser-based municipal service desk. Residents submit an issue and track it by reference. Municipal workers review requests and update their status. The demo uses sample data and simulated staff access.

[![Verify the hackathon demo](https://github.com/Muifrend/genetic-vibe-coding/actions/workflows/ci.yml/badge.svg)](https://github.com/Muifrend/genetic-vibe-coding/actions/workflows/ci.yml)

## Run locally

Use Node.js 22 or later. From this directory, run `npm start` and open [http://127.0.0.1:4173](http://127.0.0.1:4173). The offline rehearsal works without credentials. It serves bundled civic variants and runs local data-model checks so you can try the dashboard, apps, and downloads without provider calls. Rehearsals do not populate the measured comparison.

For a provider-backed trial, copy `.env.example` to `.env` and set `OPENAI_API_KEY` (or the `OPEN_AI_API_KEY` alias) for the independent judge. Set `SHISA_API_KEY` to use Shisa for planning and implementation. With an OpenAI key alone, the app uses a separate OpenAI model for those roles. Use `IMPLEMENTER_BASE_URL`, `IMPLEMENTER_MODEL`, and `IMPLEMENTER_API_KEY` for a compatible alternative endpoint. `JUDGE_MODEL` overrides the OpenAI judge model and must differ from the implementation model.

Install Chrome or Chromium for independent browser checks. The app looks in common macOS and Linux locations. Set `CHROME_PATH` to the executable when it is installed elsewhere. Required checks remain unverified if the browser cannot run, and those candidates cannot qualify.

**Search settings** expose limits on time, candidates, depth, and estimated model spend. A dollar limit of `0` disables the spending cap. For models without built-in rates, set `IMPLEMENTER_INPUT_USD_PER_MILLION` and `IMPLEMENTER_OUTPUT_USD_PER_MILLION`, or their `JUDGE_` equivalents. The optional `CACHED_INPUT` and `CACHE_WRITE` rates use the same naming pattern. Planning calls use implementer rates. Unknown pricing or missing token usage is reported as unknown, and a run with a configured spending cap will decline calls it cannot budget. Displayed costs estimate provider spend from recorded usage and rates.

## Two-minute walkthrough

1. Open the workspace and use the seeded rehearsal for an immediate walkthrough. Open a leading implementation, submit a broken streetlight report with a location and category, and copy its reference.
2. Switch to the worker view, find the request, and mark it **In progress**. Switch back to the resident view, track the same reference, and reload to check that its status persists.
3. Click a node in **Search lineage** to inspect its direction and criterion evidence. Open **Run evidence** to find the final outputs. Download a candidate’s source tar to show what a participant can take away.
4. To run the actual comparison, choose **Configure run** and **Provider-backed trial**. Complete the behavioral interview for the first arm. Launch once and follow the candidates in the workspace. The second arm confirms the same frozen brief and criteria. Provider work continues in the background and may take longer than the walkthrough.

## Compare participant effort

The Standard arm follows one implementation path. The Genetic arm plans consequential alternatives, builds branches in parallel, and can continue from parent source and evaluation feedback. Both use the same brief and shared rubric. Genetic reports how many implementations qualified if it produces fewer than requested.

Use **Effort comparison** to record active time and responses for requirements, implementation, and final review. Pause timing during model work. Include the time spent reviewing every output and choosing among alternatives, then record the participant’s verdict and any unfinished work. The dashboard records trial order and provider spend alongside effort. The second arm benefits from a frozen specification and the participant’s familiarity with the task, so a single pair illustrates the experience and cannot establish a general advantage. See [demo.md](demo.md) for the procedure and results template.

## Preview, export, and persistence

Each candidate gets its own loopback preview server. Generated source runs in a sandboxed browser frame with a local persistence bridge. The browser checks exercise submission, tracking, worker updates, and reload persistence. The separate OpenAI judge reviews the source and criterion evidence and gives a stop or continue reason. A candidate needs passing evidence for all required criteria to appear among the final outputs. Additional criteria may remain unverified when the available checks cannot establish them.

**Download source** creates a tar archive containing the app and its own local storage adapter. To run it independently, extract it into an empty directory and follow its `README.md`. For example:

```sh
python3 -m http.server 8100 --bind 127.0.0.1
```

Open [http://127.0.0.1:8100](http://127.0.0.1:8100). The extracted app runs without the dashboard or API credentials. Preview and exported app data live in browser storage for their respective origins. They do not share resident requests, and restarting the dashboard can assign new preview ports.

The dashboard stores runs, candidate source, and effort records in `.gvc/` by default. `GVC_DATA_DIR` changes the directory. A restart can reopen stored artifacts and previews. Interrupted runs stop at their saved state and require a fresh launch to run again.

## What the hackathon build settles

The original design leaves the final output count open in one section and resolves it later. The default is three distinct qualifying apps, with a separate three-slot live preview. Each candidate has its own immutable source snapshot. A descendant receives the parent source and the judge’s feedback. The first release supports client-side browser apps for the civic brief. Branch merging, general backend projects, and comparative model benchmarking remain future experiments.

The bundled rehearsal has no external model involvement. Measured participant time, verdicts, and provider totals belong to actual trials. The results table in the demo protocol stays pending until a person completes both arms.

## Code and checks

- [`server.mjs`](server.mjs) serves the dashboard and API. [`public/`](public/) renders the search lineage, previews, and effort comparison.
- [`lib/search.mjs`](lib/search.mjs) manages branching, budgets, and selection. [`lib/providers.mjs`](lib/providers.mjs) calls the planning, implementation, and judge models.
- [`lib/browser-checks.mjs`](lib/browser-checks.mjs) gathers independent browser evidence. [`lib/previews.mjs`](lib/previews.mjs) serves isolated candidates, and [`lib/archive.mjs`](lib/archive.mjs) packages exports.
- [`GENETIC_VIBE_CODING.md`](GENETIC_VIBE_CODING.md) describes the product and design proposals.

Run `npm test` for the automated suite and `npm run test:browser` for the dashboard smoke test. Browser checks need Chrome or Chromium and permission to bind to loopback ports.
