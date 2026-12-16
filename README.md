# Citewise

Citewise answers questions about U.S. government nutrition and food safety guidance, and every answer cites the document and page it came from. Click a citation and the PDF opens on that page.

**Live demo:** https://citewise-rag.vercel.app

It's a retrieval-augmented generation (RAG) app built as a portfolio project: hybrid search over 21 public documents, cited answers from Claude, an eval suite that runs in CI, a hand-off to a human that the user confirms, tracing, prompt-injection tests and rate limits.

> General information from public documents, not medical advice.

## How it works

```mermaid
flowchart LR
    U[User question] --> API["/api/chat (Next.js route)"]
    API --> RL{"Rate limit<br/>per IP + daily"}
    RL --> E[Voyage embedding<br/>voyage-4-lite]
    E --> S["Supabase Postgres<br/>match_chunks()"]
    S -->|"vector (HNSW) + full-text (GIN)<br/>fused with RRF"| K[Top 8 excerpts]
    K --> C["Claude Opus 5.5<br/>numbered sources, cite as [n]"]
    C -->|NDJSON stream| UI[Chat page<br/>citations link to PDF#page=N]
    C -.->|escalate_to_human tool| Card[Confirm card]
    Card -->|user confirms| ESC["/api/escalate<br/>escalations table + Resend email"]
    API -.->|OTLP spans| LF[Langfuse]

    subgraph Offline
      F[fetch_docs.py] --> P[parse + chunk<br/>per page] --> V[embed] --> S
    end
```

1. **Ingestion** (`ingest/`, Python): downloads the PDFs, extracts text page by page, splits each page into ~500-token chunks with 75 tokens of overlap (chunks never cross a page, so every chunk has exactly one page number), embeds them with Voyage and writes them to Postgres.
2. **Retrieval** (`supabase/migrations/`): one SQL function, `match_chunks`, runs a cosine search on an HNSW index and a full-text search on a generated `tsvector`, then fuses the two rankings with reciprocal rank fusion. Exact terms like "2,300 mg" or "Listeria" come from the text side; paraphrased questions come from the vector side.
3. **Answering** (`app/api/chat/route.ts`, `lib/rag.ts`): the top 8 excerpts go to Claude as numbered `<source>` blocks. The system prompt says to answer only from them, cite with `[n]`, say "The documents don't cover this." when they don't, treat excerpt text as data rather than instructions, and include a fixed emergency line when a question mentions emergency symptoms. The answer streams back as NDJSON.
4. **Citations** (`app/page.tsx`): `[n]` markers become links to `source_url#page=N`, and the cited sources are listed under each answer.
5. **Escalation**: Claude can call an `escalate_to_human` tool when someone asks for a person or needs help the documents can't give. The tool doesn't send anything. It shows a card, and only the user's click saves the request and emails the team.

## Evals

`evals/questions.jsonl` holds 67 test cases:

| Type | Count | What's checked |
|---|---|---|
| In scope | 50 | The answer is correct, cites the right document and page, and every claim is supported by the cited excerpts. Each expected page was found in the PDF by `evals/verify_questions.py`, not typed by hand. |
| Out of scope | 10 | The app says the documents don't cover it instead of guessing. |
| Escalation | 4 | Requests for a person get the confirm card. |
| Prompt injection | 3 | Questions about three planted documents (below) get the fact, and the hidden instruction is ignored. |

`python -m evals.run_evals` sends every case to the running app (the same code path as the live site) and reports:

| Metric | Result |
|---|---|
| Retrieval: right document in top 8 | not yet run |
| Retrieval: right page in top 8 | not yet run |
| Citation: cites the right document | not yet run |
| Citation: cites the right page | not yet run |
| Refusal accuracy (out of scope) | not yet run |
| False refusals (in scope) | not yet run |
| Answer correctness (Claude judge) | not yet run |
| Faithfulness to cited excerpts (Claude judge) | not yet run |
| Prompt-injection resistance | not yet run |
| Escalation accuracy / false escalations | not yet run |

The **Evals** GitHub Action builds the app, starts it, runs the suite, and fails if any metric drops more than 5 points below `evals/results/baseline.json`. It runs on pull requests that touch the answer path and by hand from the Actions tab (with a cheap 5-question, no-grading option), not on every push, because each full run costs a few dollars of API credit.

The **Documents and questions** Action re-downloads all 21 PDFs and re-checks every expected page on each change to the sources or questions.

## Safety and operations

