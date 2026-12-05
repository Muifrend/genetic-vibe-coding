"""Count a short document using one in-memory string."""
import json
import sys


def count(text):
    lines = text.count("\n") + int(bool(text) and not text.endswith("\n"))
    return {"lines": lines, "words": len(text.split())}


if __name__ == "__main__":
    print(json.dumps(count(sys.stdin.read())))
