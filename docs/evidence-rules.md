# Skill Evidence Engine — Rules v1

The evidence engine turns stored evaluations into a per-skill **evidence status** that can be explained. It is:

- **Deterministic.** The same stored inputs always give the same output. No clock, no randomness, no ML.
- **Fully recalculated.** It is never built up with running counters (ADR-4).
- **Versioned.** Every result records the `rulesVersion` that produced it (E10).
- **Traceable.** Every status links to the challenges, submissions and evaluations behind it.

The engine lives in `packages/shared/src/evidence/`: a pure `computeStudentEvidence(inputs, rules)`, plus `rules/v1.js`. The jobs worker loads the inputs, calls the pure function, and writes the result.

## 1. Concepts

| Term | Meaning |
|---|---|
| Claim | Student self-declares a skill (`studentSkills`). Never evidence on its own |
| Countable evaluation | A submission's evaluation (database-design §2.13). Every stored evaluation has a verdict about the code: a platform failure stores none (P8-8). Today a submission has at most one, written when it becomes `COMPLETED`. A submission without one (`QUEUED`, `PROCESSING` or `INTERNAL_ERROR`) contributes nothing. If regrading (Phase 13) adds more, the latest counts, and a regrade that fails leaves the previous one in place; how they are ordered is decided then |
| Attempted challenge (for skill S) | A challenge with ≥ 1 submission that has a countable evaluation and whose effective skills include S |
| Passed challenge (for skill S) | An attempted challenge where ≥ 1 of those countable evaluations is `ACCEPTED` |
| Unique | Counted per **challenge**, never per submission or version. Ten submissions to one challenge, even across versions, = 1 attempted, at most 1 passed |
| Coverage (of S) | Number of challenges with status `PUBLISHED` or `ARCHIVED` whose published version is tagged with S (for LANGUAGE skills: challenges supporting that language) |

`COMPILATION_ERROR`, `WRONG_ANSWER`, `TIME_LIMIT_EXCEEDED`, `RUNTIME_ERROR` and `MEMORY_LIMIT_EXCEEDED` are all countable. They show the student attempted the challenge. Only `ACCEPTED` counts as a pass (E4). `score` is shown but never used for status.

## 2. Effective skills of a submission

```text
effectiveSkills(sub) =
    tagSkills(sub)  ∪  languageSkill(sub.language)            # E3

tagSkills(sub) =
    if challenge.retroTag && sub.challengeSnapshot.versionNumber < challenge.retroTag.versionNumber
        → challenge.retroTag.skillIds                           # explicit retroactive re-tag (E6)
    else
        → sub.challengeSnapshot.skillIds                        # default: tags at submit time

languageSkill('cpp17') = skills.findOne({ languageKey: 'cpp17' })   # "C++"
```

A submission pins one challenge version; its snapshot holds that version's number, tags, difficulty and limits (database-design §2.12). A new version changes nothing for earlier submissions. `retroTag` is added in Phase 13.

Difficulty always comes from `sub.challengeSnapshot.difficulty`, and is the same in every published version of a challenge (P6-7). Retroactive changes apply to tags only. If a difficulty is wrong, the challenge should be archived and replaced.

Inactive (retired) skills keep their claims and evidence and appear with a "retired" label.

## 3. Metrics per (student, skill)

| Metric | Definition |
|---|---|
| `uniqueAttempted` | count of attempted challenges |
| `uniquePassed` | count of passed challenges |
| `totalAttempts` | count of submissions with a countable evaluation |
| `passRate` | `uniquePassed / uniqueAttempted` (per challenge, so retrying is never penalized) |
| `byDifficulty` | `{EASY, MEDIUM, HARD} × {attempted, passed}` (unique challenges) |
| `passedMediumOrHard` | `byDifficulty.MEDIUM.passed + byDifficulty.HARD.passed` |
| `passedTopicCount` | UMBRELLA/LANGUAGE skills only: number of distinct TOPIC skills among the passed challenges' effective skills |
| `firstAssessedAt` / `lastAssessedAt` | min / max `submission.createdAt` over countable submissions. The time of the work, not the time of grading, so a regrade doesn't make evidence look recent |

