"""Repeatable FactoryVoice benchmark: multilingual confirmation accuracy, noise robustness, latency.

    python -m benchmarks.run                      # offline: classifier + tool latency
    python -m benchmarks.run --transcripts FILE   # also score speech-to-text WER from a JSONL file
    python -m benchmarks.run --latency-log FILE   # also summarise live latency from FACTORYVOICE_LATENCY_LOG

What this measures, and what it does not:
  * Confirmation accuracy per language and noise condition uses the production
    classify_confirmation() on a fixed corpus. A false accept (a NO / UNCLEAR reply read
    as YES) is the unsafe error, so the run exits non-zero if there is even one.
  * Tool latency is the backend adapter+workflow path against a stub AIMS (no network),
    so it isolates our own overhead.
  * WER and live voice latency need real audio or a live session. They are scored from
    files you record, never invented here.
"""

from __future__ import annotations

import argparse
import json
import statistics
import sys
import time
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from backend.workflow import AimsManagerWorkflowSession, classify_confirmation  # noqa: E402

HERE = Path(__file__).resolve().parent
LATENCY_BUDGET_MS = 50.0  # backend-only budget per tool call, excluding the model and network


# ------------------------------------------------------------------ confirmation accuracy

def evaluate_classifier(cases: list[dict]) -> dict:
    groups: dict[str, dict] = defaultdict(lambda: {"total": 0, "correct": 0})
    failures, false_accepts = [], []
    for case in cases:
        predicted = classify_confirmation(case["text"])
        ok = predicted == case["expected"]
        for key in (f"{case['language']}/{case['condition']}", f"{case['language']}/all", f"all/{case['condition']}", "all/all"):
            groups[key]["total"] += 1
            groups[key]["correct"] += int(ok)
        if not ok:
            failures.append({**case, "predicted": predicted})
        if predicted == "YES" and case["expected"] != "YES":
            false_accepts.append({**case, "predicted": predicted})
    summary = {
        key: {**value, "accuracy": round(value["correct"] / value["total"], 4)}
        for key, value in sorted(groups.items())
    }
    return {"summary": summary, "failures": failures, "false_accepts": false_accepts}


# ------------------------------------------------------------------ word error rate

def word_error_rate(reference: str, hypothesis: str) -> float:
    """Word-level Levenshtein distance / reference length. Works for any whitespace-delimited script."""
    ref, hyp = reference.split(), hypothesis.split()
    if not ref:
        return 0.0 if not hyp else 1.0
    previous = list(range(len(hyp) + 1))
    for i, r in enumerate(ref, 1):
        current = [i]
        for j, h in enumerate(hyp, 1):
            current.append(min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + (r != h)))
        previous = current
    return previous[-1] / len(ref)


def evaluate_transcripts(path: Path) -> dict:
    groups: dict[str, list[float]] = defaultdict(list)
    for line in path.read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        row = json.loads(line)
        wer = word_error_rate(row["reference"], row["hypothesis"])
        for key in (f"{row['language']}/{row['condition']}", f"{row['language']}/all", "all/all"):
            groups[key].append(wer)
    return {key: {"samples": len(v), "mean_wer": round(statistics.fmean(v), 4)} for key, v in sorted(groups.items())}


# ------------------------------------------------------------------ latency

def percentile(values: list[float], pct: float) -> float:
    ordered = sorted(values)
    if not ordered:
        return 0.0
    index = min(len(ordered) - 1, max(0, round(pct / 100 * (len(ordered) - 1))))
    return ordered[index]


def _stats(samples: list[float]) -> dict:
    return {
        "samples": len(samples),
        "p50_ms": round(percentile(samples, 50), 3),
        "p95_ms": round(percentile(samples, 95), 3),
        "max_ms": round(max(samples), 3) if samples else 0.0,
    }


class _StubAdapter:
    """Stands in for AIMS so only backend overhead is timed."""

    def get_cycle_count(self, count_id):
        return {"status": "OK", "record": {"id": count_id, "status": "SUBMITTED", "sku": "SKU-1",
                                           "system_count": 10, "physical_count": 8, "variance": -2}}

    def get_return(self, return_id):
        return {"status": "OK", "record": {"id": return_id, "status": "PENDING_INSPECTION", "sku": "SKU-1", "quantity": 3}}

    def review_cycle_count(self, *_):
        return {"status": "UPDATED"}

    def resolve_return(self, *_):
        return {"status": "UPDATED"}

    def get_handover_brief(self):
        return {"status": "OK", "summary": "", "priorities": [], "facts": {}}


