# ROI timing protocol (stopwatch)

`benchmarks/roi.py` needs **real measured times**. No ROI figure exists in this repository because no timings have been recorded yet. This protocol makes the measurement quick and repeatable. Do not estimate or back-fill numbers.

## What to time
The same task two ways, by the same kind of person (an operator or a team member playing one), on the deployed apps:

| Task | Manual | Voice |
|---|---|---|
| `machine_incident` | Viewer dashboard, Report incident form: choose machine, type message, submit | FactoryVoice: speak the report, correct one detail, confirm the read-back |
| `return_request` | Viewer dashboard, New Return form | FactoryVoice return flow with confirmation |

Use the **same scenario text** for both methods (for example "M-105 is making a grinding noise"). Do at least **5 runs per task per method**, alternating manual and voice so practice effects do not favour one side. Fewer than 10 per method is reported by `roi.py` as a small sample.

## Stopwatch rules
- Start: the moment you are on the dashboard and begin the task.
- Stop: the moment the confirmation screen / success message appears.
- `completed` = `yes` only if the record was actually created in AIMS (check the list). `no` for abandoned or failed runs. Keep failed runs; they count toward the completion rate.
- `errors` = number of times you had to correct, retype or redo something.
- Use a fresh browser tab and the same account type each time; log in beforehand so login time is not counted.

## Record
Append one row per run to `benchmarks/timing_log.csv` (columns `task,method,seconds,completed,errors`; `method` is `manual` or `voice`):

```
machine_incident,manual,48,yes,0
machine_incident,voice,31,yes,1
```
(The two rows above are format examples only. They are **not** measurements; do not commit them.)

## Cost inputs (also real values only)
- `--cloud-cost-per-session`: read from the Cloud Billing report for Vertex AI over a period, divided by the number of voice sessions in that period. If you cannot measure it, leave the cost line out and report time only.
- `--hourly-cost`: your assumed fully loaded operator cost per hour; label it an assumption.
- `--reports-per-day`, `--working-days`: your assumption for the scenario; label them assumptions.

## Compute
```
python -m benchmarks.roi --log benchmarks/timing_log.csv --cloud-cost-per-session <value> --hourly-cost <value> --reports-per-day <value> --working-days <value> --out benchmarks/results/roi.md
```
Then copy the table into `DEMO_EVIDENCE.md`, stating n, the date, who was timed, and that cost/volume inputs are assumptions.