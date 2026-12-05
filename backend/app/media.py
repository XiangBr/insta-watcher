"""Uploaded media for scheduled posts: validation and storage on the data volume.

Images arrive as JPEG (the dashboard converts, crops and resizes in the browser). Here they are
checked by reading the JPEG markers, without decoding pixels, and stripped of metadata
segments (EXIF can carry the GPS position of the photo) before they are written.
"""

import os
import secrets
from dataclasses import dataclass
from pathlib import Path

from app.config import Settings
from app.meta.limits import (
    IMAGE_MAX_BYTES,
    IMAGE_MAX_RATIO,
    IMAGE_MAX_WIDTH,
    IMAGE_MIN_RATIO,
    IMAGE_MIN_WIDTH,
)

JPEG = "image/jpeg"
# Start-of-frame markers (baseline, progressive, ...); C4, C8 and CC are not frames.
_SOF = {0xC0, 0xC1, 0xC2, 0xC3, 0xC5, 0xC6, 0xC7, 0xC9, 0xCA, 0xCB, 0xCD, 0xCE, 0xCF}
# APP1 (EXIF, XMP), APP13 (IPTC/Photoshop) and comments: metadata, never needed to show it.
_STRIPPED = {0xE1, 0xED, 0xFE}
# Ratio rounding of the browser crop: 4:5 at odd sizes lands a hair outside the range.
_RATIO_SLACK = 0.01


class MediaError(ValueError):
    """The file is not something Instagram would accept. The message is safe to show."""


@dataclass(frozen=True)
class CheckedImage:
    data: bytes
    width: int
    height: int


def check_jpeg(raw: bytes) -> CheckedImage:
    if len(raw) > IMAGE_MAX_BYTES:
        raise MediaError("image larger than 8 MB")
    if len(raw) < 4 or raw[:2] != b"\xff\xd8":
        raise MediaError("not a JPEG image")
    out = bytearray(b"\xff\xd8")
    width = height = 0
    i = 2
    while i < len(raw):
        if raw[i] != 0xFF:
            raise MediaError("damaged JPEG")
        while i < len(raw) and raw[i] == 0xFF:  # fill bytes
            i += 1
        if i >= len(raw):
            raise MediaError("damaged JPEG")
        marker = raw[i]
        i += 1
        if marker == 0xD9:
            raise MediaError("JPEG without image data")
        if 0xD0 <= marker <= 0xD7 or marker == 0x01:
            out += bytes((0xFF, marker))
            continue
        if i + 2 > len(raw):
            raise MediaError("damaged JPEG")
        length = int.from_bytes(raw[i : i + 2], "big")
        if length < 2 or i + length > len(raw):
            raise MediaError("damaged JPEG")
        segment = raw[i : i + length]
        if marker in _SOF:
            if length < 7:
                raise MediaError("damaged JPEG")
            height = int.from_bytes(segment[3:5], "big")
            width = int.from_bytes(segment[5:7], "big")
        if marker not in _STRIPPED:
            out += bytes((0xFF, marker)) + segment
        i += length
        if marker == 0xDA:  # start of scan: the rest is image data up to the end marker
            if not width or not height:
                raise MediaError("JPEG without a frame header")
            if raw.rstrip(b"\x00")[-2:] != b"\xff\xd9":
                raise MediaError("truncated JPEG")
            out += raw[i:]
            _check_size(width, height)
            return CheckedImage(bytes(out), width, height)
    raise MediaError("JPEG without image data")


def _check_size(width: int, height: int) -> None:
    if width < IMAGE_MIN_WIDTH:
        raise MediaError(f"image narrower than {IMAGE_MIN_WIDTH} px")
    if width > IMAGE_MAX_WIDTH * 4 or height > IMAGE_MAX_WIDTH * 4:
        raise MediaError("image too large in pixels")
    ratio = width / height
    if ratio < IMAGE_MIN_RATIO - _RATIO_SLACK or ratio > IMAGE_MAX_RATIO + _RATIO_SLACK:
        raise MediaError("aspect ratio outside 4:5 to 1.91:1")


def new_token() -> str:
    return secrets.token_urlsafe(32)


def media_path(settings: Settings, token: str) -> Path:
    # The token is ours (token_urlsafe): letters, digits, - and _. Never a path from outside.
    return Path(settings.media_dir) / f"{token}.jpg"


def write_media(settings: Settings, token: str, data: bytes) -> None:
    path = media_path(settings, token)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".part")
    tmp.write_bytes(data)
    os.replace(tmp, path)


def delete_media(settings: Settings, token: str) -> None:
    media_path(settings, token).unlink(missing_ok=True)


def public_media_url(settings: Settings, token: str) -> str | None:
    if settings.public_url is None:
        return None
    return f"{settings.public_url}/media/{token}.jpg"
