import fcntl
import hashlib
import logging
import math
import os
import re
import tempfile
from contextlib import contextmanager, nullcontext
from copy import deepcopy
from datetime import date
from pathlib import Path
from threading import Lock
from typing import Annotated, Literal, Protocol
from uuid import uuid4

from fastapi import APIRouter, File, HTTPException, Query, Response, UploadFile, status
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator
from pydantic.json_schema import SkipJsonSchema

from ...cockpit import CockpitFilters, filter_queue_jobs, project_cockpit
from ...config import get_settings
from ...eligibility import InventoryAvailability, evaluate_eligibility
from ...persistence.eligibility_repositories import (
    SqlAlchemyMaterialInventory,
    SqlAlchemyPrinterCatalog,
)
from ...persistence.import_repository import SqlAlchemyImportRepository
from ...persistence.job_repository import (
    JobNotReady,
    SchedulingVersionConflict,
    SqlAlchemyJobRepository,
)

router = APIRouter()
logger = logging.getLogger(__name__)


class BuildVolumeRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    x: float = Field(gt=0, allow_inf_nan=False, strict=True)
    y: float = Field(gt=0, allow_inf_nan=False, strict=True)
    z: float = Field(gt=0, allow_inf_nan=False, strict=True)


class MaterialRequirement(BaseModel):
    model_config = ConfigDict(extra="forbid")

    color: str | SkipJsonSchema[None] = None
    amount_grams: float | SkipJsonSchema[None] = Field(default=None, alias="amountGrams", gt=0, allow_inf_nan=False)


class HardRequirements(BaseModel):
    model_config = ConfigDict(extra="forbid")

    enclosure: Annotated[bool, Field(strict=True)] | SkipJsonSchema[None] = None
    hardened_nozzle: Annotated[bool, Field(strict=True)] | SkipJsonSchema[None] = Field(default=None, alias="hardenedNozzle")
    material: MaterialRequirement | SkipJsonSchema[None] = None
    build_volume: BuildVolumeRequest | SkipJsonSchema[None] = Field(default=None, alias="buildVolume")


class CreateJobRequest(BaseModel):
    model_config = ConfigDict(extra="allow")

    material: str | None = None
    requirements: HardRequirements | SkipJsonSchema[None] = None
    nozzle_diameter: object = Field(
        default=None, alias="nozzleDiameter", json_schema_extra={"type": "number", "exclusiveMinimum": 0}
    )

    @model_validator(mode="before")
    @classmethod
    def validate_enclosure_requirement(cls, value: object) -> object:
        if isinstance(value, dict):
            requirements = value.get("requirements")
            if "requirements" in value and not isinstance(requirements, dict):
                raise ValueError("requirements must be an object")
            if isinstance(requirements, dict) and requirements.keys() - {"enclosure", "material", "hardenedNozzle", "buildVolume"}:
                raise ValueError("unknown hard requirement")
            if isinstance(requirements, dict) and "buildVolume" in requirements and not isinstance(requirements["buildVolume"], dict):
                raise ValueError("buildVolume requirement must be an object")
            if isinstance(requirements, dict) and "enclosure" in requirements:
                if not isinstance(requirements["enclosure"], bool):
                    raise ValueError("enclosure requirement must be a boolean")
            if isinstance(requirements, dict) and "hardenedNozzle" in requirements:
                if not isinstance(requirements["hardenedNozzle"], bool):
                    raise ValueError("hardenedNozzle requirement must be a boolean")
            if isinstance(requirements, dict) and "material" in requirements:
                material = requirements["material"]
                if not isinstance(material, dict) or not material or set(material) - {"color", "amountGrams"}:
                    raise ValueError("material requirement must contain color or amountGrams")
                amount = material.get("amountGrams")
                color = material.get("color")
                if (("color" in material and (not isinstance(color, str) or not color.strip()))
                    or ("amountGrams" in material and (isinstance(amount, bool) or not isinstance(amount, (int, float))
                    or not math.isfinite(amount) or amount <= 0))):
                    raise ValueError("invalid material requirement")
        return value


