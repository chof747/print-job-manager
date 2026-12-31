"""Explainable, read-only scheduler decisions."""

from datetime import date, datetime, time, timedelta, timezone

from .eligibility import InventoryAvailability, evaluate_eligibility


def select_next_job(
    jobs: list[dict], printer_id: str, printer: dict | None,
    inventory: InventoryAvailability, *, now: datetime | None = None,
) -> dict:
    now = now or datetime.now(timezone.utc)
    ranked = []
    explanations = []
    availability = printer.get("availability") if printer else None
    printer_reason = (
        "printer_unavailable" if availability == "unavailable"
        else "printer_availability_unknown" if availability != "available"
        else None
    )
    factors = ("run_next", "urgent_due_date", "priority", "due_date", "loaded_material", "preferred_printer", "duration", "job_id")
    for job in jobs:
        entry = {"jobId": job["id"]}
        if job.get("state") != "ready":
            explanations.append({**entry, "status": "skipped", "reasons": [{"code": "job_not_ready"}]})
            continue
        eligibility = evaluate_eligibility(job, printer_id, printer, inventory)
        if not eligibility["eligible"]:
            explanations.append({**entry, "status": "blocked", "reasons": eligibility["failures"]})
            continue
        if printer_reason:
            explanations.append({**entry, "status": "blocked", "reasons": [{"code": printer_reason}]})
            continue
        scheduling = job.get("schedulingData") or {}
        due = scheduling.get("dueDate")
        if isinstance(due, date):
            due = due.isoformat()
        # A date-only deadline is interpreted as the end of that UTC day.
        deadline = datetime.combine(date.fromisoformat(due), time.max, tzinfo=timezone.utc) if due else None
        assignment = scheduling.get("printerAssignment") or {}
        metadata = (job.get("executionData") or {}).get("extractedMetadata") or {}
        execution = job.get("executionData") or {}
        required_material = (execution.get("requirements") or {}).get("material") or {}
        loaded = (printer or {}).get("loadedMaterial") or {}
        loaded_match = bool(loaded and loaded.get("materialType") == execution.get("material") and (
            not required_material.get("color") or loaded.get("color") == required_material["color"]
        ))
        duration = metadata.get("estimatedDuration")
        key = (
            scheduling.get("manualDirective") != "run_next",
            not (deadline is not None and deadline <= now + timedelta(hours=24)),
            -scheduling.get("priority", 0),
            due or "9999-12-31",
            not loaded_match,
            not (assignment.get("mode") == "preferred" and assignment.get("printerId") == printer_id),
            duration if duration is not None else float("inf"),
            job["id"],
        )
        ranked.append((key, job))
    ranked.sort(key=lambda item: item[0])
    for index, (key, job) in enumerate(ranked):
        reason = "highest_rank"
        if index:
            reason = next(factor for factor, left, right in zip(factors, ranked[0][0], key) if left != right)
        reasons = [{"code": reason}]
        if index == 0 and len(ranked) > 1:
            reasons.append({"code": next(
                factor for factor, left, right in zip(factors, key, ranked[1][0]) if left != right
            )})
        explanations.append({
            "jobId": job["id"],
            "status": "selected" if index == 0 else "ranked_behind",
            "reasons": reasons,
            "rank": index + 1,
        })
    return {
        "printerId": printer_id,
        "selectedJobId": ranked[0][1]["id"] if ranked else None,
        "jobs": explanations,
        "reasons": [{"code": printer_reason}] if printer_reason else [],
    }
