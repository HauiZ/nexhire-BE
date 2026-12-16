# Matching Service API Docs

## Internal candidate preparation (2026-11-09)

`POST /api/v1/internal/candidate-preparation` requires internal service token, not public gateway exposure. Body: job(JobMatchingSnapshot public fields only),candidate_id(UUID),candidate_cv_id(UUID),parsed_resume(existing normalized payload). Candidate-service must enforce ownership/public visibility and parse/document binding before calling; this internal API does not itself establish end-user ownership. Does not read HR plans, persist matching/application data or call a provider.

Returns success/data private candidate-preparation-v1 (see candidate-service docs). Requires configured pinned local M1 and dev/test mode;503if unavailable,422if input/query/workload bounds invalid. Same source-quote validation as M1 evidence runtime, but no scores/fit/support judgments exposed. Max 32 queries, 256 normalized query tokens, 100000 serialized public-JD characters, 150000 serialized CV characters and 100 records per parsed section. One preparation inference per process; concurrent requests receive 503 rather than an unbounded queue. Model runtime evidence bounds also apply. No lexical fallback or automatic long-window handling.

## Internal source/query plan v2 preparation (2026-11-05)

Separate from existing `/internal/jd-plans/draft|inspect|validate` v1 endpoints:

- `POST /api/v1/internal/jd-plans/v2/draft`: `{job: JobMatchingSnapshot, revision: integer>=1}`.
- `POST /api/v1/internal/jd-plans/v2/validate`: `{job: JobMatchingSnapshot, plan: JobQueryPlan}`.

- `POST /api/v1/internal/jd-plans/v2/inspect`: `{job: JobMatchingSnapshot, plan?: JobQueryPlan|null}`; returns UNPREPARED/STALE without mutating the document.

Both draft/validate and inspect require `x-internal-service-token`; not public gateway routes. They are model-free preparation/validation APIs, not persistence, recruiter authorization, or retrieval endpoints. The trusted job-service must establish company ownership and HR identity before supplying an approval. Do not expose them directly to browsers.

Success envelope `success/data`: `status` UNPREPARED/DRAFT/STALE/HR_CONFIRMED/ASSISTANT_REVIEWED, `current_job_snapshot_sha256`, `content_sha256`, `plan`, `runtime_compatible:true`, `candidate_support_verified:false`. A matching authenticated_hr approval yields HR_CONFIRMED; other approval origins do not establish HR confirmation. Invalid/stale/empty/over-budget plans return422; invalid service token403.

`plan.schema_version="jd-source-query-v2"`, `job_id`, `job_snapshot_sha256`, `revision`, `sources` (1–256), `approval` (null or existing approval shape). Each source has `source_id` (v2 namespace), `source_field` skills/requirements/description/benefits, `original_text`, immutable `suggested_role` heading/query/review, strict boolean `selected`, and `components` (0–8). Unselected sources have no components; selected sources have at least one. Components use existing id/query/source_quote/importance fields; v2 requires query=source_quote and an exact single-block substring of original_text. Total selected components1–64. All sources/roles/order must match deterministic extraction. HR may override selection without changing provenance; approval binds the complete source/selection document and snapshot. No implicit migration of v1 IDs or approvals.

Skills and requirements supply the primary draft queries. New v2 drafts can also select source-exact description clauses under explicit required headings or clauses stating that candidates or applicants must be licensed. These additions receive core importance, skip duplicate selected text, and stay within the 64-query limit. Long or multi-sentence description blocks and recognized application/contact sections stay available for HR review without automatic selection. Description remains the fallback when skills and requirements have no selected queries. Benefits stay visible without automatic selection. Stored plan validation and the no-plan M1 path retain their existing behavior. Known headings/colon prefixes are retained and not selected. No encoder inference or automatic sentence splitting occurs. V2 responses include `query_budget:{status:READY|TOO_LONG|UNAVAILABLE|NOT_APPLICABLE,limit:256,issues:[{source_id,component_id,tokens,code:QUERY_TOKEN_LIMIT_EXCEEDED}]}`. Counts use the manifest/hash-verified local tokenizer and runtime text normalization, with special tokens and no truncation; no download/fallback. Draft/unapproved validation remains saveable when TOO_LONG/UNAVAILABLE; approved validation rejects a non-READY budget. Missing tokenizer is explicit UNAVAILABLE, not an estimated token count. Budget metadata is outside the signed plan and does not change its content hash. A5000-character bound is not a token-fit guarantee. The separate Python retrieval entry point rejects queries above256 pinned-model tokens before inference and requires HR confirmation. Opt-in v2 plans are loaded through trusted job-service context; the local-M1 adapter retrieves only selected components, and stored HR review verifies source/approval binding and projects the selected queries. Existing v1 remains default. Node-to-Python HTTP tests use in-memory storage, not PostgreSQL; Python adapter/archive tests and a pinned-model synthetic smoke are not full live worker/UI acceptance.

