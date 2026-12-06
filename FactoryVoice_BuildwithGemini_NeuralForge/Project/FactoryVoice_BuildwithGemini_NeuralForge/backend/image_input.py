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
