import pytest

from FactoryVoice_BuildwithGemini_NeuralForge.backend.cmms_adapter import InProcessCmmsAdapter
from FactoryVoice_BuildwithGemini_NeuralForge.backend.cmms_service import MockCmms


@pytest.fixture()
def cmms(tmp_path):
    return MockCmms(tmp_path / "test.db")


@pytest.fixture()
def adapter(cmms):
    return InProcessCmmsAdapter(cmms)