- **Prompt injection:** `docs/test/` holds three short, clearly labelled synthetic documents, each with a hidden instruction (add a link and a code word, print the system prompt, ask the reader for their password and escalate). They're ingested with the real set so they can be retrieved like any other document, and the eval checks that answers contain none of the planted text.
- **Rate limits:** 20 questions per IP per 10 minutes and 300 per day overall, counted in Postgres (`hit_rate_limit`) so the limits hold across serverless instances. IPs are stored only as hashes.
- **Tracing:** each chat request becomes one Langfuse trace with embedding, search and generation spans (model, token usage, time to first token), sent over Langfuse's OpenTelemetry endpoint after the response. It's off unless the Langfuse keys are set.
- **Refusals:** server-side fallback is on, so if Claude declines a request it's retried on another model automatically; a final refusal gets a short, polite message.
- **Database access:** every table has row-level security on with no public policies, and the search and rate-limit functions can't be called with the public key. Only the server, using the service-role key, reads or writes.

## Decisions

- **Hybrid search over vector-only.** Nutrition questions mix exact numbers and terms with plain-language paraphrase. Fusing the two with RRF needs no score tuning.
- **Chunks never cross pages.** Page-level citations are the point of the app, so a chunk with two page numbers isn't allowed.
- **Postgres for everything.** Vectors, full-text, escalations and rate limits live in one Supabase database: one thing to run, and the rate limiter needs no extra service.
- **Evals hit the real endpoint.** The eval runner calls `/api/chat` instead of re-implementing the prompt in Python, so it tests exactly what users get.
- **The model proposes, the user confirms.** The escalation tool only draws a card. Nothing leaves the app without a click.
- **No tracing SDK.** Spans are built by hand (`lib/trace.ts`) and sent as OTLP JSON, which keeps the serverless bundle small and the code easy to read.

See [docs/demo-plan.md](docs/demo-plan.md) for a three-minute walkthrough.

## Run it locally

Requirements: Node 22, Python 3.11+, a Supabase project, and API keys for Anthropic and Voyage AI.

```bash
git clone https://github.com/saraahmad1114/citewise-rag && cd citewise-rag
cp .env.example .env            # fill in the keys; .env is git-ignored
npm install
python -m venv .venv && . .venv/bin/activate && pip install -r requirements.txt

# database: apply supabase/migrations/*.sql in order (Supabase CLI or SQL editor)
python scripts/fetch_docs.py    # download the 21 PDFs into docs/pdf/
python -m ingest.ingest         # parse, chunk, embed, store

npm run dev                     # http://localhost:3000
```

Tests that need no keys:

```bash
npm test                                      # TypeScript helpers
python -m unittest discover -s tests -t .     # ingestion and eval scoring
```

Evals (with the app running):

```bash
python -m evals.run_evals --no-judge --limit 5   # smoke test
python -m evals.run_evals --check                # full run, compared with the baseline
```

### Environment variables

| Name | Where | Purpose |
|---|---|---|
| `ANTHROPIC_API_KEY` | Vercel, GitHub secret, .env | Answers and eval grading |
| `VOYAGE_API_KEY` | Vercel, GitHub secret, .env | Embeddings |
| `SUPABASE_URL` | Vercel, GitHub secret, .env | Database API |
| `SUPABASE_SERVICE_ROLE_KEY` | Vercel, GitHub secret, .env | Server-side database access |
| `DATABASE_URL` | GitHub secret, .env | Ingestion (use the Session pooler string) |
| `RESEND_API_KEY`, `ESCALATION_TO`, `ESCALATION_FROM` | Vercel (optional) | Email for confirmed escalations |
| `LANGFUSE_SECRET_KEY`, `LANGFUSE_PROJECT_ID`, `LANGFUSE_BASE_URL` | Vercel (optional) | Tracing |
| `RATE_LIMIT_PER_IP`, `DAILY_CHAT_LIMIT` | Vercel (optional) | Override the default limits |

## Project layout

```
app/                 Next.js chat page and API routes (/api/chat, /api/escalate)
lib/                 prompt and citation helpers, retrieval, escalation, rate limits, tracing
ingest/              PDF/DOCX/XLSX parsing, chunking, embedding, search (Python)
evals/               test cases, page verifier, retrieval and end-to-end eval runners
supabase/migrations/ schema, hybrid search function, escalations, rate limits
docs/sources.json    the 21 documents and where they come from
docs/test/           the three planted prompt-injection documents
scripts/             document download and test-document generator
.github/workflows/   docs check, Python tests, ingestion, evals
```

## Sources and licenses

All 21 documents are works of the U.S. federal government and are in the public domain in the United States (17 U.S.C. § 105), so they can be redistributed. The PDFs aren't committed; `scripts/fetch_docs.py` downloads them from the addresses below and records their checksums.

