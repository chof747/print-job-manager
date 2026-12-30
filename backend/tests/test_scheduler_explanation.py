from datetime import datetime, timezone

from fastapi.testclient import TestClient

from backend.app.inventory import MaterialInventory
from backend.app.scheduler import select_next_job


def test_urgency_precedes_priority_and_explains_blocked_and_ranked_jobs(client: TestClient):
    assert client.put("/api/v1/printers/printer", json={"enclosure": False}).status_code == 200
    assert client.patch("/api/v1/printers/printer/state", json={"availability": "available"}).status_code == 200
    state = client.get("/api/v1/printers/printer/state").json()
    inventory = MaterialInventory()
    inventory.add_material("PLA", "black", 1000)

    def job(job_id, priority, due, printer=None):
        return {
            "id": job_id, "state": "ready",
            "executionData": {"material": "PLA", "requirements": {}},
            "schedulingData": {
                "priority": priority, "dueDate": due,
                "printerAssignment": printer,
            },
        }

    jobs = [
        job("urgent", 0, "2026-01-01"),
        job("high", 100, "2026-02-01"),
        job("blocked", 1000, None, {"mode": "required", "printerId": "other"}),
    ]
    result = select_next_job(
        jobs, "printer", {"id": "printer", **state}, inventory,
        now=datetime(2026, 1, 1, 12, tzinfo=timezone.utc),
    )
    assert result["selectedJobId"] == "urgent"
    explanations = {item["jobId"]: item for item in result["jobs"]}
    assert explanations["high"]["reasons"] == [{"code": "urgent_due_date"}]
    assert explanations["blocked"]["reasons"] == [{"code": "required_printer_mismatch"}]


def test_equal_jobs_use_stable_id(client: TestClient):
    assert client.put("/api/v1/printers/p", json={"enclosure": False}).status_code == 200
    assert client.patch("/api/v1/printers/p/state", json={"availability": "available"}).status_code == 200
    state = client.get("/api/v1/printers/p/state").json()
    inventory = MaterialInventory()
    inventory.add_material("PLA", "black", 1000)
    jobs = [
        {"id": name, "state": "ready", "executionData": {"material": "PLA", "requirements": {}}, "schedulingData": {"priority": 0}}
        for name in ("b", "a")
    ]
    result = select_next_job(jobs, "p", {"id": "p", **state}, inventory)
    assert result["selectedJobId"] == "a"
    assert result["jobs"][1]["reasons"] == [{"code": "job_id"}]
