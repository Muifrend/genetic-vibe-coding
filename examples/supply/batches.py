"""Group recommendations into dated purchasing batches."""
from collections import defaultdict
from inventory import result, run, shortage


def plan(parts, need_by):
    batches = defaultdict(list)
    for part in parts:
        missing = shortage(part, need_by)
        if missing:
            row = result(part, missing, need_by)
            batches[row["orderBy"]].append(row)
    return [
        row
        for day in sorted(batches)
        for row in sorted(batches[day], key=lambda entry: entry["sku"])
    ]


if __name__ == "__main__":
    run(plan)
