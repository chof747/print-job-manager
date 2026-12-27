import pytest
from fastapi.testclient import TestClient


@pytest.mark.parametrize(
    "loaded_material",
    [
        {"materialType": "PLA", "color": "red"},
        {"materialType": "PETG", "color": "black"},
        None,
    ],
    ids=["wrong-color", "wrong-type", "no-material"],
)
def test_unconfirmed_loaded_material_does_not_prefer_or_block_a_job(
    client: TestClient, loaded_material: dict[str, str] | None
) -> None:
    assert client.put("/api/v1/printers/p1", json={"enclosure": False}).status_code == 200
    assert client.patch(
        "/api/v1/printers/p1/state",
        json={"availability": "available", "loadedMaterial": loaded_material},
    ).status_code == 200
    for color in ("black", "white"):
        assert client.post(
            "/api/v1/inventory/materials",
            json={"materialType": "PLA", "color": color, "amountGrams": 500},
        ).status_code == 201

    job_ids = []
    for color in ("black", "white"):
        imported = client.post(
            "/api/v1/import",
            files={"file": (f"{color}.gcode", f"; {color}\nG28\n".encode(), "text/x.gcode")},
        )
        assert imported.status_code == 201
        created = client.post(
            f"/api/v1/import/{imported.json()['artifact']['id']}/jobs",
            json={"material": "PLA", "requirements": {"material": {"color": color, "amountGrams": 100}}},
        )
        assert created.status_code == 201
        job = created.json()
        job_ids.append(job["id"])
        if color == "white":
            assert client.patch(
                f"/api/v1/jobs/{job['id']}/scheduling",
                json={"expectedVersion": job["version"], "printerAssignment": {"mode": "preferred", "printerId": "p1"}},
            ).status_code == 200

    response = client.get("/api/v1/printers/p1/scheduler-decision")
    assert response.status_code == 200
    assert response.json()["selectedJobId"] == job_ids[1]
    black_job = next(job for job in response.json()["jobs"] if job["jobId"] == job_ids[0])
    assert black_job["status"] == "ranked_behind"
