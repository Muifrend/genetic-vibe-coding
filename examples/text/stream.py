"""Count lines and whitespace-delimited words from standard input."""
import json
import sys


def count(stream):
    lines = words = 0
    for line in stream:
        lines += 1
        words += len(line.split())
    return {"lines": lines, "words": words}


if __name__ == "__main__":
    print(json.dumps(count(sys.stdin)))
