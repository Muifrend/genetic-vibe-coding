"""Keep purchase recommendations in earliest-deadline order during intake."""
import heapq
from inventory import result, run, shortage


def plan(parts, need_by):
    queue = []
    for position, part in enumerate(parts):
        missing = shortage(part, need_by)
        if missing:
            row = result(part, missing, need_by)
            heapq.heappush(queue, (row["orderBy"], row["sku"], position, row))
    return [heapq.heappop(queue)[-1] for _ in range(len(queue))]


if __name__ == "__main__":
    run(plan)