## AI2 feature compatibility diagnostics (2026-11-11)

Stored individual AI2 demo reads return `UNAVAILABLE`, null score and reason
`SOURCE_QUERY_V2_FEATURES_NOT_SUPPORTED` when the assessment contains a v2
source/query plan. The frozen artifact accepts whole-source v1 aggregates only;
no query reinterpretation, fallback or model call is performed for v2 inputs.
Recruiter projection forwards only this code and
`STORED_INPUT_OR_ASSESSMENT_INCOMPATIBLE`; arbitrary downstream reason text is
not forwarded. Pool reads retain the all-or-none `RESULTS_NOT_READY` behavior.
No quality gate or default activation changes.

## Experimental AI2 read contracts (2026-11-02)

The backend `.env.example` selects AI1/M1 and AI2 for local development. Apply
the values to the environment used to start the backend. For `npm run
start:local`, the values come from `.env.local`. The Vite development UI uses
the AI2 status returned by the backend.
Install `apps/matching-service/requirements-ai2-demo.txt` in the Matching venv
and provide the pinned model files before enabling AI2.

Default-off development/test demo: `MATCHING_AI2_DEMO_ENABLED=false`; opt-in
requires an explicit `MATCHING_AI2_DEMO_ARTIFACT_PATH` and the separately supplied
hash-pinned artifact. Weights/datasets are not included in Git. Production is not
approved. Disabled mode does not load the optional model.

Explicit local inspection can additionally set `MATCHING_AI2_DEMO_ORDER_ENABLED=true`.
Only development/test may expose an otherwise compatible READY order with
`evaluationMode: LOCAL_DEMO_ONLY` and `contentQualityValidated: false`; application
projection preserves these markers. This user-authorized inspection mode does not
approve quality or change persisted operational ordering/decisions. The dev-only FE
may explicitly apply this order to its displayed table and restore normal ordering;
this is local presentation, not a saved priority or hiring action. Default-off
and production behavior still withhold unvalidated ranks. Ownership, snapshot,
artifact and pool checks are never skipped.

Internal-service-protected matching reads:

- `GET /api/v1/matching/applications/:applicationId/latest-ai2-demo`: latest stored
  result only; 404 if absent, 503 on unavailable optional scoring. Envelope
  `success/data`, schema `ai2-demo-score-v1`, status DISABLED/UNAVAILABLE/READY.
  Non-READY score is null. READY finite scores are relative, not fit percentages;
  model/snapshot hashes/reference date bind the observation. No automatic reject,
  hiring decision or verified model attribution.
- `GET /api/v1/matching/jobs/:jobId/ai2-demo-pool?applicationIds=...`: 1–50 unique
  UUIDs; all results must bind the requested application/job, same compatible
  model/date/snapshot and current job. Pool reads recompute scores using a single
  UTC assessment date for the request and the `FROZEN_SNAPSHOT_CHRONOLOGY_V1`
  policy: each immutable CV's chronology remains capped at its saved
  `scoreReferenceDate`, so an old Present record never accrues unobserved months.
  Individual score reads retain their original historical referenceDate. Different
  observation dates alone no longer block a pool; different JD/model bindings still
  do. No stored results or CVs are rewritten. Partial/incompatible pools return no items.
  The current content-quality gate converts otherwise READY pools to UNAVAILABLE
  with reason `CONTENT_QUALITY_NOT_VALIDATED`, empty items and comparedCount=0.

