"""Read the offline browser files as data without executing JavaScript."""

import base64
import gzip
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent
DATA = ROOT / "data"
ID = re.compile(r"[ar]-[a-f0-9]{40}")
VERSION = "tb_science_web_ae@ba17088c"


def require(ok, label):
    if not ok:
        raise ValueError(label)


def read_catalog():
    s = (DATA / "catalog.js").read_text(encoding="utf-8").strip()
    require(s.startswith("window.TBS=") and s.endswith(";"), "Invalid catalog")
    db = json.loads(s[len("window.TBS=") : -1])
    require(db["version"].startswith(VERSION), "Wrong dataset")
    return db


def read_run(aid):
    require(ID.fullmatch(aid), "Invalid attempt")
    text = (DATA / "runs" / (aid + ".js")).read_text(encoding="ascii").strip()
    prefix = f'window.receivePack("{aid}","'
    require(text.startswith(prefix) and text.endswith('");'), "Invalid package")
    packed = base64.b64decode(text[len(prefix) : -3], validate=True)
    run = json.loads(gzip.decompress(packed))
    require(run["meta"]["attempt_id"] == aid, "Wrong attempt")
    return run


def verify():
    db = read_catalog()
    ids = set()
    totals = {
        "events": 0,
        "calls": 0,
        "searches": 0,
        "tool_calls": 0,
        "truncations": 0,
        "bytes": 0,
    }
    passed = 0
    require(len({t["id"] for t in db["tasks"]}) == len(db["tasks"]) == 70, "Task count")
    for task in db["tasks"]:
        require(
            task["q"] and task["source"] in {r["aid"] for r in task["runs"]},
            "Task text",
        )
        require(
            {r["mv"] for r in task["runs"]} == {"213", "550", "584"}, "Model groups"
        )
        passed += any(r["score"] for r in task["runs"])
        for r in task["runs"]:
            a = r["aid"]
            require(a not in ids, "Duplicate attempt")
            ids.add(a)
            p = read_run(a)
            f, s, m = p["facts"], p["summary"], p["meta"]
            require(
                m["task_id"] == task["id"] and m["dataset_version"] == db["version"], a
            )
            require(
                r["mv"] == m["model_version_id"]
                and r["rd"] == m["round"]
                and r["score"] == float(m["score"]),
                a,
            )
            require(
                len(f["rows"]) == r["n"] == s["model_calls"] + s["searches"]["records"],
                a,
            )
            require(len({x["ordinal"] for x in f["rows"]}) == r["n"], a)
            require(r["calls"] == s["model_calls"] + len(s["capture_retries"]), a)
            totals["events"] += r["n"]
            totals["calls"] += r["calls"]
            totals["searches"] += s["searches"]["records"]
            totals["tool_calls"] += f["tool_calls"]
            totals["truncations"] += int(s["truncated_final_call"])
            totals["bytes"] += p["size"]
            if a == db["example"]:
                require(len(p["example"]) == r["n"] == 33, "Example data")
    require(
        ids == {p.stem for p in (DATA / "runs").glob("*.js")} and len(ids) == 619,
        "Run list",
    )
    require(passed == 52 and db["example"] in ids and totals == db["total"], "Summary")
    print(
        f"OK · 70 tasks / {len(ids)} runs / {totals['events']:,} steps / {passed} solved"
    )


if __name__ == "__main__":
    verify()