## 4. Status rules v1

Thresholds live in `rules/v1.js`:

```js
export const RULES_V1 = {
  version: 'v1',
  demonstrated: { minUniquePassed: 3, minPassedMediumOrHard: 1, minPassedTopics: 3 /* UMBRELLA & LANGUAGE only — pending R2 */ },
  partial:      { minUniquePassed: 1 },
  assessed:     { minUniqueAttempted: 1 },
  minCoverageForDemonstrated: 4,          // E8
  staleAfterDays: 365,                    // E5 — applied at read time only
};
```

Decision procedure for one skill:

```text
if uniqueAttempted == 0:
    status = claimed ? CLAIMED : (no row)
else:
    meetsDemo = uniquePassed >= 3
             && passedMediumOrHard >= 1
             && (kind not in {UMBRELLA, LANGUAGE} || passedTopicCount >= 3)
    if meetsDemo && coverage >= 4:           status = DEMONSTRATED
    elif uniquePassed >= 1:                  status = PARTIALLY_DEMONSTRATED
                                             coverageCapped = meetsDemo && coverage < 4
    else:                                    status = ASSESSED
```

- **CLAIMED vs evidence (E2).** `claimed` is stored as its own field. A skill with evidence shows its evidence status whether or not it's claimed. The UI shows "Claimed" as an extra marker. Unclaiming never deletes evidence.
- **Claim-only skills** (kind `CLAIM_ONLY`, e.g. React, DBMS) have no challenges, so they can only ever be CLAIMED. The UI labels them "Not yet assessable on ProofWork".
- **Recency (E5).** Status doesn't decay. `isStale = lastAssessedAt < now − 365d` is computed when the data is read, which keeps the stored result deterministic.

### Explanation shown to users

The UI renders `ruleProgress.requirements`, for example:

| Requirement | Required | Actual | |
|---|---|---|---|
| Unique challenges passed | 3 | 2 | ✗ |
| Passed at Medium or Hard | 1 | 1 | ✓ |
| Skill has enough challenges on ProofWork | 4 | 4 | ✓ |

> **Partially demonstrated** — passed 2 of 3 attempted challenges tagged *Dynamic Programming*. Pass one more unique challenge to reach *Demonstrated*. Rules v1.

Every contribution row links to its challenge and its best submission. Students get the submission link; employers get no submission links (P2/P4).

## 5. Contributions (traceability)

For each attempted challenge, the engine stores one contribution:

| Field | Selection rule (deterministic) |
|---|---|
| `passed` | any countable evaluation ACCEPTED |
| `bestSubmissionId` / `bestEvaluationId` | if passed: the **earliest** ACCEPTED submission (`createdAt`, then `_id`); otherwise the highest score, ties broken by the latest submission |
| `attempts` | countable submissions for this challenge |
| `firstPassedAt`, `lastAttemptAt` | from submissions |

The status-change history (`skillEvidenceEvents`) records what caused each change: `EVALUATION | CLAIM | RETAG | COVERAGE | REGRADE | BACKFILL` plus a reference ID.

## 6. Recalculation, idempotency and concurrency

### Trigger → recalculation

| Trigger | Students recalculated |
|---|---|
| Evaluation persisted (initial, retry, regrade) | that student |
| Claim added or removed | that student |
| Challenge published, archived or tags changed (incl. retroactive) | students with submissions on the challenge ∪ students with evidence rows for any affected skill (coverage changed) |
| New rules version deployed | everyone (backfill job, in batches) |
| Profile changed | no evidence change; only `rebuild-candidate` |

### Algorithm (jobs worker, `recompute-student`)

Phase 9 work. The `evidenceSeq` / `evidenceAppliedSeq` fields and the claim triggers don't exist yet; until then every claim is reported as `CLAIMED`.

