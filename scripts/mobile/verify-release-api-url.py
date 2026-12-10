"""Validate signed-mobile API, realtime and web URLs without logging their values."""
import ipaddress
import os
import re
import sys
from urllib.parse import urlsplit

_LABEL = re.compile(r"[A-Z0-9](?:[A-Z0-9-]{0,61}[A-Z0-9])?", re.ASCII | re.IGNORECASE)


def _valid_release_url(raw: str, scheme: str, *, allow_trailing_slash: bool = False) -> bool:
    # ApiClient appends absolute API paths to this value. Reject separators
    # that would change their meaning instead of silently normalizing input.
    if (
        not raw
        or any(c.isspace() or ord(c) < 32 or ord(c) == 127 for c in raw)
        or any(c in raw for c in "\\?#")
        or (not allow_trailing_slash and raw.endswith("/"))
    ):
        return False
    try:
        url = urlsplit(raw)
        host = url.hostname
        port = url.port
    except ValueError:
        return False
    if (
        url.scheme != scheme
        or not host
        or "@" in url.netloc
        or not re.fullmatch(r"(?:\[[^\[\]]+\]|[^:\[\]/]+)(?::[0-9]+)?", url.netloc)
        or port == 0
    ):
        return False

    host = host.removesuffix(".").lower()
    try:
        addr = ipaddress.ip_address(host)
    except ValueError:
        # A numeric-only hostname might be interpreted as an alternate IPv4
        # form by a client. Only accept a canonical address or DNS labels.
        return (
            not url.netloc.startswith("[")
            and bool(host)
            and len(host) <= 253
            and "%" not in host
            and ":" not in host
            and re.match(r"[A-Za-z]", host.rsplit(".", 1)[-1]) is not None
            and all(_LABEL.fullmatch(part) for part in host.split("."))
            and not (host == "localhost" or host.endswith(".localhost"))
        )
    if isinstance(addr, ipaddress.IPv6Address):
        # A scope identifier has no stable meaning on other users' devices.
        if addr.scope_id is not None:
            return False
        addr = addr.ipv4_mapped or addr
    return not (addr.is_loopback or addr.is_unspecified or addr.is_link_local or str(addr) == "10.0.2.2")


def valid_release_api_url(raw: str) -> bool:
    return _valid_release_url(raw, "https")


def valid_release_web_origin(raw: str) -> bool:
    # Shared posts and invitations append their own paths. A deployment path
    # here would silently point recipients to a different route.
    return _valid_release_url(raw, "https") and urlsplit(raw).path == ""


if __name__ == "__main__":
    if not valid_release_api_url(os.environ.get("MOBILE_API_URL", "")):
        print("::error::MOBILE_API_URL must be a non-loopback HTTPS base URL without a trailing slash, credentials, query, or fragment", file=sys.stderr)
        raise SystemExit(1)
    realtime = os.environ.get("MOBILE_REALTIME_URL", "")
    if realtime and not _valid_release_url(realtime, "wss", allow_trailing_slash=True):
        print("::error::MOBILE_REALTIME_URL must be a non-loopback WSS URL without credentials, query, or fragment", file=sys.stderr)
        raise SystemExit(1)
    web = os.environ.get("MOBILE_WEB_URL", "")
    if web and not valid_release_web_origin(web):
        print("::error::MOBILE_WEB_URL must be a non-loopback HTTPS origin without a path, trailing slash, credentials, query, or fragment", file=sys.stderr)
        raise SystemExit(1)
