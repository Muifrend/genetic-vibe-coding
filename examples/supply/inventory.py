"""Shared JSON boundary for a procurement snapshot. All dates are calendar dates."""
import json
import math
import sys
from datetime import date, timedelta


def quantity(value):
    if type(value) not in (int, float) or value < 0 or not math.isfinite(value):
        raise ValueError("Quantities must be nonnegative finite numbers")
    return value


def shortage(part, need_by):
    available = quantity(part["onHand"])
    for delivery in part["incoming"]:
        amount = quantity(delivery["quantity"])
        if date.fromisoformat(delivery["arrival"]) <= need_by:
            available += amount
    return max(0, quantity(part["required"]) - available)


def result(part, missing, need_by):
    days = part["leadDays"]
    if type(days) is not int or days < 0:
        raise ValueError("leadDays must be a nonnegative whole number")
    return {
        "sku": part["sku"],
        "quantity": missing,
        "orderBy": (need_by - timedelta(days=days)).isoformat(),
    }


def run(plan):
    try:
        snapshot = json.load(sys.stdin)
        need_by = date.fromisoformat(snapshot["needBy"])
        json.dump(plan(snapshot["parts"], need_by), sys.stdout, allow_nan=False)
        print()
    except (TypeError, KeyError, ValueError, OverflowError) as error:
        print("Invalid procurement snapshot:", error, file=sys.stderr)
        sys.exit(2)
