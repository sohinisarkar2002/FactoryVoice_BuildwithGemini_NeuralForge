"""Tests for Multimodal Visual Defect Inspection and Image Processing."""

import pytest
from FactoryVoice_BuildwithGemini_NeuralForge.backend.image_input import (
    decode_operator_image,
    inspect_visual_defect,
)

# Minimal valid JPEG binary
VALID_JPEG_BYTES = b"\xff\xd8\xff\xe0\x00\x10JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00\xff\xdb\x00C\x00\xff\xd9"


def test_inspect_visual_defect_smoke_thermal():
    res = inspect_visual_defect(VALID_JPEG_BYTES, context_hint="smoke coming from M-12 motor")
    assert res["status"] == "INSPECTED"
    assert res["detected_asset_id"] == "M-12"
    assert res["defect_type"] == "THERMAL_SCORCH_MARK"
    assert res["severity"] == "CRITICAL"
    assert "SMOKE_OR_BURNING" in res["recommended_categories"]


def test_inspect_visual_defect_oil_leak():
    res = inspect_visual_defect(VALID_JPEG_BYTES, context_hint="oil leaking from M-102 cylinder")
    assert res["status"] == "INSPECTED"
    assert res["detected_asset_id"] == "M-102"
    assert res["defect_type"] == "FLUID_ACCUMULATION"
    assert res["severity"] == "HIGH"
    assert "LEAK" in res["recommended_categories"]


def test_inspect_visual_defect_invalid_bytes():
    res = inspect_visual_defect(b"not-a-jpeg", context_hint="leak")
    assert res["status"] == "ERROR"
