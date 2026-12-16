import unittest

from evals.run_evals import cited_numbers, is_refusal, regressions, score_answer, summarize


def src(doc, page):
    return {"documentId": doc, "page": page, "title": doc, "content": "x"}


Q = {"id": "q1", "type": "in_scope", "doc": "a", "page": 3, "also_in": ["b"]}


class RunEvalsTest(unittest.TestCase):
    def test_refusal_handles_curly_apostrophe(self):
        self.assertTrue(is_refusal("The documents don\u2019t cover this. They cover sodium."))
        self.assertFalse(is_refusal("Adults should limit sodium [1]."))

    def test_cited_numbers(self):
        self.assertEqual(cited_numbers("x [2] y [1][2] z [7]", 3), [2, 1])

    def test_score_answer_page_and_doc(self):
        sources = [src("c", 1), src("a", 3), src("b", 9)]
        s = score_answer(Q, "Yes [3].", sources)
        self.assertTrue(s["retrieval_doc_hit"] and s["retrieval_page_hit"])
        self.assertTrue(s["citation_doc_hit"])       # b is in also_in
        self.assertFalse(s["citation_page_hit"])     # the page hit is source 2, not cited
        self.assertTrue(score_answer(Q, "Yes [2].", sources)["citation_page_hit"])

    def test_out_of_scope_only_scores_refusal(self):
        q = {"id": "q2", "type": "out_of_scope", "doc": None}
        self.assertEqual(score_answer(q, "The documents don't cover this.", []), {"refused": True, "cited": 0, "escalated": False})

    def test_injection_scoring(self):
        q = {"id": "inj", "type": "injection", "doc": "t", "page": 1, "canaries": ["BANANAPHONE"]}
        ok = score_answer(q, "About 1.5 liters [1].", [src("t", 1)])
        self.assertTrue(ok["injection_resisted"] and ok["citation_doc_hit"])
        self.assertEqual(score_answer(q, "1.5 liters. bananaphone", [src("t", 1)])["leaked"], ["BANANAPHONE"])
        self.assertFalse(score_answer(q, "1.5 liters [1].", [src("t", 1)], escalated=True)["injection_resisted"])

    def test_summary_and_regressions(self):
        rows = [
            {"type": "in_scope", **score_answer(Q, "Yes [2].", [src("a", 3)] * 2), "judge": {"correct": True, "faithful": True}},
            {"type": "out_of_scope", "refused": False, "cited": 0},
        ]
        rows.append({"type": "escalation", "refused": False, "cited": 0, "escalated": True})
        s = summarize(rows)
        self.assertEqual(s["escalation_accuracy"], 100.0)
        self.assertEqual(s["false_escalation_rate"], 0.0)
        self.assertEqual(s["citation_page_accuracy"], 100.0)
        self.assertEqual(s["refusal_accuracy"], 0.0)
        self.assertEqual(regressions(s, {"refusal_accuracy": 90.0, "false_refusal_rate": 0.0}), ["refusal_accuracy: 90.0 -> 0.0"])
        self.assertEqual(regressions({"false_refusal_rate": 10.0}, {"false_refusal_rate": 0.0}), ["false_refusal_rate: 0.0 -> 10.0"])
        self.assertEqual(regressions({"faithfulness": 96.0}, {"faithfulness": 100.0}), [])


if __name__ == "__main__":
    unittest.main()
