# Skill Evidence Engine — Rules v1

The evidence engine turns stored evaluations into a per-skill **evidence status** that can be explained (implemented in Phase 9). It is:

- **Deterministic.** The same stored inputs always give the same output. No randomness, no ML.
- **Fully recalculated.** It is never built up with running counters (ADR-4).
- **Versioned.** Every stored row records the `rulesVersion` that produced it (E10).
- **Traceable.** Every status links to the challenges, submissions and evaluations behind it.

The engine lives in `packages/shared/src/evidence/`: the pure functions `eligibleAssessments` and `computeSkillEvidence` (facts), `deriveStatus` and `requirementsFor` (status), `rules/v1.js`, and the two transactions that mark a student as due and recalculate them.

**Stored facts, derived status.** Only facts are stored. The status is worked out on every read from the facts, the claim and how many challenges are available now, so claiming, publishing, validating and archiving need no recalculation.

## 1. Concepts

| Term | Meaning |
|---|---|
| Claim | Student self-declares a skill (`studentSkills`). Never evidence on its own |
| Eligible assessment | **All** of: the submission is `COMPLETED`; the evaluation is its `evaluationId` and agrees on submission, student, challenge and version; that version has `validatedAt`; the skill is an effective skill of the submission; the skill is not claim-only; if the skill is retired, the submission was made before the retirement. A platform failure stores no evaluation (P8-8), so it never counts |
| Assessed challenge (for skill S) | A challenge with ≥ 1 eligible assessment for S |
| Passed challenge | An assessed challenge with ≥ 1 `ACCEPTED` eligible assessment |
| Unique | Counted per **challenge**, never per submission or version |
| Available (for S) | Challenges that are `PUBLISHED`, whose **current version is validated** and tagged with S (for C++: supports `cpp17`). Archived challenges don't count; passes on them stay |

Every other verdict (`WRONG_ANSWER`, `COMPILATION_ERROR`, `TIME_LIMIT_EXCEEDED`, `RUNTIME_ERROR`, `MEMORY_LIMIT_EXCEEDED`) counts as assessed. Only `ACCEPTED` is a pass (E4). `score` never decides a status.

## 2. Effective skills of a submission

The tags in the submission's snapshot (the version it was sent for) plus the language's skill (`cpp17` → C++, E3). A new version changes nothing for earlier submissions. Difficulty also comes from the snapshot. Retroactive re-tags (E6) are not built (P13-4).

## 3. Stored facts per (student, skill)

`uniqueAssessed`, `uniquePassed`, `passedMediumOrHard`, `byDifficulty {EASY, MEDIUM, HARD} × {assessed, passed}`, `level` (1 assessed · 2 passed · 3 both pass counts met), `lastAssessedAt`, `countsMetAt`, and one contribution per challenge (§5).

## 4. Status rules v1

```js
export const RULES_V1 = {
  version: 'v1',
  demonstrated: { minUniquePassed: 3, minPassedMediumOrHard: 1, minAvailable: 4 },
  staleAfterDays: 365, // E5: a label applied when reading
};
```

| Claimed | Assessed | Passed | Medium/Hard passed | Available | Status |
|---|---|---|---|---|---|
| no | 0 | – | – | any | no entry |
| yes | 0 | – | – | any | `CLAIMED` |
| any | ≥ 1 | 0 | 0 | any | `ASSESSED` |
| any | ≥ 1 | 1–2 | any | any | `PARTIALLY_DEMONSTRATED` |
| any | ≥ 1 | ≥ 3 | 0 | any | `PARTIALLY_DEMONSTRATED` |
| any | ≥ 1 | ≥ 3 | ≥ 1 | < 4 | `PARTIALLY_DEMONSTRATED` |
| any | ≥ 1 | ≥ 3 | ≥ 1 | ≥ 4 | `DEMONSTRATED` |

- **No breadth rule** for C++ or Data Structures & Algorithms (R2): the same three conditions apply to every skill.
- A skill with evidence shows its status whether or not it is claimed (E2). Unclaiming never removes evidence.
- Claim-only skills can only be `CLAIMED`; the UI says "Not yet assessable".
- **Recency (E5).** Status doesn't decay. `stale` is computed when reading.
- **Retired skills.** Only work submitted before the retirement counts, and the availability number is frozen at what it was then. Reactivating removes both limits.
- A status can **drop** when challenges are archived or a new current version is not yet validated.

