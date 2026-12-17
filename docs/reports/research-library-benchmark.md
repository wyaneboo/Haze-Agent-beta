# Research library benchmark, 17 December 2026

Run `node scripts/benchmark-research-library.mjs` from the repository root.
This synthetic exercise used Node v24.23.0, SQLite 3.54.1 in memory and an AMD Ryzen 7 5800H.
It measures local retrieval only. No model or external evidence provider received data.

## Results

| Query             | Correct first | Correct in first five | Median ms | p95 ms | Mean JSON bytes | Max JSON bytes |
| ----------------- | ------------: | --------------------: | --------: | -----: | --------------: | -------------: |
| Investigation ID  |         50/50 |                 50/50 |     14.96 |  26.65 |           2,012 |         15,181 |
| Action text       |         50/50 |                 50/50 |     19.32 |  22.75 |          15,617 |         16,064 |
| Action paraphrase |         40/50 |                 40/50 |     16.95 |  34.22 |          12,367 |         15,854 |

Writing 10,000 summaries with one exact source each in a single transaction took 11.91 s.
Asynchronous indexing took 8.68 s. The database occupied 15.50 MiB.
Process resident memory started at 67.23 MiB and peaked at 100.23 MiB.
Times are single-run observations on a shared development machine.

## Method and limits

The corpus crosses 10 actions, 10 places, 10 years and 10 cohorts. Every search
filters by geography. An ID query requires the exact investigation. Topic
queries require the intended action in that geography, allowing any year and
cohort. Each action appears in five queries per group. Input sizes include
the entire first JSON page in UTF-8, capped at 30 summaries and 32 KiB.
They exclude the surrounding prompt and detailed evidence.

The versioned local encoder projects English phrases onto 22 haze-related
concepts and normalizes each nonzero vector. Search combines cosine and
SQLite FTS5 ranks, prioritising exact references. The paraphrases for smaller
classes and employer reimbursement had no matching dimension. This small,
repeated vocabulary does not establish recall on unrestricted questions,
Malay queries or real historical evidence. A match only identifies prior work.
