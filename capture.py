"""Optional read-only OSS access. All file names come from the bundled snapshot."""

import base64
import bisect
import collections
import email.utils
import hashlib
import hmac
import http.client
import itertools
import json
import os
import re
import urllib.error
from functools import lru_cache
from pathlib import Path

from snapshot import read_run, require

BUCKET = "openenv-data-sg-1245623121348115"
ENDPOINT = BUCKET + ".oss-ap-southeast-1.aliyuncs.com"


class CredentialsMissing(Exception):
    pass


def credentials():
    """Prefer explicit configuration, then a single local OpenEnv profile."""
    path = os.environ.get("TBS_OSS_CREDENTIALS")
    if path:
        file = Path(path).expanduser()
    elif os.environ.get("OSS_ACCESS_KEY_ID") and os.environ.get(
        "OSS_ACCESS_KEY_SECRET"
    ):
        return (
            os.environ["OSS_ACCESS_KEY_ID"],
            os.environ["OSS_ACCESS_KEY_SECRET"],
            os.environ.get("OSS_SESSION_TOKEN", ""),
        )
    else:
        directory = Path.home() / ".aliyun"
        file = directory / "tbs-trajectory-viewer.json"
        if not file.is_file():
            profiles = list(directory.glob("*-openenv.json"))
            if len(profiles) != 1:
                raise CredentialsMissing()
            file = profiles[0]
    try:
        item = json.loads(file.read_text(encoding="utf-8"))
        fields = item["id"], item["secret"], item.get("token", "")
        if not all(isinstance(v, str) for v in fields) or not all(fields[:2]):
            raise CredentialsMissing()
        return fields
    except (OSError, ValueError, TypeError, KeyError):
        raise CredentialsMissing() from None


def available():
    try:
        credentials()
        return True
    except CredentialsMissing:
        return False


def get_object(key, digest, limit):
    """Only fetch a named manifest or capture segment and verify its expected hash."""
    require(
        re.fullmatch(
            r"runs/[ar]-[a-f0-9]{40}/(?:capture-manifests/[0-9a-f]{64}\.json|capture/v1/seg-[0-9]+\.jsonl)",
            key,
        ),
        "Unexpected key",
    )
    require(0 < limit <= 128 << 20, "Unexpected object size")
    access_id, secret, token = credentials()
    date = email.utils.formatdate(usegmt=True)
    headers = {"Date": date}
    extra = ""
    if token:
        headers["x-oss-security-token"] = token
        extra = "x-oss-security-token:" + token + "\n"
    resource = f"/{BUCKET}/{key}"
    canonical = f"GET\n\n\n{date}\n{extra}{resource}"
    signature = base64.b64encode(
        hmac.new(secret.encode(), canonical.encode(), hashlib.sha1).digest()
    ).decode()
    headers["Authorization"] = f"OSS {access_id}:{signature}"
    conn = http.client.HTTPSConnection(ENDPOINT, timeout=50)
    try:
        conn.request("GET", "/" + key, headers=headers)
        response = conn.getresponse()
        if response.status != 200:
            raise urllib.error.HTTPError(
                key, response.status, response.reason, {}, None
            )
        require(
            int(response.getheader("Content-Length", "0")) <= limit, "Large response"
        )
        raw = response.read(limit + 1)
        require(
            len(raw) <= limit and hashlib.sha256(raw).hexdigest() == digest,
            "Invalid response",
        )
        return raw
    finally:
        conn.close()


@lru_cache(maxsize=12)
def source(aid):
    p = read_run(aid)
    prefix = f"oss://{BUCKET}/runs/{aid}/capture-manifests/"
    uri = p["meta"]["oss_capture_manifest_uri"]
    require(uri.startswith(prefix), "Manifest does not belong to run")
    name = uri[len(prefix) :]
    require(re.fullmatch("[0-9a-f]{64}[.]json", name), "Bad manifest name")
    return name, frozenset(r["ordinal"] for r in p["facts"]["rows"])


