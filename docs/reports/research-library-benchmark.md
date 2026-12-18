# Research library benchmark

Run `node scripts/benchmark-research-library.mjs` from the repository root.

## Record filters, 18 December 2026

Run `node scripts/benchmark-research-library.mjs --compare-kind`. The benchmark writes and indexes 10,000 synthetic actions once, then runs 150 queries in each mode. All 300 queries put the expected ID or topic first. Each query includes a location. The action filter tests the cost of checking the kind when every record is eligible. Separate workflow tests cover mixed kinds, multiple actions in an investigation and withdrawn versions.

| Query             | Grouped median ms | Grouped p95 ms | Actions median ms | Actions p95 ms | Max JSON bytes |
| ----------------- | ----------------: | -------------: | ----------------: | -------------: | -------------: |
| Investigation ID  |             16.06 |          18.54 |             23.40 |          32.53 |         15,181 |
| Action text       |             22.34 |          30.43 |             28.77 |          38.31 |         16,094 |
| Action paraphrase |             18.82 |          35.58 |             22.21 |          30.11 |         15,884 |

Node 24.22.1 with SQLite 3.53.4 took 6.20 seconds to write and 8.00 seconds to index. The database used 17.92 MiB. Peak process memory was 108.64 MiB. Timings include local search only. The vocabulary and populations repeat, so results on unfamiliar interventions may vary.

## Earlier run, 18 December 2026

With `haze-concepts-v2`, all 150 queries returned the expected entry or topic in first place. The [benchmark](../../scripts/benchmark-research-library.mjs) used Node 24.22.1, SQLite 3.53.4 and 10,000 synthetic summaries. Writing took 6.10 seconds and indexing took 7.90 seconds. The database used 17.92 MiB. Process memory rose from 58.41 MiB to a peak of 96.26 MiB.

| Query             | Correct first | In first five | Median ms | p95 ms | Mean JSON bytes | Max JSON bytes |
| ----------------- | ------------: | ------------: | --------: | -----: | --------------: | -------------: |
| Investigation ID  |         50/50 |         50/50 |     15.39 |  17.83 |           2,012 |         15,181 |
| Action text       |         50/50 |         50/50 |     19.42 |  23.67 |          15,689 |         16,094 |
| Action paraphrase |         50/50 |         50/50 |     18.23 |  23.29 |          15,479 |         15,884 |

The five queries for each of ten action types share vocabulary. A correct result for all 50 paraphrases on this known set gives limited information about recall for unseen topics or languages.

### Earlier run on the original encoder

The local SQLite library indexed 10,000 synthetic summaries on Node 24.22.1 and SQLite 3.53.4. Writing took 11.05 seconds and indexing took 7.02 seconds. The database used 17.13 MiB. Process memory grew from 68.62 MiB to a peak of 102.83 MiB. Other tests shared the machine. These timings measure local retrieval only.

| Query             | Correct first | In first five | Median ms | p95 ms | Mean JSON bytes | Max JSON bytes |
| ----------------- | ------------: | ------------: | --------: | -----: | --------------: | -------------: |
| Investigation ID  |         50/50 |         50/50 |     16.40 |  19.14 |           2,012 |         15,181 |
| Action text       |         50/50 |         50/50 |     19.78 |  23.77 |          15,617 |         16,064 |
| Action paraphrase |         40/50 |         40/50 |     19.24 |  23.18 |          12,367 |         15,854 |

The ten paraphrase misses concern class size and reimbursement. Opening more results within the first five did not recover them. A match still requires separate evidence checks before reuse.

## 17 December 2026 after adding expiry checks to retrieval

Using pinned Node 24.22.1 and SQLite 3.53.4 on the same machine, the in-memory test wrote 10,000 synthetic entries in 15.85 s and indexed them in 12.49 s. The database occupied 17.13 MiB. Resident memory rose from 68.36 MiB to a peak of 102.55 MiB. Other verification tasks shared the machine during this run.

| Query             | Correct first | In first five | Median ms | p95 ms | Mean JSON bytes | Max JSON bytes |
| ----------------- | ------------: | ------------: | --------: | -----: | --------------: | -------------: |
| Investigation ID  |         50/50 |         50/50 |     25.20 |  36.79 |           2,012 |         15,181 |
| Action text       |         50/50 |         50/50 |     34.00 |  42.00 |          15,617 |         16,064 |
| Action paraphrase |         40/50 |         40/50 |     32.28 |  40.71 |          12,367 |         15,854 |

## Earlier benchmark

This synthetic exercise used Node v24.23.0, SQLite 3.54.1 in memory and an AMD Ryzen 7 5800H.
It measures local retrieval only. No model or external evidence provider received data.

### Results

| Query             | Correct first | Correct in first five | Median ms | p95 ms | Mean JSON bytes | Max JSON bytes |
| ----------------- | ------------: | --------------------: | --------: | -----: | --------------: | -------------: |
| Investigation ID  |         50/50 |                 50/50 |     16.34 |  22.76 |           2,012 |         15,181 |
| Action text       |         50/50 |                 50/50 |     32.45 |  47.94 |          15,617 |         16,064 |
| Action paraphrase |         40/50 |                 40/50 |     41.22 |  58.59 |          12,367 |         15,854 |

Writing 10,000 summaries with one exact source each in a single transaction took 17.38 s.
Asynchronous indexing took 9.51 s. The database occupied 17.13 MiB.
Process resident memory started at 71.67 MiB and peaked at 100.19 MiB.
Times are single-run observations on a shared development machine.

## Method and limits

The corpus crosses 10 actions, 10 places, 10 years and 10 cohorts. Every search
filters by geography. An ID query requires the exact investigation. Topic
queries require the intended action in that geography, allowing any year and
cohort. Each action appears in five queries per group. Input sizes include
the entire first JSON page in UTF-8, capped at 30 summaries and 32 KiB.
They exclude the surrounding prompt and detailed evidence.

The versioned local encoder matches English and Malay phrases to a fixed
vocabulary, then normalises each nonzero vector. Search combines cosine and
SQLite FTS5 ranks, prioritising exact references. The first version missed
smaller classes and employer reimbursement. The updated encoder distinguishes
changes in class size and the recipient of a reimbursement. Tests cover rebuilding
an older index and withdrawing obsolete entries. A match identifies prior work.
Each new calculation still needs current evidence and appropriate review.
