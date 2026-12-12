"""Tests for Spare Parts Inventory Lookup, Reservation, and CMMS API integration."""

import pytest
from FactoryVoice_BuildwithGemini_NeuralForge.backend.cmms_service import MockCmms
from FactoryVoice_BuildwithGemini_NeuralForge.backend.cmms_adapter import InProcessCmmsAdapter


@pytest.fixture()
def cmms(tmp_path):
    return MockCmms(tmp_path / "test_parts.db")


@pytest.fixture()
def adapter(cmms):
    return InProcessCmmsAdapter(cmms)


def test_spare_parts_lookup_all(adapter):
    res = adapter.lookup_spare_parts()
    assert res["status"] == "OK"
    assert res["count"] >= 5
    skus = [p["sku"] for p in res["spare_parts"]]
    assert "BEARING-6204" in skus
    assert "BELT-V-B48" in skus


def test_spare_parts_lookup_by_machine(adapter):
    res = adapter.lookup_spare_parts(machine_id="M-102")
    assert res["status"] == "OK"
    # M-102 has SEAL-HYD-50, FUSE-30A-HRC, LUBRICANT-ISO68
    skus = [p["sku"] for p in res["spare_parts"]]
    assert "SEAL-HYD-50" in skus


def test_spare_parts_reservation_success(adapter):
    res = adapter.reserve_spare_part("BEARING-6204", quantity=2, work_order_ref="WO-00043", actor="test_operator")
    assert res["status"] == "RESERVED"
    assert res["quantity_reserved"] == 2
    assert res["remaining_stock"] == 10  # started with 12
    assert "Bin A-04" in res["bin_location"]


def test_spare_parts_reservation_insufficient_stock(adapter):
    # Try reserving more than available
    res = adapter.reserve_spare_part("PUMP-IMPELLER-8", quantity=100)
    assert res["status"] == "INSUFFICIENT_STOCK"
    assert res["available"] == 2


def test_spare_parts_reservation_unknown_sku(adapter):
    res = adapter.reserve_spare_part("UNKNOWN-SKU-XYZ", quantity=1)
    assert res["status"] == "NOT_FOUND"