class PreferredPrinterAssignment(BaseModel):
    mode: Literal["preferred", "required"]
    printer_id: str = Field(alias="printerId", max_length=255)

    @field_validator("printer_id")
    @classmethod
    def reject_blank_printer_id(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("printer ID cannot be blank")
        return value


class SchedulingDataResponse(BaseModel):
    model_config = ConfigDict(extra="allow")

    priority: int
    manual_directive: Literal["run_next"] | None = Field(default=None, alias="manualDirective")
    due_date: date | None = Field(default=None, alias="dueDate")
    notes: str | None = None
    tags: list[str] | None = None
    printer_assignment: PreferredPrinterAssignment | None = Field(
        default=None, alias="printerAssignment"
    )


class ExecutionDataResponse(BaseModel):
    model_config = ConfigDict(extra="allow")

    material: str | None = None
    artifact_filename: str | None = Field(default=None, alias="artifactFilename")
    nozzle_diameter: float | None = Field(default=None, alias="nozzleDiameter")
    requirements: HardRequirements | SkipJsonSchema[None] = None


class SchedulingJobResponse(BaseModel):
    model_config = ConfigDict(extra="allow")

    id: str
    state: str
    version: int
    execution_data: ExecutionDataResponse = Field(alias="executionData")
    scheduling_data: SchedulingDataResponse = Field(alias="schedulingData")


class QueueResponse(BaseModel):
    jobs: list[SchedulingJobResponse]


class CockpitResponse(BaseModel):
    active_jobs: list[SchedulingJobResponse] = Field(alias="activeJobs")
    failures: list[SchedulingJobResponse]
    recent_history: list[SchedulingJobResponse] = Field(alias="recentHistory")


class UpdateSchedulingRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    expected_version: int = Field(alias="expectedVersion")
    priority: int | SkipJsonSchema[None] = Field(default=None, ge=-(2**31), le=2**31 - 1)
    due_date: date | None = Field(default=None, alias="dueDate")
    notes: str | None = None
    tags: list[Annotated[str, Field(max_length=255)]] | SkipJsonSchema[None] = None
    printer_assignment: PreferredPrinterAssignment | None = Field(
        default=None, alias="printerAssignment"
    )

    @field_validator("priority", "tags", mode="before")
    @classmethod
    def reject_null_scheduling_fields(cls, value: object) -> object:
        if value is None:
            raise ValueError("field cannot be null")
        return value

    @field_validator("priority", mode="before")
    @classmethod
    def reject_boolean_priority(cls, value: object) -> object:
        if isinstance(value, bool):
            raise ValueError("priority cannot be a boolean")
        return value

    @field_validator("tags")
    @classmethod
    def reject_duplicate_tags(cls, value: list[str] | None) -> list[str] | None:
        if value is not None and len(value) != len(set(value)):
            raise ValueError("tags must be unique")
        return value

    @model_validator(mode="before")
    @classmethod
    def reject_execution_data_changes(cls, value: object) -> object:
        if isinstance(value, dict) and any(
            key in value
            for key in (
                "executionData",
                "artifactRef",
                "artifactFilename",
                "material",
                "checksum",
                "extractedMetadata",
                "parsedMetadataSnapshot",
            )
        ):
            raise ValueError(
                "executionData is immutable after queueing; create a replacement job instead"
            )
        if isinstance(value, dict):
            allowed = {field.alias or name for name, field in cls.model_fields.items()}
            unknown = value.keys() - allowed
            if unknown:
                raise ValueError(
                    f"Unknown scheduling fields: {', '.join(sorted(unknown))}. "
                    "Execution data is immutable after queueing; create a replacement job instead"
                )
        return value


class ArtifactStorage(Protocol):
    def store(self, *, filename: str, media_type: str, content: bytes) -> str: ...


class GcodeParsingService(Protocol):
    def parse(self, *, artifact_id: str, content: bytes) -> dict[str, object]: ...


class ImportRepository(Protocol):
    @property
    def imported_artifact_ids(self) -> set[str]: ...

    def save_import(
        self,
        *,
        artifact_id: str,
        filename: str,
        media_type: str,
        parsed: dict[str, object],
    ) -> None: ...

    def load_import(self, artifact_id: str) -> dict[str, object] | None: ...


class JobRepository(Protocol):
    def create_ready_job(
        self, *, job: dict[str, object], creation_history: dict[str, object]
    ) -> tuple[dict[str, object], bool]: ...

    def active_queue(self) -> dict[str, list[object]]: ...

    def cockpit_jobs(self) -> list[dict[str, object]]: ...

    def get_job(self, job_id: str) -> dict[str, object] | None: ...

    def update_scheduling(
        self,
        *,
        job_id: str,
        scheduling_data: dict[str, object],
        expected_version: int | None,
    ) -> dict[str, object] | None: ...


class InMemoryStorage:
    def __init__(self) -> None:
        self.artifact_ids: set[str] = set()
        self.artifacts: dict[str, bytes] = {}

    def store(self, *, filename: str, media_type: str, content: bytes) -> str:
        artifact_id = f"sha256:{hashlib.sha256(content).hexdigest()}"
        self.artifact_ids.add(artifact_id)
        self.artifacts[artifact_id] = content
        return artifact_id

    def retrieve(self, artifact_id: str) -> bytes:
        return self.artifacts[artifact_id]


class FileSystemStorage:
    def __init__(self, path: Path) -> None:
        self.path = path

    @contextmanager
    def import_lock(self, digest: str):
        del digest
        self.path.mkdir(parents=True, exist_ok=True)
        lock = os.open(self.path, os.O_RDONLY)
        try:
            fcntl.flock(lock, fcntl.LOCK_SH)
            yield lock
        finally:
            os.close(lock)

    def store(self, *, filename: str, media_type: str, content: bytes) -> str:
        del media_type
        artifact_id = hashlib.sha256(content).hexdigest()
        self.path.mkdir(parents=True, exist_ok=True)
        target = self.path / artifact_id.removeprefix("sha256:")
        descriptor, temporary_path = tempfile.mkstemp(dir=self.path)
        try:
            with os.fdopen(descriptor, "wb") as temporary_file:
                temporary_file.write(content)
                temporary_file.flush()
                os.fsync(temporary_file.fileno())
            os.replace(temporary_path, target)
            directory_descriptor = os.open(self.path, os.O_RDONLY)
            try:
                os.fsync(directory_descriptor)
            finally:
                os.close(directory_descriptor)
        finally:
            if os.path.exists(temporary_path):
                os.unlink(temporary_path)
        return artifact_id

    def retrieve(self, artifact_id: str) -> bytes:
        content = (self.path / artifact_id.removeprefix("sha256:")).read_bytes()
        if hashlib.sha256(content).hexdigest() != artifact_id.removeprefix("sha256:"):
            raise ValueError("artifact content does not match its sha256 identifier")
        return content

    def delete(self, artifact_id: str) -> None:
        (self.path / artifact_id.removeprefix("sha256:")).unlink(missing_ok=True)


artifact_storage = FileSystemStorage(get_settings().artifact_storage_path)


class GcodeParser:
    parser_id = "gcode-metadata"
    parser_version = "1"

    def parse(self, *, artifact_id: str, content: bytes) -> dict[str, object]:
        del artifact_id
        extracted_metadata: dict[str, object] = {}
        provenance: dict[str, object] = {}
        diagnostics: list[object] = []
        malformed_fields: set[str] = set()
        candidates: dict[str, list[tuple[object, str, str]]] = {}
        lines = content.splitlines()
        summary_parser = (
            "bambu-family"
            if any(
                re.fullmatch(rb";[ \t]*generated by Bambu Studio(?:[ \t]+.*)?", line)
                for line in lines
            )
            else "orca-family"
        )

        def add_candidate(
            field: str, value: object, *, parser: str, source_key: str
        ) -> None:
            candidates.setdefault(field, []).append((value, parser, source_key))

        def add_malformed(field: str, source_key: str) -> None:
            if field not in malformed_fields:
                malformed_fields.add(field)
                diagnostics.append(
                    {"code": "malformed_metadata", "sourceKey": source_key}
                )

        def duration_seconds(value: bytes) -> int | None:
            duration = re.fullmatch(
                rb"(?:(\d+)h)?[ \t]*(?:(\d+)m)?[ \t]*(?:(\d+)s)?[ \t]*",
                value,
            )
            if duration is None or not any(duration.groups()):
                return None
            hours, minutes, seconds = (
                int(unit) if unit is not None else 0 for unit in duration.groups()
            )
            return hours * 3600 + minutes * 60 + seconds

        for line in lines:
            material = re.fullmatch(rb";[ \t]*filament_type[ \t]*=[ \t]*(.*)", line)
            if material is not None:
                try:
                    value = material.group(1).strip(b" \t").decode("utf-8")
                except UnicodeDecodeError:
                    add_malformed("material", "filament_type")
                else:
                    if value:
                        add_candidate(
                            "material",
                            value,
                            parser="prusa-family",
                            source_key="filament_type",
                        )
                    else:
                        add_malformed("material", "filament_type")
            elif re.match(rb";[ \t]*filament_type[ \t]*=", line):
                add_malformed("material", "filament_type")

            prusa_duration = re.fullmatch(
                rb";[ \t]*estimated printing time \(normal mode\)[ \t]*=[ \t]*(.*)",
                line,
            )
            if prusa_duration is not None:
                value = duration_seconds(prusa_duration.group(1))
                if value is None:
                    add_malformed(
                        "estimatedDuration", "estimated printing time (normal mode)"
                    )
                else:
                    add_candidate(
                        "estimatedDuration",
                        value,
                        parser="prusa-family",
                        source_key="estimated printing time (normal mode)",
                    )
            elif re.match(
                rb";[ \t]*estimated printing time \(normal mode\)[ \t]*=", line
            ):
                add_malformed(
                    "estimatedDuration", "estimated printing time (normal mode)"
                )

            cura_duration = re.fullmatch(rb";TIME:(\d+)[ \t]*", line)
            if cura_duration is not None:
                add_candidate(
                    "estimatedDuration",
                    int(cura_duration.group(1)),
                    parser="cura-family",
                    source_key="TIME",
                )
            elif re.match(rb";TIME:", line):
                add_malformed("estimatedDuration", "TIME")

            summary_duration = re.fullmatch(
                rb";[ \t]*total estimated time:[ \t]*(.*)", line
            )
            if summary_duration is not None:
                value = duration_seconds(summary_duration.group(1))
                if value is None:
                    add_malformed("estimatedDuration", "total estimated time")
                else:
                    add_candidate(
                        "estimatedDuration",
                        value,
                        parser=summary_parser,
                        source_key="total estimated time",
                    )
            elif re.match(rb";[ \t]*total estimated time:", line):
                add_malformed("estimatedDuration", "total estimated time")

            filament_weight = re.fullmatch(
                rb";[ \t]*total filament used \[g\][ \t]*=[ \t]*(\d+(?:\.\d+)?)[ \t]*",
                line,
            )
            if filament_weight is not None:
                add_candidate(
                    "filamentWeightGrams",
                    float(filament_weight.group(1)),
                    parser=summary_parser,
                    source_key="total filament used [g]",
                )
            elif re.match(rb";[ \t]*total filament used \[g\][ \t]*=", line):
                add_malformed("filamentWeightGrams", "total filament used [g]")

            if re.match(rb";[ \t]*material_name[ \t]*=", line):
                diagnostics.append(
                    {"code": "unsupported_metadata", "sourceKey": "material_name"}
                )

        for field, field_candidates in candidates.items():
            if field in malformed_fields:
                continue
            value, parser, source_key = field_candidates[0]
            if any(candidate[0] != value for candidate in field_candidates[1:]):
                diagnostics.append(
                    {"code": "conflicting_metadata", "sourceKey": source_key}
                )
                continue
            extracted_metadata[field] = value
            provenance[field] = {"parser": parser, "sourceKey": source_key}
        if extracted_metadata:
            return {
                "extractedMetadata": extracted_metadata,
                "provenance": provenance,
                "missingPlanningValues": []
                if "material" in extracted_metadata
                else ["material"],
                "diagnostics": diagnostics,
            }
        return {"missingPlanningValues": ["material"], "diagnostics": diagnostics}


class InMemoryImportRepository:
    def __init__(self) -> None:
        self.imported_artifact_ids: set[str] = set()
        self.records: dict[str, dict[str, object]] = {}

    def save_import(
        self,
        *,
        artifact_id: str,
        filename: str,
        media_type: str,
        parsed: dict[str, object],
    ) -> None:
        self.imported_artifact_ids.add(artifact_id)
        self.records.setdefault(
            artifact_id,
            {"filename": filename, "mediaType": media_type, "parsed": deepcopy(parsed)},
        )

    def load_import(self, artifact_id: str) -> dict[str, object] | None:
        record = self.records.get(artifact_id)
        return deepcopy(record) if record is not None else None


class InMemoryJobRepository:
    def __init__(self) -> None:
        self.active_jobs: list[dict[str, object]] = []
        self.job_history: list[dict[str, object]] = []
        self.lock = Lock()

    def create_ready_job(
        self, *, job: dict[str, object], creation_history: dict[str, object]
    ) -> tuple[dict[str, object], bool]:
        with self.lock:
            self.active_jobs.append(job)
            self.job_history.append(creation_history)
        return job, True

    def active_queue(self) -> dict[str, list[object]]:
        with self.lock:
            jobs: list[object] = []
            for job in self.active_jobs:
                jobs.append(deepcopy(job))
            return {"jobs": jobs}

    def cockpit_jobs(self) -> list[dict[str, object]]:
        with self.lock:
            return deepcopy(self.active_jobs)

    def get_job(self, job_id: str) -> dict[str, object] | None:
        with self.lock:
            for job in self.active_jobs:
                if job["id"] == job_id:
                    return deepcopy(job)
        return None

    def update_scheduling(
        self,
        *,
        job_id: str,
        scheduling_data: dict[str, object],
        expected_version: int | None,
    ) -> dict[str, object] | None:
        with self.lock:
            for job in self.active_jobs:
                if job["id"] == job_id:
                    if scheduling_data.get("manualDirective") == "run_next" and job["state"] != "ready":
                        raise JobNotReady
                    current_version = job["version"]
                    if not isinstance(current_version, int):
                        raise TypeError("version must be an integer")
                    if (
                        expected_version is not None
                        and expected_version != current_version
                    ):
                        raise SchedulingVersionConflict(current_version)
                    current_scheduling_data = job["schedulingData"]
                    if not isinstance(current_scheduling_data, dict):
                        raise TypeError("schedulingData must be an object")
                    current_scheduling_data.update(deepcopy(scheduling_data))
                    job["version"] = current_version + 1
                    return deepcopy(job)
        return None


class ImportService:
    def __init__(
        self,
        storage: ArtifactStorage | None = None,
        parser: GcodeParsingService | None = None,
        repository: ImportRepository | None = None,
        job_repository: JobRepository | None = None,
    ) -> None:
        self.import_missing_planning_values: dict[str, list[str]] = {}
        self.import_extracted_metadata: dict[str, object] = {}
        self.storage = storage or artifact_storage
        self.parser = parser or GcodeParser()
        self.repository = repository or (
            InMemoryImportRepository()
            if storage is not None or parser is not None
            else SqlAlchemyImportRepository()
        )
        if isinstance(self.repository, SqlAlchemyImportRepository):
            self.repository.parser_id = getattr(self.parser, "parser_id", type(self.parser).__name__)
            self.repository.parser_version = getattr(self.parser, "parser_version", "unknown")
        # Unit callers can supply an isolated import boundary without requiring a DB.
        self.job_repository = job_repository or (
            InMemoryJobRepository()
            if storage is not None or parser is not None or repository is not None
            else SqlAlchemyJobRepository()
        )

    def import_gcode(
        self, *, filename: str, media_type: str, content: bytes
    ) -> dict[str, object]:
        storage = self.storage
        digest = hashlib.sha256(content).hexdigest()
        lock_context = (
            storage.import_lock(digest)
            if isinstance(storage, FileSystemStorage)
            else nullcontext(None)
        )
        with lock_context as lock:
            existed = (
                isinstance(storage, FileSystemStorage)
                and (storage.path / digest).exists()
            )
            artifact_id = storage.store(
                filename=filename, media_type=media_type, content=content
            )
            try:
                parsed = self.parser.parse(artifact_id=artifact_id, content=content)
                supported_fields = {
                    "material", "estimatedDuration", "filamentWeightGrams",
                    "nozzleDiameter", "layerHeight", "dimensions", "slicer",
                    "printerProfile",
                }
                for key in ("extractedMetadata", "provenance"):
                    values = parsed.get(key)
                    if isinstance(values, dict):
                        parsed[key] = {
                            field: value for field, value in values.items()
                            if field in supported_fields
                        }
                missing_planning_values = _missing_planning_values(parsed)
                import_id = self.repository.save_import(
                    artifact_id=artifact_id,
                    filename=filename,
                    media_type=media_type,
                    parsed=parsed,
                )
            except Exception:
                if (
                    isinstance(storage, FileSystemStorage)
                    and not existed
                    and lock is not None
                ):
                    try:
                        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                    except BlockingIOError:
                        pass
                    else:
                        try:
                            existing = self.repository.load_import(artifact_id)
                        except Exception:
                            # When the authority is unavailable, deleting is unsafe.
                            logger.warning(
                                "Could not verify artifact before cleanup",
                                exc_info=True,
                            )
                        else:
                            if existing is None:
                                storage.delete(artifact_id)
                raise
        original_filename, original_media_type = filename, media_type
        record_loader = getattr(self.repository, "load_import", None)
        record = record_loader(import_id or artifact_id) if callable(record_loader) else None
        if record is not None:
            persisted = record.get("parsed")
            if not isinstance(persisted, dict):
                raise TypeError("persisted import parsed snapshot must be an object")
            parsed = persisted
            missing_planning_values = _missing_planning_values(parsed)
            if isinstance(record.get("filename"), str):
                filename = record["filename"]
            if isinstance(record.get("mediaType"), str):
                media_type = record["mediaType"]
        self.import_missing_planning_values[artifact_id] = missing_planning_values
        if "extractedMetadata" in parsed:
            self.import_extracted_metadata[artifact_id] = deepcopy(
                parsed["extractedMetadata"]
            )

        imported = {
            "artifact": {
                "id": artifact_id,
                "filename": filename,
                "mediaType": media_type,
            },
            "missingPlanningValues": missing_planning_values,
            "diagnostics": parsed["diagnostics"],
        }
        if import_id is not None:
            imported["import"] = {"id": import_id}
            imported["artifact"]["filename"] = original_filename
            imported["artifact"]["mediaType"] = original_media_type
        for key in ("extractedMetadata", "provenance"):
            if key in parsed:
                imported[key] = deepcopy(parsed[key])
        return imported

    def create_job(
        self,
        *,
        artifact_id: str,
        material: str | None,
        planning_values: dict[str, object] | None = None,
    ) -> dict[str, object]:
        return self.create_job_with_status(
            artifact_id=artifact_id,
            material=material,
            planning_values=planning_values,
        )[0]

    def get_import(self, artifact_id: str) -> dict[str, object] | None:
        context_loader = getattr(self.repository, "load_context", None)
        context = context_loader(artifact_id) if callable(context_loader) else None
        record = self.repository.load_import(artifact_id)
        if record is None:
            return None
        if context is not None:
            artifact_id = context["artifact_id"]
        parsed = record["parsed"]
        if not isinstance(parsed, dict):
            raise TypeError("persisted import facts must be an object")
        review: dict[str, object] = {
            "artifact": {
                "id": artifact_id,
                "filename": record["filename"],
                "mediaType": record["mediaType"],
            },
            "missingPlanningValues": _missing_planning_values(parsed),
            "diagnostics": parsed["diagnostics"],
        }
        if context is not None:
            review["import"] = {"id": context["id"]}
            review["artifact"]["filename"] = context["filename"]
            review["artifact"]["mediaType"] = context["mediaType"]
        for key in ("extractedMetadata", "provenance"):
            if key in parsed:
                review[key] = deepcopy(parsed[key])
        return review

    def create_job_with_status(
        self,
        *,
        artifact_id: str,
        material: str | None,
        planning_values: dict[str, object] | None = None,
    ) -> tuple[dict[str, object], bool]:
        record_loader = getattr(self.repository, "load_import", None)
        record = record_loader(artifact_id) if callable(record_loader) else None
        if record is not None:
            artifact_id = record.get("artifact_id", artifact_id)
            parsed = record["parsed"]
            if not isinstance(parsed, dict):
                raise TypeError("persisted import parsed snapshot must be an object")
            missing_planning_values = _missing_planning_values(parsed)
            extracted_metadata = parsed.get("extractedMetadata")
            filename = record.get("filename")
        elif artifact_id in self.repository.imported_artifact_ids:
            missing_planning_values = self.import_missing_planning_values[artifact_id]
            extracted_metadata = self.import_extracted_metadata.get(artifact_id)
            filename = None
        else:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND)
        unsupported = sorted(
            set(missing_planning_values) - {"material", "nozzleDiameter"}
        )
        if unsupported:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail={"unsupportedPlanningValues": unsupported},
            )
        if isinstance(extracted_metadata, dict):
            extracted_material = extracted_metadata.get("material")
            if isinstance(extracted_material, str):
                material = extracted_material
        planning_values = planning_values or {}
        planning_values["material"] = material
        missing_values = []
        for value in missing_planning_values:
            planning_value = planning_values.get(value)
            if planning_value is None or (
                isinstance(planning_value, str) and not planning_value.strip()
            ):
                missing_values.append(value)
        if missing_values:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail={"missingPlanningValues": missing_values},
            )
        extracted_nozzle = extracted_metadata.get("nozzleDiameter") if isinstance(extracted_metadata, dict) else None
        if "nozzleDiameter" in planning_values and extracted_nozzle is None:
            nozzle = planning_values["nozzleDiameter"]
            try:
                if isinstance(nozzle, bool):
                    raise TypeError
                nozzle_value = float(nozzle)
            except (TypeError, ValueError, OverflowError):
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                    detail="nozzleDiameter must be a positive finite number",
                ) from None
            if not math.isfinite(nozzle_value) or nozzle_value <= 0:
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                    detail="nozzleDiameter must be a positive finite number",
                )
            planning_values["nozzleDiameter"] = nozzle_value

        execution_data: dict[str, object] = {
            "artifactRef": artifact_id,
            "material": material,
        }
        if "requirements" in planning_values:
            execution_data["requirements"] = deepcopy(planning_values["requirements"])
        if isinstance(filename, str):
            execution_data["artifactFilename"] = filename
        execution_data.update(
            {
                value: deepcopy(planning_values[value])
                for value in missing_planning_values
            }
        )
        if extracted_nozzle is not None:
            execution_data["nozzleDiameter"] = extracted_nozzle
        elif "nozzleDiameter" in planning_values:
            execution_data["nozzleDiameter"] = planning_values["nozzleDiameter"]
        if extracted_metadata is not None:
            execution_data["extractedMetadata"] = deepcopy(extracted_metadata)

        job: dict[str, object] = {
            "id": f"job-{uuid4()}",
            "state": "ready",
            "version": 0,
            "executionData": execution_data,
            "schedulingData": {"priority": 0},
        }
        if isinstance(self.job_repository, SqlAlchemyJobRepository) and record is not None:
            job["_parsed_metadata"] = parsed
            extraction = record.get("extraction")
            if isinstance(extraction, dict):
                job["_extraction_id"] = extraction.get("id")
        return self.job_repository.create_ready_job(
            job=job,
            creation_history={"jobId": job["id"], "state": "ready"},
        )

    def active_queue(self) -> dict[str, list[object]]:
        return self.job_repository.active_queue()

    def get_job(self, job_id: str) -> dict[str, object] | None:
        return self.job_repository.get_job(job_id)

    def update_scheduling(
        self,
        *,
        job_id: str,
        scheduling_data: dict[str, object],
        expected_version: int | None,
    ) -> dict[str, object] | None:
        return self.job_repository.update_scheduling(
            job_id=job_id,
            scheduling_data=scheduling_data,
            expected_version=expected_version,
        )


