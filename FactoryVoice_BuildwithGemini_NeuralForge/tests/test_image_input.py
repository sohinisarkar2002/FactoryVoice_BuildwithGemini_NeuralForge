import base64

import pytest

from FactoryVoice_BuildwithGemini_NeuralForge.backend.image_input import decode_operator_image


def test_decodes_bounded_jpeg_input():
    jpeg = b"\xff\xd8\xffsample"

    assert decode_operator_image(
        base64.b64encode(jpeg).decode("ascii"),
        "image/jpeg",
    ) == jpeg


@pytest.mark.parametrize(
    ("data", "mime_type"),
    [
        ("abc", "image/png"),
        ("not base64!", "image/jpeg"),
        (base64.b64encode(b"not a jpeg").decode("ascii"), "image/jpeg"),
    ],
)
def test_rejects_unsupported_or_invalid_images(data, mime_type):
    with pytest.raises(ValueError):
        decode_operator_image(data, mime_type)


def test_rejects_oversized_base64_before_decoding():
    with pytest.raises(ValueError, match="no larger than 1 MB"):
        decode_operator_image("A" * 1_333_337, "image/jpeg")
