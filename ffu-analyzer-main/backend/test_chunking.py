"""Quick invariant tests for split_page(). Run: python3 test_chunking.py

Not using pytest to avoid an extra dependency — plain asserts + a tiny runner.
"""
import main

MAX = main.MAX_CHUNK_CHARS


def test_empty_returns_no_chunks():
    assert main.split_page("") == []
    assert main.split_page("   \n  \n ") == []


def test_short_text_below_min_is_dropped():
    assert main.split_page("Hello world") == []


def test_paragraphs_are_grouped_under_max():
    text = "\n\n".join(["A" * 800, "B" * 800, "C" * 800])
    chunks = main.split_page(text)
    assert all(len(c) <= MAX for c in chunks), [len(c) for c in chunks]


def test_no_chunk_exceeds_max():
    # One long paragraph with no blank lines, ~4000 chars.
    text = "ord " * 1000
    chunks = main.split_page(text)
    oversized = [len(c) for c in chunks if len(c) > MAX]
    assert not oversized, f"chunks over {MAX}: {oversized}"


def test_no_tiny_junk_chunks():
    # A stray page number between two real paragraphs.
    text = "First real paragraph with content.\n\n7\n\nSecond real paragraph."
    chunks = main.split_page(text)
    tiny = [c for c in chunks if len(c.strip()) < 30]
    assert not tiny, f"tiny junk chunks: {tiny!r}"


def run():
    tests = [v for k, v in sorted(globals().items()) if k.startswith("test_")]
    passed = 0
    for t in tests:
        try:
            t()
            print(f"PASS  {t.__name__}")
            passed += 1
        except AssertionError as e:
            print(f"FAIL  {t.__name__}: {e}")
        except Exception as e:
            print(f"ERROR {t.__name__}: {type(e).__name__}: {e}")
    print(f"\n{passed}/{len(tests)} passed")


if __name__ == "__main__":
    run()