def _missing_planning_values(parsed: dict[str, object]) -> list[str]:
    missing_planning_values = parsed.get("missingPlanningValues")
    if not isinstance(missing_planning_values, list) or not all(
        isinstance(value, str) for value in missing_planning_values
    ):
        raise TypeError("parsed missingPlanningValues must be a list of strings")
    return missing_planning_values


import_service = ImportService()


def get_import_service() -> ImportService:
    return import_service


@router.post("/import", status_code=status.HTTP_201_CREATED)
async def import_gcode(file: UploadFile = File(...)) -> dict[str, object]:  # noqa: B008
    filename = file.filename or "upload"
    if not filename.lower().endswith(".gcode"):
        raise HTTPException(status_code=status.HTTP_415_UNSUPPORTED_MEDIA_TYPE)
    return get_import_service().import_gcode(
        filename=filename,
        media_type=file.content_type or "application/octet-stream",
        content=await file.read(),
    )


@router.post("/import/{artifact_id}/jobs", status_code=status.HTTP_201_CREATED)
async def create_job_from_import(
    artifact_id: str, request: CreateJobRequest, response: Response
) -> dict[str, object]:
    planning_values = request.model_dump(by_alias=True, exclude_unset=True)
    job, created = get_import_service().create_job_with_status(
        artifact_id=artifact_id,
        material=request.material,
        planning_values=planning_values,
    )
    if not created:
        response.status_code = status.HTTP_200_OK
    return job


