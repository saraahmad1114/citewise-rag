import unittest

from evals.retrieval_eval import score_hits, summarize


class ScoreHitsTest(unittest.TestCase):
    q = {"doc": "a", "page": 3, "also_in": ["b"]}

    def test_page_and_doc_hit(self):
        r = score_hits([("x", 1), ("a", 3)], self.q)
        self.assertEqual((r["doc_rank"], r["page_rank"]), (2, 2))

    def test_also_in_counts_for_doc_not_page(self):
        r = score_hits([("b", 9)], self.q)
        self.assertTrue(r["doc_hit"])
        self.assertFalse(r["page_hit"])

    def test_wrong_page_is_doc_hit_only(self):
        r = score_hits([("a", 4)], self.q)
        self.assertTrue(r["doc_hit"])
        self.assertFalse(r["page_hit"])

    def test_unknown_page_excluded_from_page_rate(self):
        results = [score_hits([("a", 1)], {"doc": "a", "page": None}),
                   score_hits([("z", 1)], self.q)]
        s = summarize(results)
        self.assertEqual(s["doc_hit_rate"], 0.5)
        self.assertEqual(s["page_hit_rate"], 0.0)
        self.assertEqual(s["doc_mrr"], 0.5)


if __name__ == "__main__":
    unittest.main()
