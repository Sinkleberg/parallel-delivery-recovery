window.PARALLEL_DELIVERY = {
  "pilot": {
    "fictional": true,
    "regularJobs": 40,
    "leaseMilliseconds": 1600,
    "distinctWorkerProcesses": 7,
    "receiverCompetition": {
      "participants": [
        "A",
        "B"
      ],
      "released": true
    },
    "primary": {
      "jobs": 47,
      "states": {
        "conflict": 1,
        "dead": 1,
        "done": 45
      },
      "attempts": 50,
      "raceOutcomes": [
        "applied",
        "deduplicated"
      ],
      "effects": 44,
      "effectSha256": "9720de5984ef9319dcdc97a344f8509b17098996e92faf7c2b322bf53343722e",
      "stockSha256": "9f41ee694e510ac335da9469d1b22cab593497c505f80f86cd435168246ced0a"
    },
    "crash": {
      "effectCommittedAtKill": true,
      "localStateAtKill": "leased",
      "processTerminated": true,
      "staleAcknowledgementRejected": true,
      "replayedDisposition": "deduplicated"
    },
    "isolation": {
      "healthySettlementsWhileSlow": 43,
      "brokenAttempts": 3,
      "brokenOutcome": "dead",
      "failureTenantEffects": 0,
      "slowRoundTripMs": 616.24
    },
    "repeat": {
      "submitted": 44,
      "deduplicated": 44,
      "newEffects": 0,
      "effectSha256": "9720de5984ef9319dcdc97a344f8509b17098996e92faf7c2b322bf53343722e",
      "stockSha256": "9f41ee694e510ac335da9469d1b22cab593497c505f80f86cd435168246ced0a",
      "milliseconds": 704.43
    },
    "timeline": [
      {
        "event": "race_envelope_a",
        "lane": "B",
        "milliseconds": 301.51
      },
      {
        "event": "race_envelope_b",
        "lane": "A",
        "milliseconds": 303.78
      },
      {
        "event": "slow_start",
        "lane": "S",
        "milliseconds": 310.18
      },
      {
        "event": "slow_finish",
        "lane": "S",
        "milliseconds": 926.42
      },
      {
        "event": "crash_ack",
        "lane": "A",
        "milliseconds": 430.84
      },
      {
        "event": "worker_stopped",
        "lane": "A",
        "milliseconds": 438.47
      },
      {
        "event": "lease_reclaimed",
        "lane": "R",
        "milliseconds": 2053.21
      },
      {
        "event": "replayed",
        "lane": "R",
        "milliseconds": 2086.7
      },
      {
        "event": "queue_settled",
        "lane": "R",
        "milliseconds": 2099.36
      }
    ]
  },
  "full": {
    "fictional": true,
    "regularJobs": 2048,
    "leaseMilliseconds": 1600,
    "distinctWorkerProcesses": 7,
    "receiverCompetition": {
      "participants": [
        "A",
        "B"
      ],
      "released": true
    },
    "primary": {
      "jobs": 2055,
      "states": {
        "conflict": 1,
        "dead": 1,
        "done": 2053
      },
      "attempts": 2058,
      "raceOutcomes": [
        "applied",
        "deduplicated"
      ],
      "effects": 2052,
      "effectSha256": "b82b299cda6e7845728559c424830c812d1a22f69d8196f27771feb9a36ff3e2",
      "stockSha256": "9768c36e379f4cbf1c8b88b59bfc76a0445a1d1da1518a2c4bb436d26f4745bb"
    },
    "crash": {
      "effectCommittedAtKill": true,
      "localStateAtKill": "leased",
      "processTerminated": true,
      "staleAcknowledgementRejected": true,
      "replayedDisposition": "deduplicated"
    },
    "isolation": {
      "healthySettlementsWhileSlow": 55,
      "brokenAttempts": 3,
      "brokenOutcome": "dead",
      "failureTenantEffects": 0,
      "slowRoundTripMs": 598.45
    },
    "repeat": {
      "submitted": 2052,
      "deduplicated": 2052,
      "newEffects": 0,
      "effectSha256": "b82b299cda6e7845728559c424830c812d1a22f69d8196f27771feb9a36ff3e2",
      "stockSha256": "9768c36e379f4cbf1c8b88b59bfc76a0445a1d1da1518a2c4bb436d26f4745bb",
      "milliseconds": 24177.28
    },
    "timeline": [
      {
        "event": "race_envelope_a",
        "lane": "A",
        "milliseconds": 249.11
      },
      {
        "event": "race_envelope_b",
        "lane": "B",
        "milliseconds": 256.19
      },
      {
        "event": "slow_start",
        "lane": "S",
        "milliseconds": 261.61
      },
      {
        "event": "slow_finish",
        "lane": "S",
        "milliseconds": 860.06
      },
      {
        "event": "crash_ack",
        "lane": "A",
        "milliseconds": 351.21
      },
      {
        "event": "worker_stopped",
        "lane": "A",
        "milliseconds": 381.52
      },
      {
        "event": "lease_reclaimed",
        "lane": "R",
        "milliseconds": 1975.2
      },
      {
        "event": "replayed",
        "lane": "R",
        "milliseconds": 2004.96
      },
      {
        "event": "queue_settled",
        "lane": "R",
        "milliseconds": 21512.34
      }
    ]
  }
};