@router.get("/import/{artifact_id}")
def import_review(artifact_id: str) -> dict[str, object]:
    review = get_import_service().get_import(artifact_id)
    if review is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND)
    return review


@router.get("/queue", response_model=QueueResponse, response_model_exclude_unset=True)
def queue(
    material: str | None = None,
    min_duration_seconds: int | None = Query(default=None, alias="minDurationSeconds"),
    min_priority: int | None = Query(default=None, alias="minPriority"),
) -> dict[str, list[object]]:
    return filter_queue_jobs(
        get_import_service().active_queue(), material, min_duration_seconds, min_priority
    )


@router.get("/cockpit", response_model=CockpitResponse, response_model_exclude_unset=True)
def cockpit(
    diagnostic_code: str | None = Query(default=None, alias="diagnosticCode"),
    material: str | None = None,
    min_duration_seconds: int | None = Query(default=None, alias="minDurationSeconds"),
    min_priority: int | None = Query(default=None, alias="minPriority"),
    due_before: date | None = Query(default=None, alias="dueBefore"),
    tag: str | None = None,
    assignment_mode: str | None = Query(default=None, alias="assignmentMode"),
    max_filament_weight_grams: float | None = Query(default=None, alias="maxFilamentWeightGrams"),
    nozzle_diameter: float | None = Query(default=None, alias="nozzleDiameter"),
    max_dimension_x: float | None = Query(default=None, alias="maxDimensionX"),
    max_dimension_y: float | None = Query(default=None, alias="maxDimensionY"),
    max_dimension_z: float | None = Query(default=None, alias="maxDimensionZ"),
    slicer: str | None = None,
    provenance_parser: str | None = Query(default=None, alias="provenanceParser"),
) -> dict[str, list[dict[str, object]]]:
    return project_cockpit(
        list(get_import_service().job_repository.cockpit_jobs()),
        CockpitFilters(
            diagnostic_code=diagnostic_code,
            material=material,
            min_duration_seconds=min_duration_seconds,
            min_priority=min_priority,
            due_before=due_before,
            tag=tag,
            assignment_mode=assignment_mode,
            max_filament_weight_grams=max_filament_weight_grams,
            nozzle_diameter=nozzle_diameter,
            max_dimension_x=max_dimension_x,
            max_dimension_y=max_dimension_y,
            max_dimension_z=max_dimension_z,
            slicer=slicer,
            provenance_parser=provenance_parser,
        ),
    )

