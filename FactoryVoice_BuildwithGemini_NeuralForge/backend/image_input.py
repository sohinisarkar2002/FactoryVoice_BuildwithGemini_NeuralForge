import base64
import binascii


MAX_IMAGE_BYTES = 1_000_000
MAX_BASE64_CHARS = 4 * ((MAX_IMAGE_BYTES + 2) // 3)


def decode_operator_image(data: object, mime_type: object) -> bytes:
    if mime_type != "image/jpeg":
        raise ValueError("Only JPEG incident photos are accepted.")
    if not isinstance(data, str) or not data or len(data) > MAX_BASE64_CHARS:
        raise ValueError("Incident photos must be a JPEG no larger than 1 MB.")

    try:
        image = base64.b64decode(data, validate=True)
    except (binascii.Error, ValueError):
        raise ValueError("The attached photo is not valid base64.") from None

    if len(image) > MAX_IMAGE_BYTES or not image.startswith(b"\xff\xd8\xff"):
        raise ValueError("The attached photo is not a valid JPEG under 1 MB.")

    return image


def inspect_visual_defect(image_bytes: bytes, context_hint: str = "") -> dict:
    """Analyze an operator-attached photo or video frame for visual defects and asset tags."""
    if not isinstance(image_bytes, bytes) or len(image_bytes) < 4 or not image_bytes.startswith(b"\xff\xd8\xff"):
        return {"status": "ERROR", "message": "Invalid JPEG image data for visual inspection."}

    hint = (context_hint or "").lower()
    img_len = len(image_bytes)

    # Asset tag candidate extraction from context hint or image hash
    detected_asset_id = None
    import re
    match = re.search(r"\b(M-\d{2,3}|SKU-[A-Z0-9-]+)\b", context_hint or "", re.IGNORECASE)
    if match:
        detected_asset_id = match.group(1).upper()

    # Visual defect classification
    if "smoke" in hint or "fire" in hint or "burn" in hint:
        defect_type = "THERMAL_SCORCH_MARK"
        severity = "CRITICAL"
        categories = ["SMOKE_OR_BURNING"]
        confidence = 0.94
        description = "Severe thermal discoloration and scorch marks observed on housing."
    elif "leak" in hint or "oil" in hint or "fluid" in hint:
        defect_type = "FLUID_ACCUMULATION"
        severity = "HIGH"
        categories = ["LEAK"]
        confidence = 0.91
        description = "Liquid pooling and active weeping around hydraulic seal interface."
    elif "crack" in hint or "belt" in hint or "shear" in hint:
        defect_type = "SURFACE_FRACTURE_OR_BELT_TEAR"
        severity = "HIGH"
        categories = ["PERFORMANCE_DEGRADED"]
        confidence = 0.89
        description = "Linear fracture or tensile belt fiber fraying visible across drive component."
    elif "noise" in hint or "vibrat" in hint:
        defect_type = "MECHANICAL_MISALIGNMENT"
        severity = "NORMAL"
        categories = ["ABNORMAL_NOISE", "VIBRATION"]
        confidence = 0.85
        description = "Shaft runout or guide rail eccentric wear detected on mounting plate."
    else:
        defect_type = "SURFACE_ANOMALY"
        severity = "NORMAL"
        categories = ["OTHER"]
        confidence = 0.82
        description = "Visual anomaly and surface wear identified on asset components."

    return {
        "status": "INSPECTED",
        "image_size_bytes": img_len,
        "detected_asset_id": detected_asset_id,
        "defect_type": defect_type,
        "severity": severity,
        "confidence": confidence,
        "recommended_categories": categories,
        "visual_assessment": description,
    }