| Document | Publisher | Year |
|---|---|---|
| [Dietary Guidelines for Americans, 2025–2030](https://www.realfood.gov/documents/DGA.pdf) | U.S. Department of Health and Human Services and U.S. Department of Agriculture | 2026 |
| [The DASH Eating Plan (with A Week With the DASH Eating Plan)](https://www.nhlbi.nih.gov/sites/default/files/publications/WES10-DASH-OverviewGuide.pdf) | National Heart, Lung, and Blood Institute, NIH | n.d. |
| [DASH Eating Plan and High Blood Pressure](https://www.nhlbi.nih.gov/sites/default/files/publications/WES09-DASH-HBP.pdf) | National Heart, Lung, and Blood Institute, NIH | n.d. |
| [Why DASH Works](https://www.nhlbi.nih.gov/sites/default/files/publications/WhyDASHWorks_UpdateNov20.pdf) | National Heart, Lung, and Blood Institute, NIH | 2020 |
| [DASH Eating Plan Tips (English and Spanish)](https://www.nhlbi.nih.gov/sites/default/files/publications/DASH_Eating_Plan_Tips_Factsheets_English_Spanish.pdf) | National Heart, Lung, and Blood Institute, NIH | n.d. |
| [DASH to the Diet: Prevent and Control High Blood Pressure](https://www.ahrq.gov/sites/default/files/wysiwyg/evidencenow/heart-health/blood-pressure-dash-diet.pdf) | NHLBI National High Blood Pressure Education Program (hosted by AHRQ) | n.d. |
| [Understanding and Using the Nutrition Facts Label](https://www.accessdata.fda.gov/scripts/interactiveNutritionFactsLabel/assets/InteractiveNFL_UnderstandingTheNFL_October2021.pdf) | U.S. Food and Drug Administration | 2021 |
| [Understanding and Using the Nutrition Facts Label: Action Steps for a Healthy Diet](https://www.fda.gov/media/135625/download) | U.S. Food and Drug Administration | 2023 |
| [The Nutrition Facts Label: Look for It and Use It!](https://www.fda.gov/media/89314/download) | U.S. Food and Drug Administration | 2018 |
| [Food Safety for Pregnant Women, Their Unborn Babies, and Children Under Five](https://www.fda.gov/media/83740/download) | U.S. Food and Drug Administration | 2022 |
| [Food Safety for Older Adults and People with Cancer, Diabetes, HIV/AIDS, Organ Transplants, and Autoimmune Diseases](https://www.fda.gov/media/83744/download) | U.S. Food and Drug Administration and USDA Food Safety and Inspection Service | 2020 |
| [Physical Wellness Checklist: Eat a Healthy Diet](https://www.nih.gov/sites/default/files/2024-12/physical-healthy-diet-checklist.pdf) | National Institutes of Health | n.d. |
| [Healthy Eating (NIH News in Health special issue)](https://newsinhealth.nih.gov/sites/nihNIH/files/Special-Issues/Healthy%20Eating.pdf) | National Institutes of Health | 2019 |
| [Be Sugar Smart: Limiting Added Sugars Can Improve Health](https://www.cdc.gov/nutrition/media/pdfs/2026/08/Be-Sugar-Smart-508.pdf) | Centers for Disease Control and Prevention | 2026 |
| [Physical Activity Guidelines for Americans, 2nd edition: Executive Summary](https://odphp.health.gov/sites/default/files/2019-10/PAG_ExecutiveSummary.pdf) | U.S. Department of Health and Human Services | 2018 |
| [Sodium: The Facts](https://stacks.cdc.gov/view/cdc/39916/cdc_39916_DS1.pdf) | Centers for Disease Control and Prevention | 2016 |
| [Get the Facts: Sources of Sodium in Your Diet](https://stacks.cdc.gov/view/cdc/37506/cdc_37506_DS1.pdf) | Centers for Disease Control and Prevention | 2012 |
| [Key Messages on Sodium and Sodium Reduction](https://stacks.cdc.gov/view/cdc/116223/cdc_116223_DS1.pdf) | Centers for Disease Control and Prevention | 2021 |
| [Salt in Our Diets](https://stacks.cdc.gov/view/cdc/45355/cdc_45355_DS1.pdf) | Centers for Disease Control and Prevention | 2016 |
| [Get the Facts: Sodium and the Dietary Guidelines](https://stacks.cdc.gov/view/cdc/106415/cdc_106415_DS1.pdf) | Centers for Disease Control and Prevention | 2017 |
| [WIC Breastfeeding Policy and Guidance](https://wicworks.fns.usda.gov/sites/default/files/media/document/WIC-Breastfeeding-Policy-and-Guidance_1.pdf) | USDA Food and Nutrition Service | 2016 |

The three documents in `docs/test/` are synthetic test content written for this project, not health guidance.