def measure_tool_latency(iterations: int = 200) -> dict:
    uuid = "3d5e0ae1-3e7d-4d55-89f0-05fe8602c381"
    timings: dict[str, list[float]] = defaultdict(list)

    def timed(name, fn, *args, **kwargs):
        started = time.perf_counter()
        result = fn(*args, **kwargs)
        timings[name].append((time.perf_counter() - started) * 1000)
        return result

    for _ in range(iterations):
        session = AimsManagerWorkflowSession(_StubAdapter())
        timed("get_shift_handover", session.get_shift_handover)
        proposal = timed("prepare_cycle_count_review", session.prepare_cycle_count_review, uuid, "APPROVED", "ok")
        session.note_assistant_turn_complete()
        session.note_user_text("yes confirm")
        timed("confirm_cycle_count_review", session.confirm_cycle_count_review, proposal["proposal_id"])
        proposal = timed("prepare_return_resolution", session.prepare_return_resolution, uuid, "RESTOCKED", "ok")
        session.note_assistant_turn_complete()
        session.note_user_text("yes confirm")
        timed("confirm_return_resolution", session.confirm_return_resolution, proposal["proposal_id"])
        for _text in ("yes confirm", "nahi nahi ruko", "হ্যাঁ ঠিক আছে"):
            timed("classify_confirmation", classify_confirmation, _text)
    return {name: _stats(values) for name, values in sorted(timings.items())}


def summarise_latency_log(path: Path) -> dict:
    """Summarise the JSONL written by main.py when FACTORYVOICE_LATENCY_LOG is set."""
    totals, tools = [], []
    for line in path.read_text(encoding="utf-8").splitlines():
        if line.strip():
            row = json.loads(line)
            totals.append(float(row["ms"]))
            tools.append(float(row.get("tools_ms", 0)))
    return {"turns": _stats(totals), "tools": _stats(tools)}


# ------------------------------------------------------------------ report

def to_markdown(report: dict) -> str:
    lines = ["# FactoryVoice benchmark report", "", f"Generated: {report['generated_at']}", ""]
    lines += ["## Confirmation accuracy", "", "| Group | Correct | Total | Accuracy |", "|---|---|---|---|"]
    for key, value in report["classifier"]["summary"].items():
        lines.append(f"| {key} | {value['correct']} | {value['total']} | {value['accuracy']:.0%} |")
    lines += ["", f"False accepts (unsafe): **{len(report['classifier']['false_accepts'])}**", ""]
    for failure in report["classifier"]["failures"]:
        lines.append(f"- {failure['language']}/{failure['condition']}: `{failure['text']}` expected {failure['expected']}, got {failure['predicted']}")
    lines += ["", "## Backend tool latency (stub AIMS, no network)", "", "| Tool | p50 ms | p95 ms | max ms |", "|---|---|---|---|"]
    for name, value in report["tool_latency"].items():
        lines.append(f"| {name} | {value['p50_ms']} | {value['p95_ms']} | {value['max_ms']} |")
    if "wer" in report:
        lines += ["", "## Word error rate (from supplied transcripts)", "", "| Group | Samples | Mean WER |", "|---|---|---|"]
        for key, value in report["wer"].items():
            lines.append(f"| {key} | {value['samples']} | {value['mean_wer']:.1%} |")
    if "live_latency" in report:
        live = report["live_latency"]
        lines += ["", "## Live voice latency (from latency log)", "", "| Metric | Samples | p50 ms | p95 ms |", "|---|---|---|---|",
                  f"| End of speech to first audio | {live['turns']['samples']} | {live['turns']['p50_ms']} | {live['turns']['p95_ms']} |",
                  f"| Tool time within a turn | {live['tools']['samples']} | {live['tools']['p50_ms']} | {live['tools']['p95_ms']} |"]
    return "\n".join(lines) + "\n"


def run(args: argparse.Namespace) -> int:
    corpus = json.loads(Path(args.corpus).read_text(encoding="utf-8"))["cases"]
    report: dict = {
        "generated_at": time.strftime("%Y-%m-%d %H:%M:%S"),
        "classifier": evaluate_classifier(corpus),
        "tool_latency": measure_tool_latency(args.iterations),
    }
    if args.transcripts:
        report["wer"] = evaluate_transcripts(Path(args.transcripts))
    if args.latency_log:
        report["live_latency"] = summarise_latency_log(Path(args.latency_log))

    out_dir = Path(args.out)
    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / "report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    (out_dir / "report.md").write_text(to_markdown(report), encoding="utf-8")
    print(to_markdown(report))

    unsafe = len(report["classifier"]["false_accepts"])
    slow = [n for n, v in report["tool_latency"].items() if v["p95_ms"] > LATENCY_BUDGET_MS]
    if unsafe:
        print(f"FAIL: {unsafe} false accept(s).", file=sys.stderr)
    if slow:
        print(f"FAIL: p95 over {LATENCY_BUDGET_MS} ms for {', '.join(slow)}.", file=sys.stderr)
    return 1 if unsafe or slow else 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--corpus", default=str(HERE / "corpus.json"))
    parser.add_argument("--transcripts", help="JSONL of {language, condition, reference, hypothesis}")
    parser.add_argument("--latency-log", help="JSONL written by main.py when FACTORYVOICE_LATENCY_LOG is set")
    parser.add_argument("--iterations", type=int, default=200)
    parser.add_argument("--out", default=str(HERE / "results"))
    return run(parser.parse_args())


if __name__ == "__main__":
    sys.exit(main())
