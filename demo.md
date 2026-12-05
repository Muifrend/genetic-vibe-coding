# Demo: Standard Coding vs. Genetic Vibe Coding

## Goal

Show how a person's request is implemented through a standard coding workflow and through Genetic Vibe Coding, focusing on how much effort each requires from the person.

## Demo task

Build a local government service-request tool that runs in a browser. A resident describes a local issue, such as a broken streetlight or overflowing bin; the app helps them submit it and view its status. A local government worker can review and manage requests. The person provides further behavioral requirements during the interview; both approaches begin with the same request and project state. The demo can use sample data and run locally.

## Two approaches

### Standard implementation

A coding agent gathers requirements, implements a solution, asks the person questions as needed, and presents the result.

### Genetic Vibe Coding

The system interviews the person about the desired behavior, then explores implementation choices in parallel without asking the person to make technical decisions. It presents the resulting alternatives, with a simple visualization of the branches and live previews where available.

## Main metric: user effort

Measure the person's active involvement from the initial request through reviewing the outputs:

- **Active time:** Total minutes the person spends answering questions, making decisions, and reviewing results. Exclude time spent waiting for the system.
- **Interactions:** Number of user responses or decisions required, including any follow-up corrections and final review.

Record requirements-gathering, implementation-stage interruptions, and final review separately, as well as the total. Count all review needed for the outputs presented, including choosing among alternatives. Use the same starting request and ask the person to judge whether each result meets their needs; less effort alone is not a successful outcome if the result is unacceptable. Record the person's verdict and any unfinished work, without treating it as a precise quality score.

## Background cost tracking

Record the total cost of each run in the background, including model usage, orchestration, judging, and all branches. User effort remains the primary metric; costs provide context for the comparison.

## Demo procedure

1. Have the project owner choose the task and describe the intended behavior.
2. Run each approach independently from the same starting request and project state. Record every user interaction and the active time spent in each phase.
3. Have the person review the output or outputs from each approach and state whether they meet their needs.
4. Show the workflows side by side, including the genetic branching visualization and previews where available. Compare total effort and where it occurred, alongside the person's verdict.

A single demonstration illustrates the experience for that task; it does not establish that either approach always requires less effort. Report what actually happened, including if the genetic approach takes more effort.

## Results

Fill in after running the demo.

| Measure | Standard implementation | Genetic Vibe Coding |
| --- | --- | --- |
| Requirements: active minutes / interactions | Pending | Pending |
| Implementation: active minutes / interactions | Pending | Pending |
| Final review: active minutes / interactions | Pending | Pending |
| **Total active minutes / interactions** | **Pending** | **Pending** |
| Total run cost (background) | Pending | Pending |
| Meets the person's needs? | Pending | Pending |
| Unfinished work or notes | Pending | Pending |
