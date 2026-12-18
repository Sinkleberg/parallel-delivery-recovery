"""Independent controls for the published parallel-delivery receipts."""
from copy import deepcopy
import json
from pathlib import Path
import unittest

from verify import digest, effect_rows, effects, verify_receipt

EVIDENCE = Path(__file__).parent / "evidence/result.json"


class ReceiptTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.result = json.loads(EVIDENCE.read_text(encoding="utf8"))

    def test_pilot_and_scale_match_independent_effects(self):
        for phase, count in (("pilot", 44), ("full", 2052)):
            self.assertEqual(verify_receipt(self.result[phase])["logicalEffects"], count)

    def test_same_total_key_swap_fails(self):
        full = deepcopy(self.result["full"])
        expected = effects(full["regularJobs"])
        before = effect_rows(expected)
        first, second = list(sorted(expected))[:2]
        expected[first], expected[second] = expected[second], expected[first]
        after = effect_rows(expected)
        self.assertEqual(sum(row[-1] for row in before), sum(row[-1] for row in after))
        self.assertNotEqual(digest(before), digest(after))
        full["primary"]["effectSha256"] = full["repeat"]["effectSha256"] = digest(after)
        with self.assertRaisesRegex(ValueError, "Keyed effects"):
            verify_receipt(full)

    def test_extra_repeat_effect_is_rejected(self):
        full = deepcopy(self.result["full"])
        full["repeat"]["newEffects"] = 1
        with self.assertRaisesRegex(ValueError, "Replay count"):
            verify_receipt(full)

    def test_same_worker_cannot_claim_concurrent_receiver_proof(self):
        full = deepcopy(self.result["full"])
        full["receiverCompetition"]["participants"] = ["A", "A"]
        with self.assertRaisesRegex(ValueError, "competing deliveries"):
            verify_receipt(full)

    def test_crash_proof_requires_rejected_stale_token(self):
        full = deepcopy(self.result["full"])
        full["crash"]["staleAcknowledgementRejected"] = False
        with self.assertRaisesRegex(ValueError, "lease handover"):
            verify_receipt(full)

    def test_zero_healthy_activity_during_slow_interval_fails(self):
        full = deepcopy(self.result["full"])
        full["isolation"]["healthySettlementsWhileSlow"] = 0
        with self.assertRaisesRegex(ValueError, "Tenant fault"):
            verify_receipt(full)

    def test_published_evidence_has_no_worker_pids_database_or_endpoint(self):
        payload = EVIDENCE.read_text(encoding="utf8")
        for value in ("workerPids", "limitedLogs", "receiver.db", "outbox.db", "127.0.0.1", "token"):
            self.assertNotIn(value, payload)


if __name__ == "__main__":
    unittest.main()