```text
1. seq ← studentProfiles.findOneAndUpdate({userId}, {$inc: {evidenceSeq: 1}}).evidenceSeq
2. READ (all after step 1):
     claims, submissions(studentId) + snapshot,
     evaluations(studentId) → the countable one of each submission,
     referenced challenges (retroTag), skills (kind, languageKey, status),
     coverage for every skill involved
3. result ← computeStudentEvidence(inputs, ACTIVE_RULES)     # pure
4. inputsHash per skill ← sha256(canonicalJSON({rulesVersion, claimed, coverage,
        sorted [(submissionId, evaluationId, verdict, difficulty, effectiveSkills)]}))
5. TRANSACTION:
     guard: studentProfiles.updateOne({userId, evidenceAppliedSeq: {$lt: seq}},
                                      {$set: {evidenceAppliedSeq: seq}})
            → matchedCount 0 ⇒ a newer run already applied ⇒ abort, ack job
     for each skill in result: if inputsHash unchanged → skip; else upsert skillEvidence
     delete skillEvidence rows not in result (e.g., unclaimed, no evidence)
     insert skillEvidenceEvents for every status change
     upsert/delete candidateSearchIndex (if discoverable & active)
```

**Why this is correct**

| Hazard | Why it's safe |
|---|---|
| Duplicate job | Same inputs → same hashes → no writes, no events. A guard bump is the only side effect |
| Two runs at once | Each gets a distinct `seq`. Every data change happens *before* the trigger that calls `$inc`, so the highest seq has read every change. The guard lets only a higher seq write; transactions serialize on the guard document. A lower seq that finishes later aborts |
| Repeated submissions | Counted per unique challenge |
| Regrade | The new evaluation replaces the old one as the countable one; the old evaluation stays stored and the event records `REGRADE` |
| Infrastructure failure | No evaluation is stored, so there is nothing to count and nothing triggers a recalculation. A failed regrade leaves the previous evaluation counting |
| Tag change | Default: no effect (snapshot). Retroactive: an explicit `retroTag` + recalculation, audited |
| Archived challenge | Still counts toward evidence and coverage (E7) |
| Threshold change | New `rules/vN.js`, then `ACTIVE_RULES_VERSION=vN` and a backfill; every row and event names its version; old rule files stay in the repo so historical events can still be explained |

## 7. Worked examples (these become unit tests)

Skills: **C++** (LANGUAGE), **DSA** (UMBRELLA), **Sorting & Binary Search** (TOPIC, coverage 4).

1. **The spec's example.** A student submits C++ to *Ch-08* (MEDIUM; tags DSA, Sorting & BS, Arrays & Hashing). ACCEPTED 10/10.
   - Effective skills: C++, DSA, Sorting & BS, Arrays & Hashing.
   - Each has uniqueAttempted 1, uniquePassed 1 → **PARTIALLY_DEMONSTRATED**.
   - Contribution → Ch-08, with that submission and evaluation.
2. **Retries don't inflate.** Four WA then one AC on the same challenge → uniqueAttempted 1, uniquePassed 1, totalAttempts 5, passRate 1.0.
3. **Easy-only.** Three EASY passes on Sorting & BS → uniquePassed 3, passedMediumOrHard 0 → **PARTIALLY_DEMONSTRATED**. The requirement "≥1 Medium/Hard" is shown unmet.
4. **Demonstrated.** Passes on Ch-07 (E), Ch-08 (M), Ch-10 (E) → 3 unique, 1 medium, coverage 4 → **DEMONSTRATED** for Sorting & BS.
5. **Infrastructure failure.** The next submission ends in the state `INTERNAL_ERROR` → it has no evaluation → a recalculation finds the same inputs → hashes unchanged → no writes.
6. **Duplicate job.** The same `recompute-student` runs twice → the second run writes nothing.
7. **Regrade downgrade.** An admin adds a hidden edge case to Ch-08 and regrades. The student's only Ch-08 submission becomes WA. Sorting & BS drops to 2 unique passed → **PARTIALLY_DEMONSTRATED**; the event is recorded with trigger REGRADE.
8. **Coverage cap.** A topic with 3 published challenges, all passed (one MEDIUM) → **PARTIALLY_DEMONSTRATED**, `coverageCapped=true`, shown as "This skill doesn't yet have enough challenges on ProofWork to be demonstrated".
9. **Umbrella breadth (pending R2).** Three passes all tagged only Arrays & Hashing (+ DSA): DSA has 3 unique, but passedTopicCount = 1 → **PARTIALLY_DEMONSTRATED** for DSA.
10. **Claim only.** The student claims React → **CLAIMED**, "Not yet assessable".
11. **Retroactive re-tag.** Ch-05 gains the Strings tag retroactively. Earlier submissions now count toward Strings, and the events are recorded with trigger RETAG.