## 5. Contributions (traceability)

| Field | Selection rule |
|---|---|
| `passed` | any eligible `ACCEPTED` |
| `submissionId`, `evaluationId`, version, difficulty | if passed: the **earliest** accepted submission (`createdAt`, then id); otherwise the highest score, ties to the latest |
| `attempts` | eligible submissions for the challenge |
| `firstPassedAt`, `submittedAt`, `completedAt` | from those records |

There is no status history yet.

## 6. Recalculation

| Trigger | Effect |
|---|---|
| A result is stored | The same transaction marks the student due (`evidenceStates`: `revision` + 1, `dueAt`) |
| A skill is retired or reactivated by seeding | Every student is marked due |
| An administrator or `npm run evidence:rebuild` asks | The named student, or everyone with results, is marked due and moved to the active rules version (audited) |
| Claim, publish, validate, archive | Nothing to recalculate: applied when reading |

**How "everyone" runs (Phase 13).** The command marks them itself. An administrator's request is stored (`evidenceRebuilds`) and the jobs worker marks 100 students per turn, in id order, before recalculating those due. Progress is saved only if no other worker saved it first; a stop or crash repeats a batch, which is harmless. A student who can't be marked is counted as failed and skipped, so ask again. "Completed" means everyone has been **marked**; calculation follows. The rules are unchanged.

The jobs worker looks for due students every `EVIDENCE_INTERVAL_MS`. Per student, **one transaction**: take the state document (the first write), read the completed submissions, evaluations, validated versions and skills, replace that student's rows, record `appliedRevision`. There is no queue and Redis is not involved.

| Hazard | Why it is safe |
|---|---|
| Lost evidence | The mark commits with the evaluation and stays until a recalculation commits |
| Stale worker | The mark is inside the lease-fenced settlement |
| Two workers, or a repeat | The rows are replaced, not added to; one transaction wins the state document; `{studentId, skillId}` is unique |
| A result arriving during a recalculation | Both write the state document, so the student stays due |
| Failure | The transaction aborts; retried after 2 s, doubling to 5 min, never abandoned. Only the error's name and code are kept |
| Account deletion | The loop never creates a state; deletion and recalculation write the same document |
| Rules change | A student keeps their version until an audited recalculation (old rule files stay) |

## 7. Examples (covered by tests)

1. One accepted C++ submission to a Medium challenge tagged DSA and Sorting → C++, DSA and Sorting are each `PARTIALLY_DEMONSTRATED`.
2. Four wrong answers then an accepted one → one assessed, one passed.
3. Three Easy passes → `PARTIALLY_DEMONSTRATED`: no Medium or Hard pass.
4. Three passes including a Medium, with three challenges available → `PARTIALLY_DEMONSTRATED`. A fourth is published and validated → `DEMONSTRATED`, with nothing resubmitted.
5. A submission ending in `INTERNAL_ERROR` changes nothing.
6. A version that was never validated contributes nothing.
7. A claim with no assessment → `CLAIMED`.

## 8. Things evidence never does

- Use ML or AI, or produce proficiency labels such as Expert or Advanced.
- Combine everything into one candidate score, or rank by anything but passes on a chosen skill.
- Let anyone, including an administrator, set a status.
- Expose hidden-test details.
- Claim proctored integrity (E9): every evidence view says the work is not proctored.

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

Most topics sit exactly at the threshold, and archived challenges don't count (§1), so archiving one lowers that topic below it; the admin page warns before archiving. Publishing a version without a topic can do the same, with no warning yet.

**Content so far (Phase 6):** three sample challenges, kept outside Git (P6-2, P6-3): one Easy Arrays & Hashing, one Medium Two Pointers & Sliding Window with Arrays & Hashing, one Medium Sorting & Binary Search. The remaining 17 are still to be written: until a skill has 4 published, validated challenges, nobody can show Demonstrated for it.
