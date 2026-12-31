from datetime import datetime, timezone

from backend.app.inventory import MaterialInventory
from backend.app.scheduler import select_next_job


def test_run_next_precedes_urgent_due_date() -> None:
    inventory = MaterialInventory()
    inventory.add_material(material_type="PLA", color="black", amount_grams=500)
    jobs = [
        {
            "id": "run-next-job",
            "state": "ready",
            "executionData": {"material": "PLA"},
            "schedulingData": {"manualDirective": "run_next"},
        },
        {
            "id": "urgent-job",
            "state": "ready",
            "executionData": {"material": "PLA"},
            "schedulingData": {"dueDate": "2026-01-01"},
        },
    ]

    decision = select_next_job(
        jobs,
        "p1",
        {"id": "p1", "availability": "available"},
        inventory,
        now=datetime(2026, 1, 1, 12, tzinfo=timezone.utc),
    )

    assert decision["selectedJobId"] == "run-next-job"


def test_scheduler_explains_when_run_next_changes_the_decision() -> None:
    inventory = MaterialInventory()
    inventory.add_material(material_type="PLA", color="black", amount_grams=500)
    jobs = [
        {
            "id": "run-next-job",
            "state": "ready",
            "executionData": {"material": "PLA"},
            "schedulingData": {"manualDirective": "run_next"},
        },
        {
            "id": "urgent-job",
            "state": "ready",
            "executionData": {"material": "PLA"},
            "schedulingData": {"dueDate": "2026-01-01"},
        },
    ]

    decision = select_next_job(
        jobs,
        "p1",
        {"id": "p1", "availability": "available"},
        inventory,
        now=datetime(2026, 1, 1, 12, tzinfo=timezone.utc),
    )

    selected = next(job for job in decision["jobs"] if job["status"] == "selected")
    assert selected["jobId"] == "run-next-job"
    assert {reason["code"] for reason in selected["reasons"]} >= {"run_next"}


def test_ineligible_run_next_job_cannot_bypass_hard_eligibility() -> None:
    inventory = MaterialInventory()
    inventory.add_material(material_type="PLA", color="black", amount_grams=500)
    jobs = [
        {
            "id": "blocked-run-next",
            "state": "ready",
            "executionData": {"material": "PLA", "requirements": {"enclosure": True}},
            "schedulingData": {"manualDirective": "run_next"},
        },
        {
            "id": "eligible-job",
            "state": "ready",
            "executionData": {"material": "PLA"},
            "schedulingData": {},
        },
    ]

    decision = select_next_job(
        jobs, "p1", {"id": "p1", "availability": "available", "enclosure": False}, inventory
    )

    assert decision["selectedJobId"] == "eligible-job"
    blocked = next(job for job in decision["jobs"] if job["jobId"] == "blocked-run-next")
    assert blocked["status"] == "blocked"
    assert {reason["code"] for reason in blocked["reasons"]} >= {"enclosure_required"}