Recruiter reads go through Application Service. The routes are
`GET /api/v1/recruiter/applications/:id/ranking-score` for an individual score
and `GET /api/v1/recruiter/jobs/:jobId/application-rankings` for the review order.
Application Service checks role and company ownership before reading ranking data.
The job route selects all active `SUBMITTED` and `OFFERED` applications for the
job. It requires 2–50 active applications to request an order. Application Service
validates the response identities and metadata. Reads leave application state and
hiring decisions unchanged.

HR-review reason codes additionally expose source-content warnings; literal tool
mentions and negation cues remain unverified observations, not support labels.


## HR display deduplication (2026-10-26)

Evidence-quality diagnostic `AI1_CLOSEOUT_013` found a separate limitation:
faithful citations can still be weak or wrong-task evidence. In four designed
synthetic CVs, bare tool queries confused SQL/NoSQL and AWS/Azure; a course-only
Azure self-tag scored100 while its limiting context fell outside Top3. The
existing negation cue did not flag the explicit denial forms in those fixtures.
One controlled task-rich query comparison recovered more work/course/denial
context but did not establish competence or solve cross-tool confusion. No
production query policy, weights, thresholds, dataset or API schema changed.
See [current AI1 acceptance](../training/ai1/AI1_ACCEPTANCE.md) and its single
synthetic paired receipt; this is not a representative accuracy estimate.

The FE may omit a redundant whole-component section when its text, single-item
logic, evidence (including raw scores/provenance), suggestions, retrieval state
and reason codes match the parent requirement. Its importance and technical ID
remain available. Other components retain their distinct metadata and warnings;
an identical evidence array references the parent passages instead of repeating
the same quote controls. Different evidence remains accessible. Single-component
logic does not display a redundant AND/OR explanation. Default relevance values
are rounded to one decimal; raw values remain in technical details. This is a
presentation rule: the HR-review API payload, stored results, source text and
model scoring are unchanged. UI regression evidence is synthetic and separate
from the authenticated local E2E described below.

## Authenticated Local E2E Verification (2026-10-26)

Playwright with a manually authenticated HR session exercised the real local
UI/gateway/services using one existing JD and its already-submitted CV. The
unchanged draft plan was confirmed once, then one matching request completed
with M1 `ai1-shadow:ranking-retention:871aeef8a305`. The new result/request IDs
correlated; the HR review used the confirmed plan's content hash and contained
10 requirements and 10 components. The JD remained PUBLISHED and the application
remained SUBMITTED/PARSED. Read-only backend checks found no new parse request
after this matching request. Backend processing took approximately 34.2 seconds;
this is not measured browser completion latency.

Actual UI checks covered requirement/source selection, keyboard selection,
human-readable source labels and displayed quote equality with the API in memory.
Aggregate scores, baseline diagnostics and hiring decisions remained null. No
CV text, credentials, screenshots, browser auth state or HAR/trace was exported.
No product implementation or dependency files changed for this verification;
Playwright tooling was isolated outside the repositories.

This is one successful integration case, not general model-quality or production
acceptance. The plan contained single whole-requirement components, so complex
AND/OR and joint-context semantics were not tested. Exact transient UI completion
wording/timing and broker consumer acknowledgement were not separately verified.

The subsequent `LIVE_E2E_012` check on 2026-10-26 verified the current compact
criteria table/modal and evidence deduplication using fresh HR authentication on
the original test tab. Exactly one new UI matching request completed; automatic
status polling and the refreshed HR review correlated to its new result. Local
AND/OR preview, blank-row blocking and Cancel/discard were exercised without
saving criteria. Parse counts and the confirmed plan remained unchanged. Backend
processing was 1.702s; exact UI transition latency was not measured. This remains
one existing-JD/CV case, not a committed complex-criteria or general quality test.

`AI1_CLOSEOUT_013` subsequently exercised the actual `MatchingService.process()`
with that separate HR-confirmed complex test plan and a synthetic parsed resume,
then again after the test JD became STALE. The current pinned M1 and real
job-service HTTP/DB were used. Confirmed components/groups were retained; stale
components were not reused. Both transactions always rolled back, with no
publisher/shared queue request or durable matching rows. This is service
integration, distinct from the authenticated UI matching E2E above; it avoids
events for nonexistent synthetic applications. Citation fidelity/contract success
must not be reported as passing the separate evidence-quality findings.

## Evidence-only runtime (2026-10-25, baseline-removal-005)

