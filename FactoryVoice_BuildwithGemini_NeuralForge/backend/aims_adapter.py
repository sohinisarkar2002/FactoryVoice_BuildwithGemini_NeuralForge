
"""AIMS adapter for FactoryVoice.

Uses the AIMS REST API as the single source of truth.
Does not write to the FactoryVoice SQLite Mock CMMS.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import logging
import os
import re
from collections import Counter
from datetime import date, datetime, timezone
from typing import Any
from urllib.parse import quote

import httpx

from backend import policy
from backend.cmms_adapter import CmmsAdapter

logger = logging.getLogger(__name__)

# Same cutoff the duplicate check uses; below it a resolved incident is not 'similar'.
PAST_RESOLUTION_MIN_SIMILARITY = 0.35


def _incident_summary(payload: dict[str, Any]) -> str:
    categories = payload.get("categories") or ["OTHER"]
    state = payload.get("reported_operating_state") or "UNKNOWN"
    safety_concern = "Yes" if payload.get("safety_concern") else "No"
    return (
        f"Categories: {', '.join(categories)}. "
        f"Operating state reported: {state}. "
        f"Safety concern reported: {safety_concern}."
    )


class AimsAdapter(CmmsAdapter):
    supports_cancel = False

    def __init__(
        self,
        base_url: str | None = None,
        token: str | None = None,
        confirmation_secret: str | None = None,
        timeout: float = 12.0,
        client: httpx.Client | None = None,
        expected_role: str = "VIEWER",
    ):
        self.base_url = (
            base_url or os.getenv("AIMS_BASE_URL", "")
        ).rstrip("/")

        self.token = token or ""
        self.confirmation_secret = (
            confirmation_secret
            or os.getenv("FACTORYVOICE_CONFIRMATION_SECRET", "")
        )
        if expected_role not in ("VIEWER", "MANAGER"):
            raise ValueError("FactoryVoice supports Viewer and Manager sessions only.")
        self.expected_role = expected_role

        if not self.base_url:
            raise ValueError("AIMS_BASE_URL is required in AIMS mode.")

        if not self.token:
            raise ValueError("An authenticated AIMS JWT is required in AIMS mode.")

        if not self.confirmation_secret:
            raise ValueError(
                "FACTORYVOICE_CONFIRMATION_SECRET is required in AIMS mode."
            )

        self._client = client or httpx.Client(
            base_url=self.base_url,
            timeout=timeout,
            headers={
                "Content-Type": "application/json",
            },
        )
        self._owns_client = client is None
        # AIMS user id from /api/auth/me; used only as a session-resume key.
        self.user_id: str | None = None

        # Maps verified machine codes to authoritative AIMS machine records.
        self._verified_machines: dict[str, dict] = {}
        self._verified_items: dict[str, dict] = {}

    def validate_session(self) -> dict:
        try:
            response = self._client.get(
                "/api/auth/me",
                headers={"Authorization": f"Bearer {self.token}"},
            )
            response.raise_for_status()
            user = response.json()
            if not isinstance(user, dict) or user.get("role") != self.expected_role:
                return {"status": "ERROR", "message": "AIMS account role is not authorized for this FactoryVoice workflow."}
            self.user_id = str(user["id"]) if user.get("id") else None
            return {"status": "OK", "role": user["role"]}
        except (httpx.HTTPError, ValueError) as exc:
            # Do not pass transport details, URLs, or upstream response content
            # to the model or browser as authentication diagnostics.
            logger.info("AIMS session validation failed (%s).", type(exc).__name__)
            return {"status": "ERROR", "message": "AIMS authentication failed."}

    def close(self) -> None:
        if self._owns_client:
            self._client.close()
        self.token = ""
        self.confirmation_secret = ""
        self._verified_machines.clear()
        self._verified_items.clear()

    # --------------------------------------------------------- HTTP

    def _request(self, method: str, path: str, **kwargs):
        authentication = self.validate_session()
        if authentication.get("status") != "OK":
            return {
                "http_status": 403,
                "data": {},
                "error": "AIMS session is no longer authorized.",
            }

        try:
            headers = dict(kwargs.pop("headers", {}))
            headers["Authorization"] = f"Bearer {self.token}"
            response = self._client.request(method, path, headers=headers, **kwargs)

            try:
                data = response.json()
            except ValueError:
                data = {}

            if not isinstance(data, dict):
                data = {"items": data}

            if response.is_error:
                return {
                    "http_status": response.status_code,
                    "data": data,
                    "error": (
                        f"AIMS returned HTTP {response.status_code}."
                        if response.status_code >= 500
                        else data.get("message")
                        or data.get("error")
                        or f"AIMS returned HTTP {response.status_code}."
                    ),
                }

            return {
                "http_status": response.status_code,
                "data": data,
                "error": None,
            }

        except httpx.HTTPError as exc:
            logger.warning("AIMS API request failed (%s).", type(exc).__name__)
            return {
                "http_status": None,
                "data": {},
                "error": "AIMS API unavailable. Please retry or contact support.",
            }

    @staticmethod
    def _incident_list(data) -> list[dict]:
        """Handle the array response and common wrapped-array formats."""
        if isinstance(data, list):
            return data
        if not isinstance(data, dict):
            return []
        if isinstance(data.get("items"), list):
            return data["items"]

        if isinstance(data.get("incidents"), list):
            return data["incidents"]

        return []

    # ------------------------------------------------ machine lookup

    def lookup_machine(self, machine_id: str) -> dict:
        code = policy.normalize_machine_id(machine_id)

        if not code:
            return {
                "status": "NOT_FOUND",
                "message": "Machine code is required.",
            }

        result = self._request(
            "GET",
            f"/api/orders/machines/{quote(code, safe='')}",
        )

        if result["error"]:
            if result["http_status"] == 404:
                return {
                    "status": "NOT_FOUND",
                    "machine_id": code,
                    "message": "Machine not found in AIMS.",
                }

            return {
                "status": "ERROR",
                "message": result["error"],
            }

        data = result["data"]
        status = data.get("status")

        if status == "NOT_FOUND":
            return {
                "status": "NOT_FOUND",
                "machine_id": code,
                "message": data.get("message", "Machine not found."),
            }

        if status == "DECOMMISSIONED":
            return {
                "status": "DECOMMISSIONED",
                "machine_id": code,
                "message": "Machine is decommissioned in AIMS.",
            }

        if status != "VERIFIED" or not data.get("machine"):
            return {
                "status": "ERROR",
                "message": "AIMS did not return a valid machine verification.",
            }

        source = data["machine"]

        machine = {
            "id": source["id"],
            "machine_id": source["machine_id"],
            "machine_name": source["machine_name"],
            "location": source.get("location") or "Location not specified",
            "status": "ACTIVE",
        }

        self._verified_machines[code] = machine

        return {
            "status": "VERIFIED",
            "message": "Machine verified against AIMS.",
            "machine": machine,
        }

    def lookup_item(self, sku: str) -> dict:
        code = str(sku or "").strip()
        if not code:
            return {"status": "NOT_FOUND", "message": "SKU is required."}

        result = self._request("GET", "/api/items/voice-lookup", params={"code": code})
        if result["error"]:
            if result["http_status"] == 404:
                return {"status": "NOT_FOUND", "sku": code, "message": "SKU not found in AIMS."}
            return {"status": "ERROR", "message": result["error"]}

        source = result["data"]
        item = {
            "id": source.get("id"),
            "sku": source.get("sku"),
            "name": source.get("name"),
        }
        if not all(item.values()):
            return {"status": "ERROR", "message": "AIMS returned an incomplete SKU record."}
        self._verified_items[code.upper()] = item
        return {"status": "VERIFIED", "message": "SKU verified against AIMS.", "item": item}

    def lookup_inventory(self, sku: str) -> dict:
        """Return only operator-safe stock and bin fields for an exact SKU."""
        code = str(sku or "").strip()
        if not code or len(code) > 100:
            return {"status": "VALIDATION_ERROR", "message": "Provide an exact SKU of 1 to 100 characters."}
        result = self._request("GET", "/api/items/voice-lookup", params={"code": code})
        if result["error"]:
            if result["http_status"] == 404:
                return {"status": "NOT_FOUND", "message": "SKU not found in AIMS."}
            return {"status": "ERROR", "message": result["error"]}
        source = result["data"]
        if not all(source.get(key) for key in ("id", "sku", "name")):
            return {"status": "ERROR", "message": "AIMS returned an incomplete SKU record."}
        return {
            "status": "FOUND",
            "item": {
                "sku": source["sku"],
                "name": source["name"],
                "stock_available": source.get("stockLevel"),
                "aisle": source.get("aisle"),
                "rack": source.get("rack"),
                "bin": source.get("bin"),
                "reorder_point": source.get("reorderPoint"),
            },
        }

    def get_my_incidents(self) -> dict:
        result = self._request("GET", "/api/orders/incidents/mine")
        if result["error"]:
            return {"status": "ERROR", "message": result["error"]}
        incidents = self._incident_list(result["data"])
        return {
            "status": "OK",
            "incidents": [
                {
                    "id": row.get("id"),
                    "status": row.get("status"),
                    "incident_type": row.get("incidentType"),
                    "target": ((row.get("item") or {}).get("sku")
                               or (row.get("machine") or {}).get("machineCode")
                               or row.get("warehouseLocation") or "General issue"),
                    "created_at": row.get("createdAt"),
                    "resolution_history": [
                        {"action": event.get("action"), "at": event.get("at")}
                        for event in (row.get("resolutionHistory") or [])
                        if isinstance(event, dict)
                    ],
                }
                for row in incidents if isinstance(row, dict)
            ],
        }

    def get_my_pending_confirmations(self) -> dict:
        """Incidents the Manager marked resolved that this viewer must confirm."""
        mine = self.get_my_incidents()
        if mine.get("status") != "OK":
            return mine
        pending = [
            {
                "id": row["id"],
                "target": row["target"],
                "incident_type": row["incident_type"],
                "created_at": row["created_at"],
            }
            for row in mine["incidents"]
            if row.get("status") == "AWAITING_VIEWER_CONFIRMATION"
        ]
        return {"status": "OK", "pending_count": len(pending), "pending_confirmations": pending}

    def get_my_return_requests(self) -> dict:
        result = self._request("GET", "/api/rma")
        if result["error"]:
            return {"status": "ERROR", "message": result["error"]}
        data = result["data"]
        rows = data.get("items", []) if isinstance(data, dict) else []
        if not isinstance(rows, list):
            rows = []
        return {
            "status": "OK",
            "return_requests": [
                {
                    "id": row.get("id"),
                    "status": row.get("status"),
                    "sku": (row.get("item") or {}).get("sku"),
                    "item_name": (row.get("item") or {}).get("name"),
                    "quantity": row.get("quantity"),
                    "created_at": row.get("createdAt"),
                }
                for row in rows if isinstance(row, dict)
            ],
        }

    def prepare_return_request(self, sku: str, quantity: int, reason: str) -> dict:
        item = self._verified_items.get(str(sku or "").strip().upper())
        if not item:
            return {"status": "NOT_FOUND", "message": "SKU has not been verified against AIMS."}
        if isinstance(quantity, bool) or not isinstance(quantity, int) or quantity < 1:
            return {"status": "VALIDATION_ERROR", "message": "Quantity must be a positive whole number."}
        normalized_reason = " ".join(str(reason or "").split())
        if not normalized_reason or len(normalized_reason) > 2000:
            return {"status": "VALIDATION_ERROR", "message": "Return reason must contain 1 to 2000 characters."}

        payload = {
            "item_id": item["id"],
            "sku": item["sku"],
            "item_name": item["name"],
            "quantity": quantity,
            "reason": normalized_reason,
        }
        canonical = json.dumps(payload, sort_keys=True, separators=(",", ":"))
        payload_hash = hashlib.sha256(canonical.encode("utf-8")).hexdigest()
        confirmation_token = hmac.new(
            self.confirmation_secret.encode("utf-8"),
            payload_hash.encode("utf-8"),
            hashlib.sha256,
        ).hexdigest()
        return {
            "status": "PREPARED",
            "proposal": payload,
            "payload_hash": payload_hash,
            "confirmation_token": confirmation_token,
        }

    def create_return_request(
        self,
        payload: dict,
        idempotency_key: str,
        confirmation_token: str | None,
    ) -> dict:
        item = self._verified_items.get(str(payload.get("sku") or "").upper())
        if not item or item.get("id") != payload.get("item_id"):
            return {"status": "VALIDATION_ERROR", "message": "SKU verification is missing. Nothing was submitted."}
        canonical = json.dumps(payload, sort_keys=True, separators=(",", ":"))
        payload_hash = hashlib.sha256(canonical.encode("utf-8")).hexdigest()
        expected_token = hmac.new(
            self.confirmation_secret.encode("utf-8"),
            payload_hash.encode("utf-8"),
            hashlib.sha256,
        ).hexdigest()
        if not confirmation_token or not hmac.compare_digest(expected_token, confirmation_token):
            return {
                "status": "CONFIRMATION_INVALID",
                "message": "Confirmation did not match the prepared return request. Nothing was submitted.",
            }

        key = str(idempotency_key or "").strip()
        if len(key) < 8 or len(key) > 150:
            return {"status": "VALIDATION_ERROR", "message": "Invalid idempotency key."}

        result = self._request(
            "POST",
            "/api/rma",
            json={
                "itemId": item["id"],
                "quantity": payload["quantity"],
                "reason": payload["reason"],
                "source": "FACTORYVOICE",
                "sourceRequestId": key,
            },
        )
        if result["error"]:
            return {"status": "ERROR", "message": "AIMS did not confirm the return request. " + result["error"]}
        data = result["data"]
        request_id = data.get("id")
        if not request_id:
            return {"status": "ERROR", "message": "AIMS response did not contain a return request ID. Verify AIMS before retrying."}
        duplicate = result["http_status"] == 200 or data.get("duplicate") is True
        return {
            "status": "ALREADY_PROCESSED" if duplicate else "CREATED",
            "return_request_id": request_id,
            "return_request": data,
        }

    # ------------------------------------------------ cycle counts (blind count)

    def _sign(self, payload: dict) -> tuple[str, str]:
        canonical = json.dumps(payload, sort_keys=True, separators=(",", ":"))
        payload_hash = hashlib.sha256(canonical.encode("utf-8")).hexdigest()
        token = hmac.new(
            self.confirmation_secret.encode("utf-8"),
            payload_hash.encode("utf-8"),
            hashlib.sha256,
        ).hexdigest()
        return payload_hash, token

    def prepare_cycle_count(self, sku: str, physical_count: int, notes: str = "") -> dict:
        item = self._verified_items.get(str(sku or "").strip().upper())
        if not item:
            return {"status": "NOT_FOUND", "message": "SKU has not been verified against AIMS."}
        if isinstance(physical_count, bool) or not isinstance(physical_count, int) or physical_count < 0:
            return {"status": "VALIDATION_ERROR", "message": "Physical count must be a non-negative whole number."}
        normalized_notes = " ".join(str(notes or "").split())
        if len(normalized_notes) > 2000:
            return {"status": "VALIDATION_ERROR", "message": "Notes must be 2000 characters or fewer."}

        payload = {
            "item_id": item["id"],
            "sku": item["sku"],
            "item_name": item["name"],
            "physical_count": physical_count,
            "notes": normalized_notes,
        }
        payload_hash, confirmation_token = self._sign(payload)
        return {
            "status": "PREPARED",
            "proposal": payload,
            "payload_hash": payload_hash,
            "confirmation_token": confirmation_token,
        }

    def create_cycle_count(
        self,
        payload: dict,
        idempotency_key: str,
        confirmation_token: str | None,
    ) -> dict:
        item = self._verified_items.get(str(payload.get("sku") or "").upper())
        if not item or item.get("id") != payload.get("item_id"):
            return {"status": "VALIDATION_ERROR", "message": "SKU verification is missing. Nothing was submitted."}
        _, expected_token = self._sign(payload)
        if not confirmation_token or not hmac.compare_digest(expected_token, confirmation_token):
            return {
                "status": "CONFIRMATION_INVALID",
                "message": "Confirmation did not match the prepared cycle count. Nothing was submitted.",
            }

        key = str(idempotency_key or "").strip()
        if len(key) < 8 or len(key) > 150:
            return {"status": "VALIDATION_ERROR", "message": "Invalid idempotency key."}

        body = {
            "itemId": item["id"],
            "physicalCount": payload["physical_count"],
            "source": "FACTORYVOICE",
            "sourceRequestId": key,
        }
        if payload.get("notes"):
            body["notes"] = payload["notes"]
        result = self._request("POST", "/api/cycle-counts", json=body)
        if result["error"]:
            return {"status": "ERROR", "message": "AIMS did not confirm the cycle count. " + result["error"]}
        data = result["data"]
        count_id = data.get("id")
        if not count_id:
            return {"status": "ERROR", "message": "AIMS response did not contain a cycle count ID. Verify AIMS before retrying."}
        duplicate = result["http_status"] == 200 or data.get("duplicate") is True
        return {
            "status": "ALREADY_PROCESSED" if duplicate else "CREATED",
            "cycle_count_id": count_id,
        }

    # ------------------------------------------------ duplicate check

    def find_open_work_orders(
        self,
        machine_id: str,
        categories: list[str],
        symptoms: str,
    ) -> dict:
        return self.find_open_incidents("MACHINE", machine_id, categories, symptoms)

    def find_open_incidents(
        self,
        incident_type: str,
        target_id: str | None,
        categories: list[str],
        symptoms: str,
    ) -> dict:
        kind = str(incident_type or "").upper()
        target = str(target_id or "").strip()
        params: dict[str, str] = {"incidentType": kind}
        if kind == "MACHINE":
            machine = self._verified_machines.get(policy.normalize_machine_id(target))
            if not machine:
                return {"status": "ERROR", "message": "Machine must be verified against AIMS first."}
            params["machineId"] = machine["id"]
        elif kind == "SKU":
            item = self._verified_items.get(target.upper())
            if not item:
                return {"status": "ERROR", "message": "SKU must be verified against AIMS first."}
            params["itemId"] = item["id"]
        elif kind == "LOCATION":
            if not target:
                return {"status": "ERROR", "message": "Warehouse location is required."}
            params["warehouseLocation"] = target
        elif kind != "OTHER":
            return {"status": "ERROR", "message": "Unsupported incident category."}

        result = self._request("GET", "/api/orders/incidents/open", params=params)
        if result["error"]:
            return {"status": "ERROR", "message": f"Could not check AIMS incidents: {result['error']}"}

        incidents = self._incident_list(result["data"])

        def category_summary(incident: dict) -> str:
            summary = str(incident.get("aiSummary") or "")
            if summary.startswith("Categories: "):
                return summary.split(".", 1)[0].removeprefix("Categories: ").strip()
            return summary

        open_incidents = [
            {
                "work_order_id": incident.get("id", "Unknown"),
                "description": incident.get("message", ""),
                "categories": category_summary(incident),
                "state": incident.get("status", "PENDING_REVIEW"),
                "resolution": incident.get("resolutionNote"),
            }
            for incident in incidents
        ]
        duplicates, others = policy.find_duplicates(
            open_incidents,
            policy.parse_categories(categories),
            symptoms,
        )
        # Check for past resolved incidents with historical solutions
        past_resolutions = []
        try:
            from backend.semantic_search import SemanticVectorSearch
        except ImportError:
            from FactoryVoice_BuildwithGemini_NeuralForge.backend.semantic_search import SemanticVectorSearch  # type: ignore

        try:
            hist_res = self._request("GET", "/api/orders/incidents")
            if not hist_res.get("error"):
                all_incidents = self._incident_list(hist_res.get("data", {}))
                for inc in all_incidents:
                    if str(inc.get("status", "")).upper() == "RESOLVED" and inc.get("resolutionNote"):
                        inc_kind = str(inc.get("incidentType") or "").upper()
                        if inc_kind == kind:
                            match_target = False
                            if kind == "MACHINE" and inc.get("machine"):
                                m_code = str(inc["machine"].get("machineCode") or "").upper()
                                match_target = (m_code == policy.normalize_machine_id(target) or inc["machine"].get("id") == params.get("machineId"))
                            elif kind == "SKU" and inc.get("item"):
                                match_target = (str(inc["item"].get("sku") or "").upper() == target.upper() or inc["item"].get("id") == params.get("itemId"))
                            elif kind == "LOCATION":
                                match_target = (str(inc.get("warehouseLocation") or "").strip() == target)
                            elif kind == "OTHER":
                                match_target = True

                            if match_target:
                                sim = SemanticVectorSearch.compute_similarity(symptoms, str(inc.get("message") or ""))
                                if sim < PAST_RESOLUTION_MIN_SIMILARITY:
                                    continue  # a fix for an unrelated fault is not a suggestion
                                past_resolutions.append({
                                    "incident_id": inc.get("id"),
                                    "description": inc.get("message"),
                                    "resolution_note": inc.get("resolutionNote"),
                                    "resolved_at": inc.get("updatedAt") or inc.get("createdAt"),
                                    "similarity_score": sim,
                                })
                past_resolutions.sort(key=lambda x: x.get("similarity_score", 0), reverse=True)
        except Exception:
            pass

        return {
            "status": "MATCHES_FOUND" if duplicates else "NO_MATCH",
            "incident_type": kind,
            "matches": duplicates,
            "other_open": others,
            "past_resolutions": past_resolutions[:3],
        }

    def get_incident_analytics(self) -> dict:
        result = self._request("GET", "/api/orders/incidents")
        if result["error"]:
            return {"status": "ERROR", "message": result["error"]}

        incidents = self._incident_list(result["data"])
        if not isinstance(result["data"].get("items"), list) and not isinstance(
            result["data"].get("incidents"), list
        ):
            return {
                "status": "ERROR",
                "message": "AIMS returned an invalid incident history response.",
            }
        if not all(isinstance(incident, dict) for incident in incidents):
            return {
                "status": "ERROR",
                "message": "AIMS returned an invalid incident history response.",
            }

        now = datetime.now(timezone.utc)
        by_type: Counter[str] = Counter()
        by_status: Counter[str] = Counter()
        by_month: Counter[str] = Counter()
        by_language: Counter[str] = Counter()
        machines: Counter[str] = Counter()
        skus: Counter[str] = Counter()
        fault_categories: Counter[str] = Counter()
        open_age: Counter[str] = Counter()
        incident_dates: list[datetime] = []

        for incident in incidents:
            incident_type = str(incident.get("incidentType") or "UNKNOWN").upper()
            status = str(incident.get("status") or "UNKNOWN").upper()
            raw_language = incident.get("operatorLanguage")
            language_key = (
                str(raw_language).strip().casefold()
                if isinstance(raw_language, str) and raw_language.strip()
                else ""
            )
            language = {
                "english": "English",
                "hindi": "Hindi",
                "bengali": "Bengali",
            }.get(language_key, "OTHER" if language_key else "UNKNOWN")
            by_type[incident_type] += 1
            by_status[status] += 1
            by_language[language] += 1

            created_at = self._parse_incident_datetime(incident.get("createdAt"))
            if created_at:
                incident_dates.append(created_at)
                by_month[created_at.strftime("%Y-%m")] += 1

            machine = incident.get("machine")
            item = incident.get("item")
            if incident_type == "MACHINE" and isinstance(machine, dict):
                code = machine.get("machineCode")
                if isinstance(code, str) and code.strip():
                    machines[code.strip()] += 1
            elif incident_type == "SKU" and isinstance(item, dict):
                sku = item.get("sku")
                if isinstance(sku, str) and sku.strip():
                    skus[sku.strip()] += 1

            summary = str(incident.get("aiSummary") or "")
            message = str(incident.get("message") or "")
            category_match = re.search(
                r"(?:fault\s+)?categories\s*:\s*([^\n.]+)",
                f"{summary}\n{message}",
                re.IGNORECASE,
            )
            if category_match:
                for category in policy.parse_categories(category_match.group(1)):
                    fault_categories[category] += 1

            if status != "RESOLVED":
                if created_at is None:
                    open_age["unknown_date"] += 1
                else:
                    age_days = max(0, (now - created_at).days)
                    bucket = (
                        "under_1_day" if age_days < 1
                        else "1_to_7_days" if age_days <= 7
                        else "8_to_30_days" if age_days <= 30
                        else "over_30_days"
                    )
                    open_age[bucket] += 1

        def top_counts(counter: Counter[str]) -> list[dict[str, Any]]:
            return [
                {"name": name, "count": count}
                for name, count in counter.most_common(5)
            ]

        def repeated_assets(counter: Counter[str]) -> list[dict[str, Any]]:
            return [
                {"identifier": identifier, "count": count}
                for identifier, count in counter.most_common(5)
                if count > 1
            ]

        ordered_dates = sorted(incident_dates)
        return {
            "status": "OK",
            "total_incidents": len(incidents),
            "coverage": {
                "from": ordered_dates[0].date().isoformat() if ordered_dates else None,
                "through": ordered_dates[-1].date().isoformat() if ordered_dates else None,
            },
            "monthly_counts_window": "last 12 months with incidents",
            "monthly_counts": [
                {"month": month, "count": count}
                for month, count in sorted(by_month.items())[-12:]
            ],
            "by_type": dict(by_type),
            "by_status": dict(by_status),
            "by_operator_language": dict(sorted(by_language.items())),
            "open_age_days": dict(open_age),
            "repeated_machines": repeated_assets(machines),
            "repeated_skus": repeated_assets(skus),
            "fault_categories": top_counts(fault_categories),
        }

    @staticmethod
    def _parse_incident_datetime(value: object) -> datetime | None:
        if not isinstance(value, str) or not value.strip():
            return None
        try:
            parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
        except ValueError:
            return None
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=timezone.utc)
        return parsed.astimezone(timezone.utc)

    @staticmethod
    def _manager_incident_view(incident: dict) -> dict:
        item = incident.get("item") if isinstance(incident.get("item"), dict) else None
        machine = incident.get("machine") if isinstance(incident.get("machine"), dict) else None
        reporter = incident.get("reportedBy") if isinstance(incident.get("reportedBy"), dict) else None
        target = (
            {"kind": "SKU", "identifier": item.get("sku"), "name": item.get("name")}
            if item else
            {"kind": "MACHINE", "identifier": machine.get("machineCode"), "name": machine.get("machineName")}
            if machine else
            {"kind": "LOCATION", "identifier": incident.get("warehouseLocation"), "name": None}
            if incident.get("warehouseLocation") else
            {"kind": "OTHER", "identifier": None, "name": None}
        )
        summary = str(incident.get("aiSummary") or "")
        category_match = re.search(r"categories\s*:\s*([^\n.]+)", summary, re.IGNORECASE)
        categories = policy.parse_categories(category_match.group(1)) if category_match else []
        history = incident.get("resolutionHistory")
        return {
            "id": incident.get("id"),
            "status": incident.get("status"),
            "incident_type": incident.get("incidentType"),
            "target": target,
            "message": incident.get("message"),
            "reported_by": reporter.get("name") if reporter else None,
            "created_at": incident.get("createdAt"),
            "updated_at": incident.get("updatedAt"),
            "categories": categories,
            "ai_summary": summary or None,
            "ai_suggested_severity": incident.get("aiSuggestedSeverity"),
            "resolution_note": incident.get("resolutionNote"),
            "resolution_feedback": incident.get("resolutionFeedback"),
            "resolution_history": [
                {
                    "action": event.get("action"),
                    "note": event.get("note"),
                    "at": event.get("at"),
                }
                for event in history if isinstance(event, dict)
            ] if isinstance(history, list) else [],
            "escalation_reason": incident.get("escalationReason"),
        }

    def _load_manager_incidents(self) -> dict:
        result = self._request("GET", "/api/orders/incidents")
        if result["error"]:
            return {"status": "ERROR", "message": result["error"]}
        data = result["data"]
        incidents = self._incident_list(data)
        if not isinstance(data, list) and not any(
            isinstance(data.get(key), list) for key in ("items", "incidents")
        ):
            return {"status": "ERROR", "message": "AIMS returned an invalid incident history response."}
        if not all(isinstance(incident, dict) for incident in incidents):
            return {"status": "ERROR", "message": "AIMS returned an invalid incident history response."}
        return {"status": "OK", "incidents": incidents}

    def get_manager_incidents(
        self,
        status: str = "",
        sku: str = "",
        category: str = "",
        reporter: str = "",
        start_date: str = "",
        end_date: str = "",
        replenishment_only: bool = False,
        limit: int = 30,
    ) -> dict:
        statuses = {
            "PENDING_REVIEW", "IN_PROGRESS", "ESCALATED",
            "AWAITING_VIEWER_CONFIRMATION", "RESOLVED",
        }
        status_filter = str(status or "").strip().upper()
        if status_filter and status_filter not in statuses:
            return {"status": "VALIDATION_ERROR", "message": "Unsupported AIMS incident status."}
        category_filter = str(category or "").strip().upper()
        if category_filter and category_filter not in policy.CATEGORIES:
            return {"status": "VALIDATION_ERROR", "message": "Unsupported AIMS incident category."}
        sku_filter = str(sku or "").strip()
        reporter_filter = str(reporter or "").strip()
        if len(sku_filter) > 100 or len(reporter_filter) > 150:
            return {"status": "VALIDATION_ERROR", "message": "SKU or reporter filter is too long."}
        try:
            start = date.fromisoformat(start_date) if start_date else None
            end = date.fromisoformat(end_date) if end_date else None
        except (TypeError, ValueError):
            return {"status": "VALIDATION_ERROR", "message": "Dates must use YYYY-MM-DD format."}
        if start and end and start > end:
            return {"status": "VALIDATION_ERROR", "message": "Start date must not be after end date."}
        if not isinstance(replenishment_only, bool):
            return {"status": "VALIDATION_ERROR", "message": "Replenishment filter must be true or false."}
        if isinstance(limit, bool) or not isinstance(limit, int):
            limit = 30
        limit = max(1, min(limit, 100))

        loaded = self._load_manager_incidents()
        if loaded["status"] != "OK":
            return loaded
        matching = []
        for incident in loaded["incidents"]:
            view = self._manager_incident_view(incident)
            created = self._parse_incident_datetime(view.get("created_at"))
            target = view["target"]
            if status_filter and str(view.get("status") or "").upper() != status_filter:
                continue
            if sku_filter and (target["kind"] != "SKU" or str(target.get("identifier") or "").casefold() != sku_filter.casefold()):
                continue
            if category_filter and category_filter not in view["categories"]:
                continue
            if reporter_filter and reporter_filter.casefold() not in str(view.get("reported_by") or "").casefold():
                continue
            if start and (created is None or created.date() < start):
                continue
            if end and (created is None or created.date() > end):
                continue
            if replenishment_only and not re.search(r"\b(replenish(?:ment)?|restock(?:ing)?)\b", str(view.get("message") or ""), re.IGNORECASE):
                continue
            matching.append(view)

        matching.sort(key=lambda incident: incident.get("created_at") or "", reverse=True)
        status_counts: Counter[str] = Counter(str(row.get("status") or "UNKNOWN") for row in matching)
        category_counts: Counter[str] = Counter(category for row in matching for category in row["categories"])
        sku_counts: Counter[str] = Counter(
            str(row["target"].get("identifier")) for row in matching
            if row["target"]["kind"] == "SKU" and row["target"].get("identifier")
        )
        unresolved = [row for row in matching if row.get("status") != "RESOLVED"]
        oldest = min(
            (row for row in unresolved if self._parse_incident_datetime(row.get("created_at"))),
            key=lambda row: self._parse_incident_datetime(row.get("created_at")),
            default=None,
        )
        return {
            "status": "OK",
            "matched_count": len(matching),
            "unresolved_count": len(unresolved),
            "status_counts": dict(status_counts),
            "category_counts": dict(category_counts),
            "sku_counts": dict(sku_counts.most_common(10)),
            "oldest_unresolved": oldest,
            "incidents": matching[:limit],
            "truncated": len(matching) > limit,
            "date_interpretation": "Dates are matched against the UTC calendar date in AIMS timestamps.",
        }

    def get_manager_incident(self, incident_id: str) -> dict:
        value = str(incident_id or "").strip()
        if not re.fullmatch(r"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}", value):
            return {"status": "VALIDATION_ERROR", "message": "Provide the exact AIMS incident UUID."}
        loaded = self._load_manager_incidents()
        if loaded["status"] != "OK":
            return loaded
        for incident in loaded["incidents"]:
            if str(incident.get("id", "")).casefold() == value.casefold():
                return {"status": "OK", "incident": self._manager_incident_view(incident)}
        return {"status": "NOT_FOUND", "message": "Incident was not found in AIMS records available to this Manager."}

    def resolve_manager_incident(self, incident_id: str, resolution_note: str) -> dict:
        value = str(incident_id or "").strip()
        note = " ".join(str(resolution_note or "").split())
        if not re.fullmatch(r"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}", value):
            return {"status": "VALIDATION_ERROR", "message": "Provide the exact AIMS incident UUID."}
        if not note or len(note) > 1000:
            return {"status": "VALIDATION_ERROR", "message": "Resolution details must contain 1 to 1000 characters."}
        response = self._request(
            "PATCH",
            f"/api/orders/incidents/{quote(value, safe='')}/resolve",
            json={"resolutionNote": note},
        )
        if response["error"]:
            if response["http_status"] == 409:
                existing = self.get_manager_incident(value)
                if existing.get("status") == "OK":
                    incident = existing["incident"]
                    events = incident.get("resolution_history") or []
                    if (
                        incident.get("status") == "AWAITING_VIEWER_CONFIRMATION"
                        and incident.get("resolution_note") == note
                        and events
                        and events[-1].get("action") == "MANAGER_MARKED_RESOLVED"
                    ):
                        return {"status": "ALREADY_PROCESSED", "incident": incident}
            return {"status": "ERROR", "message": response["error"]}
        data = response["data"]
        if not data.get("id"):
            return {"status": "ERROR", "message": "AIMS did not confirm the incident resolution update."}
        return {"status": "UPDATED", "incident": self._manager_incident_view(data)}

    # ------------------------------------------------ manager: counts / returns / handover

    _UUID_RE = re.compile(r"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}")

    @staticmethod
    def _rows(data) -> list[dict]:
        rows = data.get("items", []) if isinstance(data, dict) else []
        return [row for row in rows if isinstance(row, dict)] if isinstance(rows, list) else []

    @staticmethod
    def _cycle_count_view(row: dict) -> dict:
        item = row.get("item") or {}
        return {
            "id": row.get("id"),
            "status": row.get("status"),
            "sku": item.get("sku"),
            "item_name": item.get("name"),
            "system_count": row.get("systemCount"),
            "physical_count": row.get("physicalCount"),
            "variance": row.get("variance"),
            "notes": row.get("notes"),
            "review_note": row.get("reviewNote"),
            "created_at": row.get("createdAt"),
        }

    @staticmethod
    def _return_view(row: dict) -> dict:
        item = row.get("item") or {}
        return {
            "id": row.get("id"),
            "status": row.get("status"),
            "sku": item.get("sku"),
            "item_name": item.get("name"),
            "quantity": row.get("quantity"),
            "reason": row.get("reason"),
            "resolution_note": row.get("resolutionNote"),
            "created_at": row.get("createdAt"),
        }

    def _find_record(self, path: str, record_id: str, label: str, view) -> dict:
        value = str(record_id or "").strip()
        if not self._UUID_RE.fullmatch(value):
            return {"status": "VALIDATION_ERROR", "message": f"Provide the exact AIMS {label} UUID."}
        result = self._request("GET", path)
        if result["error"]:
            return {"status": "ERROR", "message": result["error"]}
        for row in self._rows(result["data"]):
            if str(row.get("id", "")).casefold() == value.casefold():
                return {"status": "OK", "record": view(row)}
        return {"status": "NOT_FOUND", "message": f"The {label} was not found in AIMS records available to this Manager."}

    def get_cycle_count(self, count_id: str) -> dict:
        return self._find_record("/api/cycle-counts", count_id, "cycle count", self._cycle_count_view)

    def get_return(self, return_id: str) -> dict:
        return self._find_record("/api/rma", return_id, "return", self._return_view)

    def get_pending_cycle_counts(self, limit: int = 20) -> dict:
        result = self._request("GET", "/api/cycle-counts")
        if result["error"]:
            return {"status": "ERROR", "message": result["error"]}
        pending = [self._cycle_count_view(r) for r in self._rows(result["data"]) if r.get("status") == "SUBMITTED"]
        pending.sort(key=lambda r: abs(r.get("variance") or 0), reverse=True)
        limit = max(1, min(limit if isinstance(limit, int) and not isinstance(limit, bool) else 20, 50))
        return {"status": "OK", "pending_count": len(pending), "cycle_counts": pending[:limit], "truncated": len(pending) > limit}

    def get_pending_returns(self, limit: int = 20) -> dict:
        result = self._request("GET", "/api/rma")
        if result["error"]:
            return {"status": "ERROR", "message": result["error"]}
        pending = [self._return_view(r) for r in self._rows(result["data"]) if r.get("status") == "PENDING_INSPECTION"]
        limit = max(1, min(limit if isinstance(limit, int) and not isinstance(limit, bool) else 20, 50))
        return {"status": "OK", "pending_count": len(pending), "returns": pending[:limit], "truncated": len(pending) > limit}

    def review_cycle_count(self, count_id: str, decision: str, review_note: str) -> dict:
        value = str(count_id or "").strip()
        verdict = str(decision or "").strip().upper()
        note = " ".join(str(review_note or "").split())
        if not self._UUID_RE.fullmatch(value):
            return {"status": "VALIDATION_ERROR", "message": "Provide the exact AIMS cycle count UUID."}
        if verdict not in ("APPROVED", "REJECTED"):
            return {"status": "VALIDATION_ERROR", "message": "Decision must be APPROVED or REJECTED."}
        if not note or len(note) > 1000:
            return {"status": "VALIDATION_ERROR", "message": "Review note must contain 1 to 1000 characters."}
        response = self._request(
            "PATCH",
            f"/api/cycle-counts/{quote(value, safe='')}/review",
            json={"decision": verdict, "reviewNote": note},
        )
        if response["error"]:
            if response["http_status"] == 409:
                return {"status": "ALREADY_PROCESSED", "message": "This cycle count was already reviewed."}
            return {"status": "ERROR", "message": response["error"]}
        data = response["data"]
        if not data.get("id"):
            return {"status": "ERROR", "message": "AIMS did not confirm the cycle count review."}
        return {"status": "UPDATED", "cycle_count": self._cycle_count_view(data)}

    def resolve_return(self, return_id: str, outcome: str, resolution_note: str) -> dict:
        value = str(return_id or "").strip()
        result_status = str(outcome or "").strip().upper()
        note = " ".join(str(resolution_note or "").split())
        if not self._UUID_RE.fullmatch(value):
            return {"status": "VALIDATION_ERROR", "message": "Provide the exact AIMS return UUID."}
        if result_status not in ("RESTOCKED", "DAMAGED_SCRAPPED"):
            return {"status": "VALIDATION_ERROR", "message": "Outcome must be RESTOCKED or DAMAGED_SCRAPPED."}
        if not note or len(note) > 1000:
            return {"status": "VALIDATION_ERROR", "message": "Resolution note must contain 1 to 1000 characters."}
        response = self._request(
            "PATCH",
            f"/api/rma/{quote(value, safe='')}/resolve",
            json={"status": result_status, "resolutionNote": note},
        )
        if response["error"]:
            if response["http_status"] == 409:
                return {"status": "ALREADY_PROCESSED", "message": "This return was already resolved."}
            return {"status": "ERROR", "message": response["error"]}
        data = response["data"]
        if not data.get("id"):
            return {"status": "ERROR", "message": "AIMS did not confirm the return resolution."}
        return {"status": "UPDATED", "return": self._return_view(data)}

    def get_handover_brief(self) -> dict:
        # narrative=false: facts and priorities only, no second model call.
        result = self._request("GET", "/api/ai/handover", params={"narrative": "false"})
        if result["error"]:
            return {"status": "ERROR", "message": result["error"]}
        data = result["data"]
        return {
            "status": "OK",
            "summary": data.get("summary"),
            "priorities": data.get("priorities") or [],
            "facts": data.get("facts") or {},
        }

    # ------------------------------------------------ proposal

    def prepare_work_order(self, payload: dict) -> dict:
        incident_type = str(
            payload.get("incident_type")
            or ("MACHINE" if payload.get("machine_id") else "OTHER")
        ).upper()
        target_id = str(
            payload.get("target_id")
            or payload.get("machine_id")
            or payload.get("sku")
            or ""
        ).strip()
        machine = None
        item = None

        if incident_type == "MACHINE":
            code = policy.normalize_machine_id(target_id)
            machine = self._verified_machines.get(code)
            if not machine:
                return {"status": "NOT_FOUND", "message": "Machine has not been verified against AIMS."}
        elif incident_type == "SKU":
            item = self._verified_items.get(target_id.upper())
            if not item:
                return {"status": "NOT_FOUND", "message": "SKU has not been verified against AIMS."}
        elif incident_type == "LOCATION":
            if not target_id or len(target_id) > 150:
                return {"status": "VALIDATION_ERROR", "message": "A warehouse location of 1 to 150 characters is required."}
        elif incident_type != "OTHER":
            return {"status": "VALIDATION_ERROR", "message": "Unsupported incident category."}

        description = " ".join(
            str(payload.get("description", "")).split()
        )
        state = str(
            payload.get("reported_operating_state") or "UNKNOWN"
        ).upper()

        if len(description) < 5:
            return {
                "status": "VALIDATION_ERROR",
                "errors": ["Description must contain at least 5 characters."],
            }

        if state not in policy.OPERATING_STATES:
            return {
                "status": "VALIDATION_ERROR",
                "errors": ["Invalid operating state."],
            }

        categories = policy.parse_categories(
            payload.get("categories")
        ) or ["OTHER"]

        safety_concern = bool(payload.get("safety_concern", False))

        normalized = {
            "incident_type": incident_type,
            "description": description,
            "categories": categories,
            "reported_operating_state": state,
            "safety_concern": safety_concern,
            "distinct_from_existing": bool(
                payload.get("distinct_from_existing", False)
            ),
        }
        if machine:
            normalized["machine_id"] = machine["machine_id"]
        if item:
            normalized["sku"] = item["sku"]
            normalized["item_id"] = item["id"]
        if incident_type == "LOCATION":
            normalized["warehouse_location"] = target_id

        normalized["incident_summary"] = _incident_summary(normalized)
        canonical = json.dumps(
            normalized,
            sort_keys=True,
            separators=(",", ":"),
        )

        payload_hash = hashlib.sha256(
            canonical.encode("utf-8")
        ).hexdigest()

        confirmation_token = hmac.new(
            self.confirmation_secret.encode("utf-8"),
            payload_hash.encode("utf-8"),
            hashlib.sha256,
        ).hexdigest()

        if safety_concern or "SMOKE_OR_BURNING" in categories:
            severity = "URGENT"
        elif (
            set(categories)
            & {"OVERHEATING", "ELECTRICAL_FAULT", "UNEXPECTED_STOP"}
            or state == "STOPPED"
        ):
            severity = "HIGH"
        else:
            severity = "NORMAL"

        return {
            "status": "PREPARED",
            "proposal": normalized,
            "machine": machine,
            "item": item,
            "priority": severity,
            "priority_reasons": [
                "Deterministic FactoryVoice classification; AIMS manager review remains authoritative."
            ],
            "approval_required": False,
            "approval_reason": None,
            "payload_hash": payload_hash,
            "confirmation_token": confirmation_token,
        }

    # ------------------------------------------------ incident creation

    def create_work_order(
        self,
        payload: dict,
        idempotency_key: str,
        confirmation_token: str | None,
        actor: str = "operator",
        language: str | None = None,
    ) -> dict:
        incident_type = str(payload.get("incident_type") or "MACHINE").upper()
        machine = None
        item = None
        if incident_type == "MACHINE":
            code = policy.normalize_machine_id(payload.get("machine_id", ""))
            machine = self._verified_machines.get(code)
            if not machine:
                return {"status": "VALIDATION_ERROR", "message": "Machine verification is missing. Nothing was submitted."}
        elif incident_type == "SKU":
            item = self._verified_items.get(str(payload.get("sku", "")).upper())
            if not item or item.get("id") != payload.get("item_id"):
                return {"status": "VALIDATION_ERROR", "message": "SKU verification is missing. Nothing was submitted."}
        elif incident_type == "LOCATION":
            location = str(payload.get("warehouse_location") or "").strip()
            if not location or len(location) > 150:
                return {"status": "VALIDATION_ERROR", "message": "Warehouse location is missing. Nothing was submitted."}
        elif incident_type != "OTHER":
            return {"status": "VALIDATION_ERROR", "message": "Unsupported incident category."}

        canonical = json.dumps(
            payload,
            sort_keys=True,
            separators=(",", ":"),
        )

        payload_hash = hashlib.sha256(
            canonical.encode("utf-8")
        ).hexdigest()

        expected_token = hmac.new(
            self.confirmation_secret.encode("utf-8"),
            payload_hash.encode("utf-8"),
            hashlib.sha256,
        ).hexdigest()

        if not confirmation_token or not hmac.compare_digest(
            expected_token,
            confirmation_token,
        ):
            return {
                "status": "CONFIRMATION_INVALID",
                "message": "Confirmation did not match the prepared incident. Nothing was submitted.",
            }

        key = str(idempotency_key or "").strip()

        if len(key) < 8 or len(key) > 150:
            return {
                "status": "VALIDATION_ERROR",
                "message": "Invalid idempotency key.",
            }

        description = payload["description"]
        ai_summary = _incident_summary(payload)

        body = {
            "incidentType": incident_type,
            "message": description,
            "source": "FACTORYVOICE",
            "operatorLanguage": language or "English",
            "aiSummary": ai_summary,
            "aiSuggestedSeverity": self._severity(payload),
            "sourceRequestId": key,
        }
        if machine:
            body["machineId"] = machine["id"]
        if item:
            body["itemId"] = item["id"]
        if incident_type == "LOCATION":
            body["warehouseLocation"] = payload["warehouse_location"]

        result = self._request(
            "POST",
            "/api/orders/incidents",
            json=body,
        )

        if result["error"]:
            return {
                "status": "ERROR",
                "message": (
                    "AIMS did not confirm incident creation. "
                    + result["error"]
                ),
            }

        data = result["data"]
        incident_id = data.get("id")

        if not incident_id:
            return {
                "status": "ERROR",
                "message": "AIMS response did not contain an incident ID. Verify AIMS before retrying.",
            }

        incident = {
            **data,
            "work_order_id": incident_id,
            "state": data.get("status", "PENDING_REVIEW"),
        }

        duplicate = (
            result["http_status"] == 200
            or data.get("duplicate") is True
        )

        return {
            "status": "ALREADY_PROCESSED" if duplicate else "CREATED",
            "work_order_id": incident_id,
            "idempotent_replay": duplicate,
            "work_order": incident,
        }

    @staticmethod
    def _severity(payload: dict) -> str:
        categories = set(payload.get("categories") or [])
        state = payload.get("reported_operating_state", "UNKNOWN")

        if payload.get("safety_concern") or "SMOKE_OR_BURNING" in categories:
            return "URGENT"

        if (
            categories
            & {"OVERHEATING", "ELECTRICAL_FAULT", "UNEXPECTED_STOP"}
            or state == "STOPPED"
        ):
            return "HIGH"

        return "NORMAL"

    # ------------------------------------------------ status / cancellation

    def get_work_order(self, ref: str) -> dict:
        result = self._request("GET", "/api/orders/incidents")

        if result["error"]:
            return {
                "status": "ERROR",
                "message": result["error"],
            }

        for incident in self._incident_list(result["data"]):
            if str(incident.get("id")) == str(ref):
                return {
                    "status": "OK",
                    "work_order": {
                        **incident,
                        "work_order_id": incident["id"],
                        "state": incident.get("status"),
                    },
                }

        return {
            "status": "NOT_FOUND",
            "message": "Incident not found in the incidents visible to this AIMS user.",
        }

    def cancel_work_order(
        self,
        ref: str,
        reason: str = "",
        actor: str = "operator",
    ) -> dict:
        return {
            "status": "NOT_SUPPORTED",
            "message": (
                "AIMS incident withdrawal is not implemented. "
                "Contact a manager if this incident was filed by mistake."
            ),
        }

    def record_event(self, event_type: str, **kw) -> dict:
        # Workflow audit events are logged locally. They do not write to AIMS.
        logger.info(
            "FactoryVoice event=%s metadata=%s",
            event_type,
            kw,
        )
        return {"status": "OK"}
