import json

import pytest
from fastapi.testclient import TestClient


@pytest.mark.parametrize("availability", ["unknown", "unavailable"])
def test_empty_queue_decision_explains_why_printer_is_not_available(
    client: TestClient, availability: str
) -> None:
    assert client.put("/api/v1/printers/p1", json={"enclosure": False}).status_code == 200
    if availability == "unavailable":
        assert client.patch(
            "/api/v1/printers/p1/state", json={"availability": availability}
        ).status_code == 200

    decision = client.get("/api/v1/printers/p1/scheduler-decision")

    assert decision.status_code == 200
    assert decision.json()["selectedJobId"] is None
    assert availability in json.dumps(decision.json()).lower()
