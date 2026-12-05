"""Count input incrementally, including documents containing extremely long lines."""
import json
import sys


def count(stream):
    lines = words = 0
    in_word = False
    last = ""
    for chunk in iter(lambda: stream.read(65536), ""):
        for character in chunk:
            is_word = not character.isspace()
            words += int(is_word and not in_word)
            lines += int(character == "\n")
            last, in_word = character, is_word
    return {"lines": lines + int(bool(last) and last != "\n"), "words": words}


if __name__ == "__main__":
    print(json.dumps(count(sys.stdin)))
