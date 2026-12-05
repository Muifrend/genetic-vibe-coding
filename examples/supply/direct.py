"""Collect order recommendations and sort once."""
from inventory import result, run, shortage


def plan(parts, need_by):
    orders = []
    for part in parts:
        missing = shortage(part, need_by)
        if missing:
            orders.append(result(part, missing, need_by))
    return sorted(orders, key=lambda row: (row["orderBy"], row["sku"]))


if __name__ == "__main__":
    run(plan)
