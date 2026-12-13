"""ROI worksheet: turns MEASURED inputs into time saved and cost per transaction.

There are deliberately no default values. Every figure must come from your own timing log
(see benchmarks/timing_log.csv) and your Google Cloud billing export. If an input is missing the
script refuses to run, so it cannot produce a number that was not measured.

    python -m benchmarks.roi --log benchmarks/timing_log.csv --cloud-cost-per-session 0.00 \
        --hourly-cost 0.00 --reports-per-day 0 --working-days 0
"""

from __future__ import annotations

import argparse
import csv
import statistics
import sys
from pathlib import Path

REQUIRED_COLUMNS = {"task", "method", "seconds", "completed", "errors"}
METHODS = {"manual", "voice"}


def load_log(path: Path) -> list[dict]:
    with path.open(newline="", encoding="utf-8") as handle:
        reader = csv.DictReader(handle)
        missing = REQUIRED_COLUMNS - set(reader.fieldnames or [])
        if missing:
            raise ValueError(f"timing log is missing columns: {sorted(missing)}")
        rows = []
        for row in reader:
            if not any((value or "").strip() for value in row.values()):
                continue
            method = row["method"].strip().lower()
            if method not in METHODS:
                raise ValueError(f"method must be one of {sorted(METHODS)}, got {row['method']!r}")
            rows.append({
                "task": row["task"].strip(),
                "method": method,
                "seconds": float(row["seconds"]),
                "completed": row["completed"].strip().lower() in ("1", "yes", "true", "y"),
                "errors": int(row["errors"] or 0),
            })
    return rows


def summarise(rows: list[dict], method: str) -> dict:
    subset = [r for r in rows if r["method"] == method]
    if not subset:
        raise ValueError(f"no '{method}' rows in the timing log")
    done = [r for r in subset if r["completed"]]
    return {
        "n": len(subset),
        "completion_rate": len(done) / len(subset),
        "median_seconds": statistics.median(r["seconds"] for r in done) if done else float("nan"),
        "mean_seconds": statistics.fmean(r["seconds"] for r in done) if done else float("nan"),
        "errors_per_task": sum(r["errors"] for r in subset) / len(subset),
    }


def compute(manual: dict, voice: dict, cloud_cost: float, hourly_cost: float,
            reports_per_day: float, working_days: float) -> dict:
    saved = manual["median_seconds"] - voice["median_seconds"]
    labour_per_task = voice["median_seconds"] / 3600 * hourly_cost
    manual_labour_per_task = manual["median_seconds"] / 3600 * hourly_cost
    cost_voice = labour_per_task + cloud_cost
    annual_tasks = reports_per_day * working_days
    return {
        "seconds_saved_per_task": saved,
        "percent_time_saved": saved / manual["median_seconds"] * 100 if manual["median_seconds"] else float("nan"),
        "cost_per_task_manual": manual_labour_per_task,
        "cost_per_task_voice": cost_voice,
        "net_saving_per_task": manual_labour_per_task - cost_voice,
        "annual_tasks": annual_tasks,
        "annual_net_saving": (manual_labour_per_task - cost_voice) * annual_tasks,
    }


def render(manual: dict, voice: dict, result: dict, args: argparse.Namespace) -> str:
    small = min(manual["n"], voice["n"]) < 10
    lines = [
        "# FactoryVoice ROI worksheet (computed from measured inputs)", "",
        f"Timing log: `{args.log}`. Cloud cost per session: {args.cloud_cost_per_session}. "
        f"Hourly labour cost: {args.hourly_cost}. Volume: {args.reports_per_day}/day x {args.working_days} days.", "",
        "| | Manual AIMS form | Voice (FactoryVoice) |", "|---|---|---|",
        f"| Tasks timed (n) | {manual['n']} | {voice['n']} |",
        f"| Completion rate | {manual['completion_rate']:.0%} | {voice['completion_rate']:.0%} |",
        f"| Median seconds (completed tasks) | {manual['median_seconds']:.0f} | {voice['median_seconds']:.0f} |",
        f"| Errors per task | {manual['errors_per_task']:.2f} | {voice['errors_per_task']:.2f} |", "",
        f"- Time saved per task: **{result['seconds_saved_per_task']:.0f} s ({result['percent_time_saved']:.0f}%)**",
        f"- Cost per task, manual: {result['cost_per_task_manual']:.4f}",
        f"- Cost per task, voice (labour + cloud): {result['cost_per_task_voice']:.4f}",
        f"- Net saving per task: {result['net_saving_per_task']:.4f}",
        f"- Net saving over {result['annual_tasks']:.0f} tasks: {result['annual_net_saving']:.2f}", "",
    ]
    if small:
        lines.append("> **Small sample (n < 10 for at least one method).** Treat these as indicative only and "
                     "report the sample size alongside any figure you quote.")
    lines.append("> Cloud cost excludes engineering, hosting of AIMS, Cloud SQL and support. Labour cost is only "
                 "the operator's time at the hourly rate you supplied.")
    return "\n".join(lines) + "\n"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--log", required=True, type=Path, help="CSV: task,method,seconds,completed,errors")
    parser.add_argument("--cloud-cost-per-session", required=True, type=float,
                        help="Vertex AI cost of one voice session, from your billing export")
    parser.add_argument("--hourly-cost", required=True, type=float, help="Fully loaded operator cost per hour")
    parser.add_argument("--reports-per-day", required=True, type=float)
    parser.add_argument("--working-days", required=True, type=float)
    parser.add_argument("--out", type=Path, help="Write the markdown report here")
    args = parser.parse_args(argv)

    rows = load_log(args.log)
    manual, voice = summarise(rows, "manual"), summarise(rows, "voice")
    report = render(manual, voice, compute(manual, voice, args.cloud_cost_per_session, args.hourly_cost,
                                           args.reports_per_day, args.working_days), args)
    if args.out:
        args.out.write_text(report, encoding="utf-8")
    sys.stdout.buffer.write(report.encode("utf-8"))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