@lru_cache(maxsize=8)
def manifest(aid):
    name, _ = source(aid)
    raw = get_object(f"runs/{aid}/capture-manifests/{name}", name[:-5], 8 << 20)
    m = json.loads(raw)
    require(
        m["attempt_id"] == aid and m["format"] == "agent-eval.capture.v1",
        "Unexpected manifest",
    )
    return m


def lookup(aid, ordinal, mode):
    _, ordinals = source(aid)
    require(ordinal in ordinals, "Unknown ordinal")
    m = manifest(aid)
    ends = list(itertools.accumulate(s["lines"] for s in m["segments"]))
    seg = m["segments"][bisect.bisect_left(ends, ordinal)]
    require(seg["key"].startswith(f"runs/{aid}/capture/v1/"), "Unexpected segment")
    raw = get_object(seg["key"], seg["sha256"], seg["bytes"])
    for line in raw.split(b"\n"):
        if not line:
            continue
        d = json.loads(line)
        if d["ordinal"] == ordinal:
            require(
                (d.get("sample") or {}).get("attempt_id", aid) == aid, "Wrong attempt"
            )
            return detail(d, mode)
    raise LookupError("Ordinal not found in segment")


def readblob(blob):
    if not blob:
        return ""
    if "utf8" in blob:
        return blob["utf8"]
    if "base64" in blob:
        return base64.b64decode(blob["base64"]).decode("utf-8", "replace")
    return ""


def obj(s):
    try:
        return json.loads(s)
    except (ValueError, TypeError):
        return s


def decode_sse(s):
    """Reassemble Anthropic-style SSE blocks. Keep the original response available separately."""
    blocks = {}
    partial = collections.defaultdict(list)
    single = obj(s)
    if isinstance(single, dict):
        return single.get("content") or [single]
    for line in s.splitlines():
        if not line.startswith("data:"):
            continue
        event = obj(line[5:].strip())
        if not isinstance(event, dict):
            continue
        idx = event.get("index", 0)
        kind = event.get("type")
        if kind == "content_block_start":
            blocks[idx] = event["content_block"].copy()
        elif kind == "content_block_delta":
            d = event.get("delta") or {}
            if idx not in blocks:
                continue
            for key in ("thinking", "text", "partial_json"):
                if isinstance(d.get(key), str):
                    partial[idx, key].append(d[key])
        elif kind == "error":
            blocks["error"] = event
    for (idx, k), v in partial.items():
        if k == "partial_json":
            blocks[idx]["input"] = obj("".join(v))
        else:
            blocks[idx][k] = (blocks[idx].get(k) or "") + "".join(v)
    for block in blocks.values():
        block.pop("signature", None)
    return list(blocks.values())


def noimages(v):
    if isinstance(v, list):
        return [noimages(i) for i in v]
    if not isinstance(v, dict):
        return v
    if v.get("type") in ("image", "document") and "source" in v:
        return {"type": v["type"], "notice": "二进制内容在原始请求中查看"}
    return {k: noimages(x) for k, x in v.items()}


def detail(line, mode="turn"):
    req = readblob(line.get("cli_request"))
    resp = readblob(line.get("cli_response"))
    if mode == "input":
        return {"content": obj(req)}
    if mode == "output":
        return {"content": resp}
    request = obj(req)
    msgs = request.get("messages") if isinstance(request, dict) else []
    incoming = []
    if msgs:
        for msg in reversed(msgs):
            if msg.get("role") == "assistant":
                break
            if msg.get("role") == "user":
                c = msg.get("content", [])
                if isinstance(c, list):
                    incoming[:0] = [
                        noimages(z)
                        for z in c
                        if isinstance(z, dict) and z.get("type") == "tool_result"
                    ]
    item = {
        "ordinal": line["ordinal"],
        "incoming": incoming,
        "blocks": noimages(decode_sse(resp)),
    }
    if line.get("native_search"):
        item["search"] = noimages(line["native_search"])
    if line.get("error"):
        item["error"] = line["error"]
    return item
