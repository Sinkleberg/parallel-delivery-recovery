"""Independent fixture oracle and SQLite readback for the parallel delivery lab."""

from collections import Counter
import argparse
import hashlib
import json
from pathlib import Path
import sqlite3

SPECIAL = {
    ("Harbor", "EVT-RACE"): ("00417", 4),
    ("Harbor", "EVT-CRASH"): ("00418", 7),
    ("Ridge", "EVT-CONFLICT"): ("00417", -3),
    ("Drift", "EVT-SLOW"): ("00419", 5),
}


def effects(count):
    result = dict(SPECIAL)
    for number in range(1, count + 1):
        quotient, remainder = divmod(number, 10)
        del quotient
        product = 417 + number % 7
        signed_units = remainder + 1
        if number % 4 == 0:
            signed_units = -signed_units
        tenant = "Ridge" if number % 2 else "Harbor"
        result[(tenant, f"EVT-{number:05}")] = (f"{product:05}", signed_units)
    return result


def digest(rows):
    encoded = json.dumps(rows, ensure_ascii=True, separators=(",", ":")).encode("ascii")
    return hashlib.sha256(encoded).hexdigest()


def effect_rows(expected):
    return [[tenant, key, *values] for (tenant, key), values in sorted(expected.items())]


def inventory_rows(expected):
    stock = Counter()
    for (tenant, _), (sku, units) in expected.items():
        stock[tenant, sku] += units
    return [[tenant, sku, units] for (tenant, sku), units in sorted(stock.items())]


def check(condition, note):
    if not condition:
        raise ValueError(note)


def verify_receipt(result):
    sample = result["regularJobs"]
    expected = effects(sample)
    rows = effect_rows(expected)
    inventory = inventory_rows(expected)
    primary = result["primary"]
    repeat = result["repeat"]
    expected_hash = digest(rows)
    expected_stock = digest(inventory)
    check(result["fictional"] and primary["jobs"] == sample + 7, "Unexpected fixture size")
    check(primary["states"] == {"done": sample + 5, "conflict": 1, "dead": 1}, "Primary state partition mismatch")
    check(primary["attempts"] == sample + 10 and primary["effects"] == len(rows), "Primary attempt or effect count mismatch")
    check(repeat["submitted"] == len(rows) and repeat["newEffects"] == 0 and repeat["deduplicated"] == len(rows),
          "Replay count or idempotency mismatch")
    check(primary["effectSha256"] == repeat["effectSha256"] == expected_hash, "Keyed effects do not match the independent oracle")
    check(primary["stockSha256"] == repeat["stockSha256"] == expected_stock, "Per-tenant/SKU stock does not match the oracle")
    check(result["receiverCompetition"] == {"participants":["A","B"],"released":True},
          "No independent competing deliveries reached the receiver together")
    check(result["primary"]["raceOutcomes"] == ["applied","deduplicated"],
          "Competing envelopes did not yield exactly one stock effect")
    crash = result["crash"]
    check(crash["effectCommittedAtKill"] and crash["localStateAtKill"] == "leased" and crash["processTerminated"]
          and crash["staleAcknowledgementRejected"] and crash["replayedDisposition"] == "deduplicated",
          "Crash ordering or lease handover evidence is incomplete")
    check(result["isolation"]["healthySettlementsWhileSlow"] >= 1 and result["isolation"]["brokenAttempts"] == 3
          and result["isolation"]["failureTenantEffects"] == 0, "Tenant fault isolation incomplete")
    check(result["isolation"]["brokenOutcome"] == "dead" and result["distinctWorkerProcesses"] == 7,
          "Broken-tenant state or OS process count mismatch")
    phase_times = {row["event"]: row["milliseconds"] for row in result["timeline"]}
    phases = ("crash_ack", "worker_stopped", "lease_reclaimed", "replayed", "queue_settled")
    check(all(a < b for a,b in zip((phase_times[p] for p in phases), (phase_times[p] for p in phases[1:]))),
          "Crash and replay timeline is out of order")
    return {"logicalEffects": len(rows), "inventoryKeys": len(inventory), "effectHash": expected_hash,
            "stockHash": expected_stock, "matchedTrueParallelRace": True, "matchedCrashRecovery": True}


def connect(path):
    return sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True)


def verify_sqlite(result, database):
    expected = effects(result["regularJobs"])
    with connect(database / "receiver.db") as service:
        actual = service.execute("SELECT tenant,event_key,sku,units FROM effects ORDER BY tenant,event_key").fetchall()
        stock = service.execute("SELECT tenant,sku,units FROM stock ORDER BY tenant,sku").fetchall()
        check([list(row) for row in actual] == effect_rows(expected), "Live SQLite effects differ from the complete keyed oracle")
        check([list(row) for row in stock] == inventory_rows(expected), "Live inventory SQLite readback differs")
    with connect(database / "outbox.db") as queue:
        job_rows = queue.execute("SELECT id,state,attempts,outcome FROM jobs ORDER BY seq").fetchall()
        attempts = queue.execute("SELECT job_id,attempt_no,worker,response_status,outcome FROM attempts").fetchall()
        check(len(attempts) == result["primary"]["attempts"] + result["repeat"]["submitted"], "Unexpected attempt rows")
        mapped = {row[0]: row[1:] for row in job_rows}
        totals = Counter(row[1] for row in job_rows)
        check(totals == Counter({"done": result["regularJobs"] + 5 + result["repeat"]["submitted"],
                                 "conflict": 1, "dead": 1}), "SQLite job partition mismatch")
        check(mapped["control-crash"] == ("done",2,"deduplicated")
              and mapped["control-conflict-altered"] == ("conflict",1,"conflict")
              and mapped["control-broken"] == ("dead",3,"tenant_unavailable"), "Special SQLite job rows differ")
        crash = [(num,worker,status,outcome) for key,num,worker,status,outcome in attempts if key=="control-crash"]
        check(sorted(crash) == [(1,"A",None,"abandoned"),(2,"R",200,"deduplicated")], "SQLite crash lease transition differs")
        check(not queue.execute("SELECT count(*) FROM jobs WHERE token IS NOT NULL OR lease_until IS NOT NULL").fetchone()[0],
              "A terminal row retained a lease")
        check(sum(key.startswith("again-") and status == 200 and outcome == "deduplicated"
                  for key,_,_,status,outcome in attempts) == result["repeat"]["submitted"], "Replay attempt detail differs")
    return {"allSqliteEffectsMatched": len(expected), "stockRowsMatched": len(stock), "attemptRowsMatched": len(attempts)}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("result", type=Path)
    parser.add_argument("--database", type=Path)
    args = parser.parse_args()
    result = json.loads(args.result.read_text(encoding="utf8"))
    print(json.dumps({**verify_receipt(result), **(verify_sqlite(result, args.database) if args.database else {})}))
