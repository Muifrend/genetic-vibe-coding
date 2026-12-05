# Data Center Supply Chain benchmark

Can the factory deliver a command-line procurement tool after starting with a municipal web app as its demo? This task changes the users, inputs, outputs, runtime, and acceptance checks. It enters the same search engine as a **custom project**.

## Brief

A data-center build has a deadline. Given inventory, inbound shipments, demand, and purchasing lead times, report what the buyer still needs to order and the latest date to place each order. Count shipments arriving on the build date. Exclude later arrivals and fully covered parts. Sort the remaining orders by deadline and then SKU.

The tool reads one JSON object from standard input. This example requires three more PDUs. The incoming units arrive in time.

```json
{"needBy":"2028-03-01","parts":[{"sku":"PDU","required":10,"onHand":3,"incoming":[{"quantity":4,"arrival":"2028-03-01"}],"leadDays":1}]}
```

```json
[{"sku":"PDU","quantity":3,"orderBy":"2028-02-29"}]
```

## Recorded benchmark

Two coding agents received the brief independently. They could run their own checks but had no access to the existing repository, bundled procurement examples, or evaluation cases. We retained their original [first](candidates/a.json) and [second](candidates/b.json) source submissions. Both chose a single-pass shortage calculation followed by sorting. Their agreement on that approach limits what this task says about design diversity.

| Held-out input | First implementation | Second implementation |
| --- | --- | --- |
| Shipments before, on, and after cutoff | Passed | Passed |
| Leap day and prior-year order date | Passed | Passed |
| Deadline priority and SKU tie-break | Passed | Passed |
| Exact coverage and excess stock | Passed | Passed |
| Empty build | Passed | Passed |
| Late inbound shipment during a common year | Passed | Passed |

Each result compares the program’s complete JSON output to its [expected output](cases.json). The two submissions passed all six cases. An implementation that always emits an empty plan is included as a negative control in the replay.

## Reproduce

```sh
docker pull python:3.12-slim
npm run benchmark
```

The replay exercises the factory’s search, isolated execution, hard gates, source packaging, and selection for a project without a web preview. It substitutes recorded source submissions for model calls and derives its verdict from executable assertions. It fails if either working project is rejected or the negative control qualifies. To run fresh model generation, choose **Custom project** in a provider-backed run and enter the brief above.

This comparison measures behavior on the published cases. No participant-effort, model-cost, or live-provider success rate was measured.