Runtime baseline scoring has been retired. Both `latest-result` and
`matching.completed` return `scoringStatus: "NOT_AVAILABLE"`, `totalScore: null`
and `matchLevel: null`, including reads/publication of archived numeric results.
No trained AI2 is available. No cosine, zero, heuristic score or fit recommendation
substitutes for it. Execution `SUCCEEDED` means processing completed, not a fit decision.

New successful and failed rows store NULL in all eight score columns. Explanations
retain AI1 assessment, typed input snapshots, hashes, origin and reference date;
legacy decisions/recommendations/priorities, requirement scoring and ranking features
are excluded from runtime outputs. Events continue to exclude full input snapshots.
`latest-hr-review?includeBaselineDiagnostics=true` still returns `baselineDiagnostics: null`.
Historical rows and offline comparison artifacts are preserved without updates.

Before deploying/restarting the worker, the BE migration owner must apply
`apps/matching-service/migrations/003_evidence_only_runtime.sql` to the intended
matching database. It is transactional, guarded, rerunnable DDL dropping NOT NULL
and score defaults, with a five-second lock timeout and no historical UPDATE.
Local status (2026-10-25): BE applied **only SQL003**, twice, to the local matching
database. BE self-check confirmed all eight score columns nullable with no defaults
and the full-row hash unchanged for all ten historical rows. Evidence:
`logs/baseline-005/sql003-applied.json` (original path; completed evidence was moved
to the cleanup-006 archive, see [test/archive guide](../apps/matching-service/tests/README.md)).
Independent Tester read-only verification
confirmed local nullability/defaults and unchanged historical-row digest. A separate
disposable PostgreSQL/HTTP test verified idempotence and new null-score persistence.
This local result does not establish migration status in other environments.
Migration 001/002 prerequisites must already exist; the script fails if the table
or an expected column is missing. The existing `matching:migrate` command was not
executed for this verification: it also replays SQL002's conditional UPDATE.
Consumers must support unavailable scoring and nullable aggregate fields before rollout. Earlier integration
receipts below describe their original revisions, not validation of this revision.

AI1 receives normalized typed snapshots independently of legacy scorers. Disabled
AI1 returns `DISABLED`, HR `NOT_PERFORMED`, and loads no model; unavailable AI1
returns `UNAVAILABLE`. Neither invokes pretrained/lexical scoring, fixture sidecars,
or verifier fallback. Current local M1 remains restricted to development/test;
missing/bad manifest pins do not trigger queue retry or fabricate evidence.


## Optional In-Process AI1 Evidence Backend (2026-10-24)

