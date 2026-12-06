def configured_origin(value: str | None, default: str) -> str:
    return (value or default).rstrip("/")


def is_allowed_factoryvoice_origin(
    origin: str | None,
    expected_origin: str,
) -> bool:
    return bool(origin and expected_origin and origin == expected_origin)