@router.get("/jobs/{job_id}", response_model=SchedulingJobResponse, response_model_exclude_unset=True)
def job_detail(job_id: str) -> dict[str, object]:
    job = get_import_service().get_job(job_id)
    if job is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND)
    return job


@router.put("/jobs/{job_id}/run-next", response_model=SchedulingJobResponse, response_model_exclude_unset=True)
def mark_job_run_next(job_id: str) -> dict[str, object]:
    try:
        job = get_import_service().update_scheduling(
            job_id=job_id, scheduling_data={"manualDirective": "run_next"}, expected_version=None
        )
    except JobNotReady:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Job is not ready") from None
    if job is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND)
    return job


@router.delete("/jobs/{job_id}/run-next", response_model=SchedulingJobResponse, response_model_exclude_unset=True)
def clear_job_run_next(job_id: str) -> dict[str, object]:
    job = get_import_service().update_scheduling(
        job_id=job_id, scheduling_data={"manualDirective": None}, expected_version=None
    )
    if job is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND)
    return job


material_inventory = SqlAlchemyMaterialInventory()


def get_inventory_availability() -> InventoryAvailability:
    return material_inventory


printer_catalog = SqlAlchemyPrinterCatalog()


class PrinterCapabilitiesRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    enclosure: bool = Field(strict=True)
    hardened_nozzle: bool | None = Field(default=None, alias="hardenedNozzle", strict=True)
    nozzle_diameter: float | None = Field(default=None, alias="nozzleDiameter", gt=0, allow_inf_nan=False, strict=True)
    build_volume: BuildVolumeRequest | None = Field(default=None, alias="buildVolume")


class LoadedMaterialRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    material_type: str = Field(alias="materialType", min_length=1)
    color: str = Field(min_length=1)


class PrinterStateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    availability: Literal["available", "unavailable", "unknown"] = "unknown"
    loaded_material: LoadedMaterialRequest | None = Field(default=None, alias="loadedMaterial")


class PrinterStateResponse(BaseModel):
    availability: Literal["available", "unavailable", "unknown"]
    loaded_material: LoadedMaterialRequest | None = Field(alias="loadedMaterial")
    source: str


class SchedulerReason(BaseModel):
    code: str


class SchedulerJobDecision(BaseModel):
    job_id: str = Field(alias="jobId")
    status: str
    reasons: list[SchedulerReason]
    rank: int | None = None


class SchedulerDecisionResponse(BaseModel):
    printer_id: str = Field(alias="printerId")
    selected_job_id: str | None = Field(alias="selectedJobId")
    jobs: list[SchedulerJobDecision]
    reasons: list[SchedulerReason]


class MaterialInventoryRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    material_type: str = Field(alias="materialType", min_length=1)
    color: str = Field(min_length=1)
    amount_grams: float = Field(alias="amountGrams", gt=0, allow_inf_nan=False)


class MaterialAmountCorrection(BaseModel):
    model_config = ConfigDict(extra="forbid")

    amount_grams: float = Field(alias="amountGrams", ge=0, allow_inf_nan=False, strict=True)


