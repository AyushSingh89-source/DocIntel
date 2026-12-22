import unittest
from analysis import analyze, classify


def vectorize(lines):
    return [[float("shipping" in s.lower()), float("shipping" not in s.lower())] for s in lines]


def report(mode, *documents):
    return analyze({"mode": mode, "pages": [
        {"page": 1, "text": text, "version": str(i)}
        for i, text in enumerate(documents)
    ]}, vectorize)


class AnalysisTests(unittest.TestCase):
    def test_section_gaps(self):
        data = report("compare", "SHIPPING\nReturns are allowed.", "Returns are allowed.")
        self.assertEqual(data["rows"][0]["label"], "Unmatched heading")
        self.assertEqual(data["rows"][0]["sources"][0]["quote"], "SHIPPING")

    def test_changes(self):
        rows = report("compare", "Pay within 30 days.", "Pay within 60 days.")["rows"]
        self.assertEqual(rows[0]["value"], "30 → 60")
        self.assertEqual(len(rows[0]["sources"]), 2)
        self.assertEqual(classify("Pets are permitted", "Pets are not permitted"), "Possible contradiction")

    def test_extraction(self):
        data = report("extract", "Invoice #7\nDue 2029-04-19\nAmount: ₹2,300.50\nPaid | Yes")
        values = {r["label"]:r["value"] for r in data["rows"]}
        self.assertEqual(values["Invoice number"], "7")
        self.assertEqual(values["Amount"], "₹2,300.50")
        self.assertEqual(values["Date"], "2029-04-19")
        self.assertEqual(values["Table row"], "Paid | Yes")

    def test_sampling_and_empty(self):
        data = report("executive", "\n".join(f"Payment term {i}" for i in range(250)))
        self.assertTrue(data["sampled"])
        self.assertLessEqual(len(data["rows"]), 3)
        self.assertFalse(report("actions", "A quiet day.")["rows"])
        with self.assertRaises(ValueError):
            report("extract", "  ")


if __name__ == "__main__":
    unittest.main()
