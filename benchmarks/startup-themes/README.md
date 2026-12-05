# Startup browser app trials

Each trial starts with an operator's short project request. Chromium enters it in the dashboard, receives questions from the configured interviewer, types an answer grounded in that theme's operator notes, reviews the resulting criteria, and clicks **Confirm and build**. The respondent is a separate call to the configured OpenAI judge model. The transcript and both parties’ model receipts are saved. The opening brief and persona leave presentation decisions to the implementation branches.

Run from the repository root using Node 22 or later, the dashboard’s normal provider credentials, Chromium, and Playwright. Set `CHROME_PATH` and `PLAYWRIGHT_MODULE` if local discovery needs their paths.

```sh
node scripts/live-trials.mjs --list
node scripts/live-trials.mjs --batch startup-apps-v1 --jobs 3 --interview-only
node scripts/live-trials.mjs --batch startup-apps-v1 --jobs 3
node scripts/live-trials.mjs --batch startup-apps-v1 --report-only
```

The optional interview-only invocation stops at the actual confirmation screen. Reuse the same batch name to restore that draft or continue an existing run. Each attempt gets its own worker session in the shared dashboard data directory. Keep the main dashboard running for the gallery’s implementation, source and run links. The default URL is `http://127.0.0.1:4173`; change it with `--dashboard`. Screenshots, workflow evidence and interview transcripts also open directly from the local gallery.

After updating the engine, an active batch can rotate its owned worker processes one at a time and preserve their saved run IDs. Run `node scripts/live-trials.mjs --batch startup-apps-v1 --restart-workers --themes data-center,space,experts` on a machine with `ps` and `lsof`. The command checks the worker's process parent and private log file before signaling it. Its pre/post checkpoints are written to `restarts.jsonl` in each attempt directory.

For an engine or model upgrade during a long batch, run `node scripts/live-trials.mjs --batch startup-apps-v1 --jobs 3 --upgrade-at-wave`. This waits for current generation work to finish, saves the previous builder identities, and starts the updated queue on the same private sessions. Keep the command running through the remainder of the batch.

Each final selection starts a fresh headless reviewer and records its driver revision with the versioned browser proof. The trial manager sends verified findings to its search worker over their private IPC connection. For an existing batch using separate macOS `local.genetic-vibe.trial-once.*` launchd jobs and older managers, run `node scripts/live-trials.mjs --batch startup-apps-v1 --handoff-reviews`. Keep this one-time handoff running. It holds the polling managers while their search workers finish, then restarts the same jobs and verifies their saved run and interview IDs. Interrupting the handoff releases held managers.

The production run uses two children per parent, three levels per cycle and three requested outputs. It can continue for multiple cycles. Multiple active workers incur concurrent provider usage. To set explicit per-run caps use `--max-candidates`, `--timeout-seconds` or `--max-usd`. Independent post-build probes and the simulated operator make additional provider calls outside that cap. The separate `--smoke` mode requests one output from a single two-child level. Choose a new batch for a different configuration. Supply `--themes data-center,space` to choose themes, or omit it to rotate through all eleven. `--attempts 2` schedules fresh failed-product attempts after the remaining themes. An interrupted trial can resume within the same attempt.

Each selected output opens in a fresh Chrome context at its version-pinned preview URL. Held-out steps follow the confirmed interview and exercise user-visible state, including reopening where required. A separate reviewer checks the observed actions and screenshots. The gallery preserves the tested version, model attribution, screenshots and workflow proof. When a browser test demonstrates a defect or a pair of lookalikes, the worker carries that finding into the same search. A full trial passes when three outputs pass their held-out workflows and all three pairwise comparisons.

Artifacts live under `.gvc/trials/<batch>/<theme>/attempt-N/`, or under the corresponding `GVC_DATA_DIR`. Open `gallery.html` in the batch directory for comparison. A trial receipt links to its actual run ID. Each node’s `workflow.json` records the concrete tasks, screens, actions and provider usage. `worker.log` contains that dashboard process’s diagnostics.
