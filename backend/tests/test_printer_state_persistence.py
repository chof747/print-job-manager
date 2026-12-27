import json
import subprocess
import sys

from fastapi.testclient import TestClient


def test_manual_printer_state_survives_fresh_application_process(client: TestClient) -> None:
    assert client.put("/api/v1/printers/p1", json={"enclosure": False}).status_code == 200
    updated = client.patch(
        "/api/v1/printers/p1/state",
        json={
            "availability": "available",
            "loadedMaterial": {"materialType": "PLA", "color": "black"},
        },
    )
    assert updated.status_code == 200

    process = subprocess.run(
        [
            sys.executable,
            "-c",
            (
                "import json; from fastapi.testclient import TestClient; "
                "from backend.app.main import app; "
                "client = TestClient(app); "
                "response = client.get('/api/v1/printers/p1/state'); "
                "print(json.dumps({'status': response.status_code, 'body': response.json()})); "
                "client.close()"
            ),
        ],
        capture_output=True,
        text=True,
        timeout=15,
        check=True,
    )
    result = json.loads(process.stdout)
    assert result["status"] == 200
    assert result["body"]["availability"] == "available"
    assert result["body"]["loadedMaterial"] == {"materialType": "PLA", "color": "black"}
    assert result["body"]["source"] == "manual"
