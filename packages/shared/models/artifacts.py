from __future__ import annotations

import os
from dataclasses import dataclass, field
from typing import Any, Optional
from urllib.parse import urlparse


STATIC_SCHEME = "static://"
FILE_SCHEME = "file://"


@dataclass
class Artifact:
    """A generic artifact produced during execution.

    Attributes:
        id: Unique identifier for this artifact (e.g., UUID string).
        uri: Location of the artifact using a stable URI scheme: static://, file://, http(s)://, s3://, supabase://, etc.
        type: MIME-like type, e.g., 'image/png', 'mask/binary', 'json', 'text/plain'.
        media_id: Optional media identifier for dataset association.
        width: Optional pixel width (if applicable).
        height: Optional pixel height (if applicable).
        producer: Optional node/tool name that produced this artifact.
        metadata: Arbitrary metadata including coordinate spaces, transforms, versions.
    """

    id: str
    uri: str
    type: str
    media_id: Optional[str] = None
    width: Optional[int] = None
    height: Optional[int] = None
    producer: Optional[str] = None
    metadata: dict[str, Any] = field(default_factory=dict)


def resolve_uri_to_path(uri: str, static_root: Optional[str] = None) -> str:
    """Resolve a URI into a local filesystem path where possible.

    - static://path/to/file -> <STATIC_ROOT>/path/to/file
    - file:///abs/path.png -> /abs/path.png
    - http(s)://... -> return the URI itself (caller handles HTTP fetch)
    - /static/... or static/... -> <STATIC_ROOT>/...
    - absolute path -> return as-is
    - otherwise -> make absolute relative to CWD
    """
    if not uri:
        raise ValueError("Empty URI provided to resolve_uri_to_path")

    static_root = static_root or os.getenv("STATIC_ROOT") or os.getcwd()

    # static:// scheme
    if uri.startswith("static://"):
        rel = uri[len("static://") :].lstrip("/")
        return os.path.join(static_root, rel)

    # file:// scheme
    if uri.startswith(FILE_SCHEME):
        return uri[len(FILE_SCHEME) :]

    # http(s) stays as-is
    if uri.startswith("http://") or uri.startswith("https://"):
        return uri

    # handle /static/ or static/ paths
    if uri.startswith("/static/") or uri.startswith("static/"):
        if uri.startswith("/static/"):
            rel = uri[len("/static/") :]
        else:
            rel = uri[len("static/") :]
        return os.path.join(static_root, rel)

    # absolute path
    if os.path.isabs(uri):
        return uri

    # default: relative to CWD
    return os.path.abspath(uri)