The existing request/worker/result flow can now attach `ai1-evidence-v1` via
`MATCHING_AI1_BACKEND=local_m1` plus a pinned local manifest path/SHA. Default is
disabled; current shadow-only checkpoints run only in development/test. There
is no new public model endpoint, external CV transport or verifier dependency.
The evidence-only revision now requires migration 003 described above. The existing latest-hr-review route projects the new
assessment separately from legacy scores and exposes unverified retrieval only.
See [the current contract](matching-data-contract.md#independent-ai1-backend-in-the-main-worker-2026-10-24)
for configuration, rollback, failure handling and the ten-request worker test.
Earlier shadow integration notes below remain historical; the new adapter is
application code, but production rollout/full AI1 acceptance are still pending.

### Optional source-bound display span

For a standalone REST skill label, M1 recognizes REST API and REST endpoints
as explicit mentions. If none of the three returned passages mention either
form, the third slot can show the highest-scoring source passage that does.
The passage retains its actual cosine score. The leading semantic score and
retrieval status used by AI2 stay the same. Work requirements still require
context, and negation warnings remain active.

`ai1-evidence-v1` evidence and the existing `hr-review-v1` requirement/component
`evidence[]` can now include `relevantSpan: string | null`. `text` always remains
the complete original parent passage, with the same evidence ID/source and score.
A non-null span is at most 600 characters and must be a nonblank **exact substring**
of `text` (case, Unicode and whitespace preserved); no generated/normalised quote
is accepted. New invalid spans fail schema validation. On historical reads, absent
or null spans are supported; invalid optional hints are suppressed to null without
changing otherwise valid evidence. The historical snake-case `relevant_span` hint
is read compatibly and projected only as `relevantSpan`; no stored rows are rewritten.
All existing source/snapshot/plan validation still applies.

The local M1 runtime annotates only already returned Top3 narrative passages for
non-skill queries longer than four words, **after** ranking/status calculation.
It does not segment JD requirements, apply lexical penalties, alter retrieval
scores/order/status/reasons/model version, or feed span hints into AI2 features.
It reuses existing query/passage vectors and uses at most one additional local
sentence encode per retrieval call: up to 24 distinct returned passages,
12 sentences per passage, 96 new unique sentence texts / 24,000 normalized
characters total, with parent passages limited to 5,000 raw characters and each
sentence to 600 characters. Passage limits cause omission, not truncation or
replacement of the parent text. Confirmed-plan component retrieval is a separate
call subject to the same limits. No model download, external provider or training
is involved. Annotation encoding failure omits hints but preserves successful
retrieval; retrieval errors retain the existing explicit unavailable behavior.

The span is a display hint selected by local sentence similarity, not verified
requirement support, candidate fit, probability, a training label or a hiring
recommendation. Sentence splitting is deliberately conservative and may omit or
misidentify a useful excerpt; HR must retain access to the full parent context.

## Organization And Integration Status (2026-10-23)

Shadow now also exposes `POST /api/v1/shadow/assessments` for pending-only,
source-bound assessment output. It does not accept reviews or infer skill gaps;
it is NOT added to the main gateway API. See the data contract for request,
response and verification details.

Runtime API/worker paths and payloads are unchanged. Optional shadow modules now
live in `app/experimental/`; the opt-in factory is
`app.experimental.shadow_main:create_app`, not the main service entrypoint.
See the [service directory map](../apps/matching-service/README.md) and
[matching data contract](matching-data-contract.md) for details and limitations.
Two fine-tuned AI1 checkpoints have been tested in isolation, not promoted to
production. The preparation note below describes its historical implementation.

## Dataset Preparation v2 Change Note (2026-10-08)

See [Matching / Dataset Data Contract](matching-data-contract.md) for implemented
snapshot/feature/preprocessing versions, evidence fields, input snapshots/hashes,
date rules, dataset requirements, compatibility changes and artifact migration.
The historical preparation used weighted/pretrained scoring; those scorers now remain offline only. Training/evaluation and structured JD parsing are not added by this change.

Base path through gateway:
- `/api/v1/matching`

Responsibility: CV-JD evidence request queue and source-bound retrieval; aggregate scoring is unavailable.

Implementation note:

- `matching-service` is a Python/FastAPI service inside the monorepo.
- It owns `matching_service_db`.
- It does not read other service databases directly.
- It processes match requests created by application-service after the applied CV is parsed.
- It does not consume `application.submitted`; application-service calls the internal HTTP request endpoint.
- Match requests may include a parsed CV snapshot from cv-parsing-service.
- It optionally retrieves M1 evidence; no runtime heuristic or aggregate ranking is computed.

## Endpoints

### Internal only: `POST /api/v1/matching/applications/:applicationId/requests`

Summary: Create a match request for one application after the caller has already verified ownership.

Auth:

- Internal service token only.
- FE should not call this endpoint directly.
- The recruiter manual flow calls `POST /api/v1/recruiter/applications/:id/matching-requests`.
- Request body must identify the application/job/candidate/CV pair.

Request body:

```json
{
  "applicationId": "application-id",
  "jobId": "job-id",
  "candidateId": "candidate-id",
  "candidateUserId": "candidate-user-id",
  "candidateCvId": "candidate-cv-id",
  "cvDocumentId": "document-id",
  "requestedByUserId": "recruiter-user-id",
  "requestType": "RECRUITER_MANUAL",
  "parsedResume": {
    "profile": {},
    "skills": [],
    "experiences": [],
    "educations": [],
    "certifications": [],
    "projects": []
  }
}
```

Success response:

```json
{
  "success": true,
  "data": {
    "id": "match-request-id",
    "applicationId": "application-id",
    "status": "PENDING",
    "requestType": "RECRUITER_MANUAL"
  }
}
```

The background worker processes pending requests, stores `match_results`, then publishes `matching.completed` when a request reaches terminal success or failure.

## AI1 evidence and offline scoring

The worker calls only the independent AI1 adapter. `app/matching/scorer.py`,
`ranking.py` and `semantic.py` remain for offline feature reproduction, pretrained
comparison and weighted/LR benchmark contracts. Their old scoring settings do not
activate runtime ranking. Preserve keyword/TF-IDF/BM25, pretrained and fine-tuned
comparison code/results, frozen data, and the pretrained retention teacher.
AI2 candidate-ranking LR/RF/XGBoost training and evaluation remain pending.

Install/update Python dependencies:

```bash
npm run matching:install
```

## Run Locally

First-time setup:

```bash
make dev
npm install
npm run matching:venv
npm run matching:install
npm run db:all:run
npm run matching:migrate
```

Start every service, including matching-service:

```bash
npm run start:all
```

Or start only matching-service after its dependencies are already running:

```bash
npm run start:matching-service
```

Required runtime dependencies for the full apply-to-match flow:

- PostgreSQL with `matching_service_db`;
- RabbitMQ, because cv-parsing-service publishes `cv.parsed` / `cv.parse-failed` and matching-service publishes `matching.completed`;
- candidate-service, cv-parsing-service, application-service, job-service, document-storage-service, and matching-service;
- matching-service migration `npm run matching:migrate`, including `match_results.matching_completed_published_at` for reliable result publishing.

Required env:

```env
INTERNAL_SERVICE_TOKEN=...
MATCHING_SERVICE_DB_HOST=localhost
MATCHING_SERVICE_DB_PORT=5436
MATCHING_SERVICE_DB_USER=nexhire_matching
MATCHING_SERVICE_DB_PASS=...
MATCHING_SERVICE_DB_NAME=matching_service_db
MATCHING_SERVICE_URL=http://localhost:3007
```

## Matching Prerequisite Flow

`application-service` owns the decision to request matching:

- if the applied CV is already `PARSED`, application-service fetches the latest parsed result from cv-parsing-service and creates a match request immediately;
- if the applied CV is not parsed yet, application-service asks candidate-service to trigger CV parsing and waits for `cv.parsed`;
- after `cv.parsed`, application-service marks active applications for that CV as parsed and creates match requests with the parsed resume snapshot;
- after `cv.parse-failed`, application-service marks active waiting applications for that CV as failed so future manual matching can retry parsing.
- matching-service receives match requests through `POST /api/v1/matching/applications/:applicationId/requests`, not through RabbitMQ.

The request body may include:

```json
{
  "requestType": "AUTO_APPLICATION",
  "parsedResume": {
    "profile": {},
    "skills": [],
    "experiences": [],
    "educations": [],
    "certifications": [],
    "projects": []
  }
}
```

Matching-service no longer consumes `application.submitted` directly, to avoid scoring an unparsed CV.

### Publishes `matching.completed`

`application-service` consumes this event. When `scoringStatus=NOT_AVAILABLE`,
`totalScore` and `matchLevel` are null. Consumers must represent aggregate scoring
as unavailable and must not substitute zero or retain an archived score as the
current result. Execution status and AI1 evidence remain separate from scoring.

```json
{
  "matchResultId": "match-result-id",
  "matchRequestId": "match-request-id",
  "applicationId": "application-id",
  "jobId": "job-id",
  "candidateId": "candidate-id",
  "candidateCvId": "candidate-cv-id",
  "status": "SUCCEEDED",
  "scoringStatus": "NOT_AVAILABLE",
  "totalScore": null,
  "matchLevel": null,
  "explanation": {
    "ai1Assessment": null,
    "featureLimitations": ["AI2_NOT_AVAILABLE", "AI1_RETRIEVAL_NOT_VERIFIED_SUPPORT"]
  },
  "errorCode": null,
  "errorMessage": null,
  "matchedAt": "2026-07-31T00:00:01.000Z"
}
```

The example omits optional provenance fields. AI1 assessments, when present, are
retrieval evidence only. No hiring decision, fit band, score priority or ranking
position is produced until an independently accepted AI2 contract is introduced.

## Internal Snapshot Dependencies

Matching calls:

- `GET /api/v1/internal/jobs/:id/matching-snapshot`
- `GET /api/v1/internal/candidates/:candidateId/matching-snapshot?candidateCvId=:candidateCvId`

The job snapshot includes `title`, `description`, `requirements`, `skills`, `benefits`, working arrangement, level, location, and salary bounds. `skills` and `requirements` are treated as primary matching signals; `description` and `benefits` are lower-weight supporting signals because recruiters may write requirements there.

Use the template from [README.md](README.md#endpoint-section-template).


## AI2: automatic JD path and optional HR query plan

HR plan is optional. Without a confirmed plan, M1 uses the original JD requirements/skills (description fallback when needed). `UNPREPARED` is a normal state, not a request for HR to create a plan. Existing whole-source feature semantics and the pinned XGBoost model remain applicable when M1 output and source bindings are valid.

Confirmed `jd-source-query-v2` is accepted through `M1_REQUIREMENT_OBSERVATIONS_V1`: the adapter validates trusted plan/source/query/evidence/model bindings and computes the original five features over actual selected M1 query observations. Mean/min use observed Top1 similarityScore/100; explicit NO_EVIDENCE/all selected queries is the missing fraction. All-no-evidence remains None/None/1, not zeros; missing/error/scorer-unavailable fails closed. Saved-date chronology is unchanged. HR may select or split source-bound queries; matching v1 query text/count is not required. The same frozen XGBoost/transform is reused experimentally; changed query populations are not evidence of score invariance, ranking quality or hiring suitability. Current plan/hash checks and existing local/quality gates remain.

The response carries inputContract, planSchemaVersion and exact planContentSha256; score and pool must agree. Source-balanced research features are not fed into the frozen artifact. Default automatic source-JD matching requires no HR plan. A read failure is not treated as absence of a plan.

A separate source-balanced research feature/export contract remains available for future retraining. Use `--feature-contract jd_query` when exporting and pass `feature_contract='jd_query'` to the trainer for confirmed JD v2 observations. The default `whole_source` training contract rejects those rows. The JD v2 contract requires an explicit target policy, label origin/exposure and label-plan binding. Train and validation must use one target policy. That path runs one primary XGBoost configuration and has no approved runtime artifact. The active adapter continues to use the frozen experimental artifact.


## Current parsed-CV check before AI2 reads

AI2 API reads validate active ownership/status/document binding via candidate-service, fetch the latest existing parse through CV_PARSING_SERVICE_URL (default localhost3006), reconstruct the PARSED_CV matching input with the existing MatchingService converter and compare source digests. No parsing/provider/profile fallback occurs. Changed/unavailable source returns no score; a single invalid pool member invalidates the whole pool. Concurrent source reads are capped at5, pool read phase bounded by2×HTTP timeout+1s. READY includes sourceCheckedAt/currentCvRevalidated=true and CURRENT_CV_REVALIDATED_AT_CHECK_TIME; later data changes still require another read/matching. The score itself remains based on the saved observation date. No DB migration or model change.
## Candidate job recommendations — thử nghiệm cục bộ

`POST /api/v1/internal/job-recommendations` nhận pool công khai và các đoạn CV tối giản từ Candidate Service qua internal token. Tác vụ nền đọc pool đủ điều kiện từ Job Service, tạo vector từ nội dung chức danh/yêu cầu và lưu PostgreSQL theo ID tin, mã băm đầu vào, manifest M1 và phiên bản chia đoạn. Route đọc vector có khóa khớp và mã hóa các đoạn CV trong một batch. CV không được lưu trong bảng embedding JD.

Với cấu hình trỏ đúng Matching DB thử nghiệm, chạy `npm run matching:migrate` để áp dụng các migration còn thiếu, gồm `apps/matching-service/migrations/004_job_recommendation_embeddings.sql`. Image Matching riêng đóng gói thư mục SQL và chạy migration khi khởi động. Bản BE all-in-one chỉ chạy migration lúc khởi động khi `RUN_MIGRATIONS_ON_START=true`. Sau khi DB sẵn sàng, cấu hình `MATCHING_AI1_MANIFEST_PATH`, `MATCHING_AI1_MANIFEST_SHA256` và bật `MATCHING_JOB_RECOMMENDATIONS_ENABLED=true`. Bật `CANDIDATE_JOB_RECOMMENDATIONS_SEMANTIC_ENABLED=true` ở Candidate Service để trang **Việc làm của tôi** (`/profile/jobs`) nhận gợi ý M1. Hai cờ chỉ bật phương pháp mới trong development/test. Chuẩn bị bundle M1 riêng theo manifest và mã băm.
