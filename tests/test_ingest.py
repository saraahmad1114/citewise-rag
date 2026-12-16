"""Ingestion tests that run without any API keys or network."""
import tempfile
import unittest
from pathlib import Path

from ingest.chunk import MIN_WORDS, chunk_pages, estimate_tokens
from ingest.ingest import vector_literal
from ingest.parse import clean, extract_pages


class CleanTest(unittest.TestCase):
    def test_joins_hyphenated_line_breaks_and_spaces(self):
        self.assertEqual(clean("sodi-\num  intake\u00a0is \n\n\n\nhigh"), "sodium intake is\n\nhigh")


class ChunkTest(unittest.TestCase):
    def test_short_page_is_one_chunk_and_tiny_page_is_skipped(self):
        pages = [(1, "cover"), (2, " ".join(["word"] * 100))]
        chunks = chunk_pages(pages)
        self.assertEqual(len(chunks), 1)
        self.assertEqual(chunks[0].page, 2)
        self.assertEqual(chunks[0].index, 0)

    def test_long_page_splits_with_overlap_and_keeps_page(self):
        words = [f"w{i}" for i in range(1000)]
        chunks = chunk_pages([(7, " ".join(words))], target_tokens=200, overlap_tokens=40)
        self.assertGreater(len(chunks), 1)
        self.assertTrue(all(c.page == 7 for c in chunks))
        self.assertEqual([c.index for c in chunks], list(range(len(chunks))))
        first, second = chunks[0].content.split(), chunks[1].content.split()
        self.assertTrue(set(first) & set(second), "consecutive chunks should overlap")
        self.assertEqual(chunks[-1].content.split()[-1], "w999", "last word must be kept")
        self.assertLessEqual(max(c.token_count for c in chunks), 201)

    def test_chunks_never_cross_pages(self):
        pages = [(1, " ".join(["a"] * 50)), (2, " ".join(["b"] * 50))]
        chunks = chunk_pages(pages)
        self.assertEqual([c.page for c in chunks], [1, 2])
        self.assertNotIn("b", chunks[0].content.split())

    def test_estimate_tokens(self):
        self.assertEqual(estimate_tokens("one two three"), 4)
        self.assertGreater(MIN_WORDS, 0)


class ParseTest(unittest.TestCase):
    def test_docx_and_xlsx(self):
        import docx
        import openpyxl

        with tempfile.TemporaryDirectory() as tmp:
            d = docx.Document()
            for i in range(12):
                d.add_paragraph(" ".join([f"para{i}"] * 50))
            dpath = Path(tmp) / "a.docx"
            d.save(dpath)
            pages = extract_pages(dpath)
            self.assertEqual(len(pages), 2)  # 600 words -> 500-word page + remainder
            self.assertIn("para0", pages[0][1])

            wb = openpyxl.Workbook()
            wb.active.title = "Sodium"
            wb.active.append(["Food", "mg"])
            wb.active.append(["Bread", 150])
            wb.create_sheet("Empty")
            xpath = Path(tmp) / "b.xlsx"
            wb.save(xpath)
            pages = extract_pages(xpath)
            self.assertEqual([p for p, _ in pages], [1, 2])
            self.assertIn("Bread | 150", pages[0][1])

    def test_unsupported_type(self):
        with self.assertRaises(ValueError):
            extract_pages(Path("notes.txt"))


class VectorLiteralTest(unittest.TestCase):
    def test_format(self):
        self.assertEqual(vector_literal([0.5, -1.0, 2e-8]), "[0.5,-1,2e-08]")


if __name__ == "__main__":
    unittest.main()