## 8. Things evidence never does

- Use ML or AI, or produce proficiency labels such as Expert or Advanced.
- Combine everything into one candidate score.
- Count `score` or partial test passes toward status.
- Expose hidden-test details.
- Claim proctored integrity. Every evidence view carries: *"Evidence is generated from unproctored, automatically graded challenges on ProofWork."* (E9)

## 9. MVP skill taxonomy and challenge coverage

**Approved (R1); implemented in Phase 4** as the seed file `backend/src/scripts/seed/skills.data.js`. Trees & Graphs stays a single topic until there are enough challenges to evidence Trees and Graphs separately.

| Kind | Skills |
|---|---|
| LANGUAGE | C++ (`languageKey: cpp17`) |
| UMBRELLA | Data Structures & Algorithms (tagged on every challenge) |
| TOPIC | Arrays & Hashing · Strings · Sorting & Binary Search · Two Pointers & Sliding Window · Linear Data Structures (stacks, queues, linked lists) · Trees & Graphs · Dynamic Programming |
| CLAIM_ONLY | Java · Python · JavaScript · React · Node.js · MongoDB · SQL · DBMS · Operating Systems · Computer Networks · Git |

To meet E8 (coverage ≥ 4) with about 20 challenges, Stacks/Queues/Linked Lists are merged into *Linear Data Structures* and Trees/Graphs into *Trees & Graphs*. The 20-slot plan:

| # | Diff | Topics (all also tagged DSA) |
|---|---|---|
| 1 | E | Arrays & Hashing |
| 2 | E | Arrays & Hashing, Strings |
| 3 | M | Arrays & Hashing, Two Pointers & SW |
| 4 | E | Strings |
| 5 | M | Strings, Two Pointers & SW |
| 6 | M | Strings, DP |
| 7 | E | Sorting & BS |
| 8 | M | Sorting & BS, Arrays & Hashing |
| 9 | H | Sorting & BS |
| 10 | E | Two Pointers & SW, Sorting & BS |
| 11 | M | Two Pointers & SW |
| 12 | E | Linear DS |
| 13 | M | Linear DS, Strings |
| 14 | M | Linear DS |
| 15 | E | Trees & Graphs |
| 16 | M | Trees & Graphs, Linear DS |
| 17 | M | Trees & Graphs, DP |
| 18 | H | Trees & Graphs |
| 19 | M | DP, Arrays & Hashing |
| 20 | H | DP |

**Totals:**
- Difficulty mix: 7 Easy / 10 Medium / 3 Hard.
- Coverage: Arrays & Hashing 5, Strings 5, and 4 each for the other five topics.
- Every topic has ≥ 1 Medium or Hard.

Most topics sit exactly at the coverage threshold, so archiving is safe (archived challenges keep counting), but publishing a version without a topic, or retagging, can cap that topic. A warning before such a change is planned with evidence (Phase 9); the admin pages don't warn yet.

**Content so far (Phase 6):** three sample challenges, kept outside Git (P6-2, P6-3): one Easy Arrays & Hashing, one Medium Two Pointers & Sliding Window with Arrays & Hashing, one Medium Sorting & Binary Search. The remaining 17 are written before Phase 9.