@router.get("/printers", response_model=list[str])
def list_printers() -> list[str]:
    return printer_catalog.list_printer_ids()


@router.put("/printers/{printer_id}")
def put_printer(printer_id: str, request: PrinterCapabilitiesRequest) -> dict[str, object]:
    printer_catalog.add_printer(
        printer_id, request.enclosure, request.hardened_nozzle, request.nozzle_diameter,
        request.build_volume.model_dump() if request.build_volume else None,
    )
    return {"id": printer_id, **request.model_dump(by_alias=True)}


@router.get("/printers/{printer_id}/state", response_model=None, responses={200: {"model": PrinterStateResponse}})
def get_printer_state(printer_id: str) -> dict[str, object]:
    state = printer_catalog.get_manual_state(printer_id)
    if state is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND)
    return state


@router.patch("/printers/{printer_id}/state", response_model=None, responses={200: {"model": PrinterStateResponse}})
def patch_printer_state(printer_id: str, request: PrinterStateRequest) -> dict[str, object]:
    if not printer_catalog.update_manual_state(printer_id, request.model_dump(by_alias=True, exclude_unset=True)):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND)
    return get_printer_state(printer_id)


@router.post("/inventory/materials", status_code=status.HTTP_201_CREATED)
def add_inventory_material(request: MaterialInventoryRequest) -> dict[str, object]:
    material_id = material_inventory.add_material(request.material_type, request.color, request.amount_grams)
    return {"id": material_id, **request.model_dump(by_alias=True)}


@router.patch("/inventory/materials/{material_id}")
def correct_inventory_material(material_id: int, request: MaterialAmountCorrection) -> dict[str, object]:
    if not material_inventory.correct_amount(material_id, request.amount_grams):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND)
    return {"id": material_id, "amountGrams": request.amount_grams}


def get_printer_capabilities(printer_id: str) -> dict[str, object] | None:
    return printer_catalog.get_capabilities(printer_id)


class EligibilityFailure(BaseModel):
    code: str


class EligibilityPrinterRequest(BaseModel):
    model_config = ConfigDict(extra="ignore")

    id: str = Field(min_length=1, max_length=255, strict=True)

    @field_validator("id")
    @classmethod
    def reject_blank_id(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("printer ID cannot be blank")
        return value


class EligibilityRequest(BaseModel):
    model_config = ConfigDict(extra="ignore")

    printer: EligibilityPrinterRequest


class EligibilityResponse(BaseModel):
    eligible: bool
    blocked: bool
    failures: list[EligibilityFailure]
    satisfied: list[EligibilityFailure]


@router.post("/jobs/{job_id}/eligibility", response_model=EligibilityResponse)
def job_eligibility(job_id: str, request: EligibilityRequest) -> dict[str, object]:
    """Check trusted printer capabilities against inventory-owned availability."""
    job = get_import_service().get_job(job_id)
    if job is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND)
    printer_id = request.printer.id
    printer = get_printer_capabilities(printer_id)
    return evaluate_eligibility(job, printer_id, printer, get_inventory_availability())


@router.get("/printers/{printer_id}/scheduler-decision", response_model=None, responses={200: {"model": SchedulerDecisionResponse}})
def scheduler_decision(printer_id: str) -> dict[str, object]:
    from ...scheduler import select_next_job

    printer = get_printer_capabilities(printer_id)
    if printer is not None and "availability" not in printer:
        printer = {**printer, **get_printer_state(printer_id)}
    return select_next_job(
        [job for job in get_import_service().active_queue()["jobs"] if isinstance(job, dict)],
        printer_id, printer, get_inventory_availability(),
    )


@router.patch(
    "/jobs/{job_id}/scheduling",
    response_model=SchedulingJobResponse,
    response_model_exclude_unset=True,
)
def update_job_scheduling(
    job_id: str, request: UpdateSchedulingRequest
) -> dict[str, object]:
    scheduling_data = request.model_dump(by_alias=True, exclude_unset=True)
    expected_version = scheduling_data.pop("expectedVersion", None)
    try:
        job = get_import_service().update_scheduling(
            job_id=job_id,
            scheduling_data=scheduling_data,
            expected_version=expected_version,
        )
    except SchedulingVersionConflict as error:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={"code": "version_conflict", "currentVersion": error.current_version},
        ) from error
    if job is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND)
    return job
