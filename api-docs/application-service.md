# Application Service API Docs

## Phản hồi bằng chứng từng yêu cầu — WP04, 17/11/2026

Ba route mới thuộc `/api/v1/recruiter/applications/:id/review-workspace`, chỉ dành cho recruiter của doanh nghiệp sở hữu hồ sơ. Đây là ý kiến của người review về **mức hỗ trợ trong văn bản**, tách khỏi ghi chú công việc, điểm phù hợp và quyết định tuyển dụng. Target cố định `requirement-textual-support-v1`.

| Route POST | Body | Mục đích |
|---|---|---|
| `support-judgments` | `expectedRevision`, `resultId`, `jobSnapshotSha256`, `candidateSnapshotSha256`, `targetVersion`, `judgments[]` | Gửi phản hồi mới; mỗi dòng có `requirementId`, `label`, `evidenceIds`, `rationale`, `uncertain` |
| `support-review` | `expectedRevision`, `decision: APPROVE\|HOLD`, `reason` | Recruiter khác người gửi review đúng revision; không tự review phản hồi của mình |
| `support-export-readiness` | `expectedRevision`, `optIn: true` | Kiểm tra điều kiện xuất; phase này luôn `exportAllowed: false`, `rows: []` |

`label` gồm `SUPPORTED`, `PARTIAL`, `CONTRADICTED`, `INSUFFICIENT_CONTEXT`. Ba nhãn đầu cần ít nhất một bằng chứng thuộc đúng yêu cầu và lý do không rỗng. `uncertain=true` hoặc `INSUFFICIENT_CONTEXT` giữ trạng thái `HOLD`; thiếu thông tin trong CV không chứng minh ứng viên thiếu năng lực. HR khác review cũng chưa tạo gold chuyên gia hoặc kết luận tự động của mô hình.

Server tự gắn người gửi/người review, revision/thời gian, result và hash snapshot CV/JD, plan/model tại thời điểm matching, hash văn bản yêu cầu/bằng chứng. Client không được tự khai provenance hoặc gửi `supportJudgment` qua route ghi chú cũ. Các trạng thái `UNREVIEWED/REVIEWED/CLARIFY/NOT_FOUND` vẫn là trạng thái công việc. Mọi thay đổi ghi chú tạo revision mới và làm approval cũ mất hiệu lực; binding mới không tự nhận phản hồi cũ. Lịch sử revision được giữ trong JSON hiện có của `application_reviews`; không thêm bảng hoặc migration.

Digest riêng của feedback là SHA256 của JSON được sắp xếp key object đệ quy, giữ nguyên thứ tự array và giá trị. Nhờ vậy JSONB đổi thứ tự key không làm sai binding; thay nội dung hoặc thứ tự evidence vẫn bị phát hiện. Digest này không thay hợp đồng hash của matching snapshot, M1 hoặc provider.

Freshness chỉ được đối chiếu với kết quả matching mới nhất tại lúc kiểm tra: `AT_MATCHING_TIME`, `currentPlanRevalidated=false`, `SNAPSHOT_AT_CHECK_TIME`. Không bảo đảm giao dịch nguyên tử với các service khác hoặc đã kiểm lại JD đang sống. Sai revision/binding hoặc bằng chứng lỗi thời bị từ chối; lịch sử cũ vẫn là lịch sử.

Readiness không xuất nội dung CV/JD, ghi chú, lý do tự do hay dòng nhãn. Dù phản hồi đã được review, quyền sử dụng nguồn, thời hạn lưu giữ và trạng thái CV hiện tại chưa có cơ chế xác minh đủ nên vẫn chặn xuất. `optIn` phải là boolean `true`, không nhận chuỗi `"false"` như một lựa chọn đồng ý. Luôn giữ `isTrainingLabel=false`, không sửa matching/ranking, không đưa phản hồi vào tập huấn luyện hoặc canonical dataset.

### Giao diện HR đã kết nối — 17/11/2026

Trong workspace hồ sơ ứng tuyển, phần **Phản hồi bằng chứng từng yêu cầu** cho chọn nhãn/đoạn căn cứ, nhập lý do và đánh dấu còn băn khoăn. HR khác người gửi có thể duyệt hoặc tạm giữ toàn bộ phản hồi của revision. Phiếu ghi chú và feedback dùng chung revision: draft chưa lưu chặn ghi ở phần còn lại; sửa notes làm approval cũ mất hiệu lực.

Khi gặp409, giao diện giữ draft và yêu cầu tải lại; đổi tài khoản/doanh nghiệp/hồ sơ xóa draft riêng tư. Khi result đổi, draft cũ chỉ để tham khảo; xác nhận tạo phiếu mới xóa draft feedback cũ. Response sai binding hoặc tự khai approval không hợp lệ bị chặn. Bản in phỏng vấn không kèm rationale/provenance riêng tư của feedback.

Đã kiểm browser22nhóm với API giả lập và một lượt10nhóm browser→Nest→PostgreSQL thật trên fixture synthetic (báo cáo6.23). Đây là component integration qua trusted internal headers; chưa JWT/login/gateway/model E2E hoặc HR study. Chức năng kiểm điều kiện vẫn không xuất nhãn.

## HR review notebook and interview sheet (2026-11-12)

Company-owned recruiter application routes:
- `GET :id/review-workspace`: latest private saved revision or null; returns `schemaVersion: hr-workspace-v1`, `document`, `stale`, `freshnessUnavailable` (true when matching returns 503; persisted notes remain readable and editing must stay blocked), `bindingScope: LATEST_MATCHING_RESULT`, `isTrainingLabel: false`, `hiringDecision: null` inside the standard envelope.
- `POST :id/review-workspace`: explicit save with `expectedRevision` (0 initially), `resultId`, job/candidate SHA256 bindings, up to 64 requirement reviews and 30 questions, and interviewStatus `DRAFT|COMPLETED`. Review status is `UNREVIEWED|REVIEWED|CLARIFY|NOT_FOUND`, never verified support. Notes are max 2000 chars; questions 1000; answers 4000. Completing requires at least one question and nonblank answers.

Evidence IDs must belong to their bound requirement. Server stores source text,
reviewer identity and timestamp; client cannot supply these. Revisions are
append-only; stale revisions/concurrent saves return 409, never silent overwrite.
Changed latest matching result marks saved notes stale; old notes are readable,
and creating a fresh review does not automatically transfer old judgments.
This compares latest matching snapshots only, not a fresh current-JD lookup.
No candidate endpoints expose these notes; no events, training labels, aggregate
scores, application decisions or existing candidate timeline changes are made.

Requires migration `1794441600000-CreateApplicationReviews` in application DB.
Verified up/down/up and insert/unique revision constraint in a disposable local
PostgreSQL database. Applied only this migration transactionally to user-authorized local
`nexhire-postgres/application_service_db` on 2026-11-12, with a 5-second lock
timeout and migration-ledger entry. No existing application rows were updated.

## Recruiter matching and ranking routes

All routes require a recruiter from the owning company. Use the following paths for new clients.

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/api/v1/recruiter/jobs/:jobId/application-rankings` | Review order for the active applications of one job |
| GET | `/api/v1/recruiter/applications/:id/ranking-score` | Relative ranking score for one application in the AI2 demo configuration |
| GET | `/api/v1/recruiter/applications/:id/matching-evidence` | AI1 evidence for the application |
| POST | `/api/v1/recruiter/applications/:id/matching-requests` | Request fresh matching evidence for the application |

The Gateway forwards the job ranking route to Application Service. Application Service
checks the job's company using the existing Job Service snapshot endpoint, then
loads the company's active applications (`SUBMITTED` and `OFFERED`). A foreign or
missing job returns 404. An owned job with fewer than two active applications
returns `UNAVAILABLE` with reason `NEED_MORE_APPLICATIONS`. More than 50 returns 400.
The existing `ai2-demo-pool-v1` response and all-or-none freshness checks still
apply. A ranking depends on compatible stored AI1 results for that job and is a
relative review order. Equal scores share a position.

The routes under `/recruiter/applications/:id` named `ai2-pool`, `ai2-demo`,
`hr-review` and `match` remain available for existing clients during migration.

## AI2 individual-read diagnostics (2026-11-11)

Recruiter `GET :id/ranking-score` preserves optional safe reason codes
`SOURCE_QUERY_V2_FEATURES_NOT_SUPPORTED` and
`STORED_INPUT_OR_ASSESSMENT_INCOMPATIBLE` only for `UNAVAILABLE` results.
The score remains null and no ranking/hiring action is supplied. Unknown reason
text is omitted to avoid forwarding private downstream details. Ownership checks
and all existing artifact/snapshot gates remain unchanged.

## Evidence-only runtime (2026-10-25)

Baseline runtime scoring is retired. All public application projections return
`scoringStatus: "NOT_AVAILABLE"`, `matchScore: null`, `matchLevel: null` and null
heuristic recommendation/decision/priority/summary/skill/risk/requirement/ranking
fields, including for historical scored rows. Historical DB values are retained.
Candidate `bestMatchScore`, `bestMatchLevel` and all `bestMatched*` fields are null;
no best application is selected from historical scores. `matchLevel`,
`minMatchScore` (including zero), `sortBy=matchScore` and
`sortBy=bestMatchScore` return 400. Date/name/count sorting and status/count
dashboard statistics remain available. No score-derived hiring action occurs.
The separate AI1 `matching-evidence` endpoint and JD plan flow retain their schemas.

### `GET /api/v1/recruiter/applications/:id/matching-status`

Requires recruiter authentication through the gateway and application ownership
by the recruiter's company. Returns the standard envelope with `data:null` when
no matching result exists; otherwise only:

```json
{
  "success": true,
  "data": {
    "schemaVersion": "matching-status-v1",
    "applicationId": "11111111-1111-4111-8111-111111111111",
    "jobId": "22222222-2222-4222-8222-222222222222",
    "candidateId": "33333333-3333-4333-8333-333333333333",
    "candidateCvId": "44444444-4444-4444-8444-444444444444",
    "resultId": "55555555-5555-4555-8555-555555555555",
    "matchRequestId": "66666666-6666-4666-8666-666666666666",
    "status": "SUCCEEDED",
    "createdAt": "2026-10-25T00:00:00Z",
    "scoringStatus": "NOT_AVAILABLE"
  }
}
```

`status` is `SUCCEEDED|FAILED`; `createdAt` is a non-null valid timestamp string.
`candidateCvId` and `matchRequestId` may be null. All application/job/candidate/CV
identities are checked against the owned application. Invalid identity, timestamp,
execution status or explicit no-score contract returns 503, with no raw payload.
No scores, explanation, snapshots, evidence or personal profile data are exposed.
Wrong role=403, absent authentication=401, foreign/absent application=404.

After `POST .../:id/matching-requests`, completion requires a non-null returned request `id`
equal to `matching-status.matchRequestId`. An older result never completes a new
request. POST can return existing `PENDING`/`PROCESSING` requests on deduplication;
continue bounded polling for that request ID. If POST returns `id:null` while CV
parsing is needed, show waiting for CV, use bounded polling/fallback, and do not
claim matching is complete from a prior result or a score sentinel. Exhausting a
poll bound is not success. HR review remains a separate evidence read.

`matching.completed` requires explicit `scoringStatus:NOT_AVAILABLE`,
`totalScore:null`, `matchLevel:null` and known execution status. The consumer
acknowledges valid legacy numeric events with a deprecation warning, without DB
writes or retry. Legacy requires absent scoringStatus, finite numeric score
0..100, known status/level and valid application identity shape. Malformed null
contracts cannot enter this branch; they follow bounded retry/DLQ handling.

Internal `PATCH .../:id/match-snapshot` now accepts only
`{"scoringStatus":"NOT_AVAILABLE","matchScore":null,"matchLevel":null}`.
It validates and returns the masked application without writes. Numeric requests
return 400; no level derivation or historical-row updates occur.

Older dated score examples below are historical reference, superseded by this
runtime contract. Offline baseline benchmarks remain separate from runtime APIs.

## AI1 Retrieval On The Existing HR Route (2026-10-24)

The recruiter `matching-evidence` route accepts matching-service's separate
in-process M1 projection. `assessmentSource=M1_RETRIEVAL` means requirements and
components have `modelSuggestion=null`, `verifiedSupport=false`, an explicit
retrievalStatus and original evidence. FIXED_PLAN_RETRIEVAL is an additional
componentAnalysis value. Preserve reasonCodes, jointContextRequired and
retrievalWarnings such as M1_CONTEXT_TRUNCATED when rendering; never display a
retrieval status as confirmed matched/partial/not-found. Existing diagnostic
verifier projections remain identifiable and backward compatible.

Ownership/application/job/CV checks and stripping of baselineDiagnostics are
unchanged. AI1 UNAVAILABLE remains unavailable; disabled future matching requests
have NOT_PERFORMED evidence. Changing backend configuration does not invalidate
or rewrite historical results. No stage/decision writes or UI changes were made.

## Separate HR Evidence Review (2026-10-24)

GET `/api/v1/recruiter/applications/:id/matching-evidence` returns a separate evidence
projection, not the legacy match-score detail. Recruiter/company ownership is
checked before the matching call; application/job/candidate/submitted-CV IDs and
safe HR-review flags must match the upstream response. No record yet returns
`data:null`. No separate HR inference on a historical result yields
`assessmentStatus=NOT_PERFORMED`, not conversion of old MATCHED labels into truth.

The response uses shared `MatchHrReview` (`schemaVersion=hr-review-v1`):
requirements, fixed AND/OR if available, unverified `modelSuggestion`, original
evidence text/ID and `similarityScore`. Score meaning is retrieval similarity,
NOT support probability. All candidate support remains unverified; hiringDecision,
overallFitScore and rankingPosition are null. Plan state is AT_MATCHING_TIME;
currentPlanRevalidated=false. Snapshot hashes identify the historical source,
not a fresh check that the current JD/plan is unchanged. Re-match after JD edits.

This recruiter endpoint always strips `baselineDiagnostics`; it accepts no option
to expose old aggregate labels. Only internal matching diagnostics can explicitly
request them. The service token remains server-side; frontend uses the existing
gateway JWT/role path. Wrong role=403, foreign application=404, upstream identity
or safety mismatch=503. This read does not change application stage or HR decisions.

Existing list/detail/dashboard fields, latest-result endpoint and completion
events remain backward-compatible LEGACY outputs. They may still show old
EXCELLENT/SHORTLIST labels and have NOT been globally corrected or removed. The
new HR view must be used deliberately; it does not make old screens safe by itself.
Actual M1/verifier HR inference remains the allowlisted local synthetic diagnostic,
not production rollout. Application-service ownership/proxy tests are unit tests;
real matching API/DB/worker projection is integrated locally, not full gateway
JWT + application DB + PDF + broker E2E.

## Matching Data v2 Change Note (2026-10-08)

Application detail responses now expose `matchRequirementMatches`,
`matchRankingFeatures` and `matchModelMetadata`. Missing/historical matching details
and list projections that do not fetch matching results return null for these
fields. The metadata includes processing/model versions, date, origin, input hashes
and feature limitations. Full input snapshots remain internal to matching-service.
See [field definitions and compatibility notes](matching-data-contract.md).

Base path through gateway:

- Candidate: `/api/v1/applications`
- Recruiter: `/api/v1/recruiter/applications`

Responsibility: job application submission, candidate application history, recruiter application review, CV download handoff, and application stage events.

## Rules

- Only candidates can create applications.
- Candidate must apply with a CV from candidate-service `candidate_cvs`.
- Application-service stores snapshots at submit time:
  - job/company snapshot from job-service,
  - candidate/contact/avatar snapshot from candidate-service,
  - CV metadata snapshot from candidate-service.
- Active duplicate applications are blocked for the same candidate user and job when an existing application is `SUBMITTED` or `OFFERED`.
- Candidates may apply again after `REJECTED` or `CANCELLED`.
- Legacy `WITHDRAWN` rows are migrated to `CANCELLED`; new APIs no longer create or expose
  `WITHDRAWN` as a business status.
- `UNPUBLISHED` jobs are not applyable for new submissions, but existing applications remain available for recruiter handling.
- `CLOSED` jobs cancel active applications with status `CANCELLED`.
- CV content is not embedded in the application response. FE calls the CV download endpoint to get a short-lived URL.
- Candidate avatar URL is resolved dynamically from `candidateAvatarDocumentId` when available.
- New applications request automatic matching regardless of `parse`. Matching reuses an already-parsed CV or requests parsing and waits for `cv.parsed`. `parse=true` asks the parsing request to apply parsed CV information to the candidate profile; it does not opt into matching. An already-parsed CV is reused without applying it again. Later parse events affect applications waiting for automatic matching. Parsing failures mark waiting matching as `FAILED` through the application CV parse snapshot.
- Candidate application responses include progress timeline data for candidate UI. Recruiter can ignore
  progress in phase one.

## Recruiter Matching

### `POST /api/v1/recruiter/applications/:id/matching-requests`

Request fresh matching evidence for a company-owned application.

Application-service uses the same parse-before-match orchestration as candidate apply:

- if the submitted CV is `PARSED`, it fetches the latest parsed result and creates a matching request immediately;
- if the submitted CV is `PARSING`, it returns a waiting response and lets `cv.parsed` enqueue matching later;
- if the submitted CV is not parsed, it asks candidate-service to trigger parsing, updates the application CV parse snapshot to `PARSING`, and returns a waiting response.
- if cv-parsing-service later emits `cv.parse-failed`, application-service marks active waiting applications for that CV as `cvParseStatus=FAILED` so recruiter retry can request parsing again instead of staying stuck.

Auth:

- Required
- Role: `RECRUITER`

Path params:

| Field | Required | Note                                                    |
| ----- | -------- | ------------------------------------------------------- |
| `id`  | Yes      | Application id. Must belong to the recruiter's company. |

Success response payload:

```json
{
  "id": "match-request-id",
  "applicationId": "application-id",
  "status": "PENDING",
  "requestType": "RECRUITER_MANUAL"
}
```

If the CV must be parsed first:

```json
{
  "id": null,
  "applicationId": "application-id",
  "status": "WAITING_FOR_CV_PARSE",
  "requestType": "RECRUITER_MANUAL"
}
```

Errors: `401`, `403`, `404`, `503`.

## Statuses

| Status      | Meaning                                                                  |
| ----------- | ------------------------------------------------------------------------ |
| `SUBMITTED` | Candidate submitted the application and recruiter has not decided yet    |
| `OFFERED`   | Recruiter accepted the application for the next step/interview           |
| `REJECTED`  | Recruiter rejected the application                                       |
| `CANCELLED` | Backend cancelled the active application, for example when job is closed |

## Progress Timeline

Progress is separate from application `status`. Backend stores only real events:

| Step           | Meaning                                                                 |
| -------------- | ----------------------------------------------------------------------- |
| `CV_SUBMITTED` | Candidate submitted the application successfully                        |
| `CV_RECEIVED`  | Application was created and delivered to the recruiter/company side     |
| `CV_VIEWED`    | Recruiter opened the submitted CV file through the CV download endpoint |
| `RESPONDED`    | Recruiter marked the application as `OFFERED` or `REJECTED`             |
| `CANCELLED`    | System cancelled the application, for example when the job was closed   |

Event creation rules:

- `POST /api/v1/applications` creates `CV_SUBMITTED` and `CV_RECEIVED`.
- `GET /api/v1/recruiter/applications/:id/cv` creates `CV_VIEWED` once. If old data has no
  `CV_RECEIVED`, it creates `CV_RECEIVED` first.
- `PATCH /api/v1/recruiter/applications/:id/status` creates `RESPONDED` once.
- Job closed event creates `CANCELLED` once.
- Events are idempotent per application and step; repeated calls do not duplicate timeline rows.
- Backend does not store `IN_REVIEW`. FE should display `IN_REVIEW` as current when `CV_VIEWED` is
  done and `RESPONDED` is not done.

## Response object

Application response data:

```json
{
  "id": "8bc64c96-6b76-4912-a89a-394c85f423db",
  "jobId": "11c72a94-a00f-4f1a-83ca-87e4c67fba3f",
  "jobTitle": "Backend Developer",
  "companyId": "6d4b04bd-e031-4e32-b556-4e46dbf32f53",
  "companyName": "NexHire",
  "companyLogoUrl": "https://cdn.nexhire.vn/company/logo.png",
  "companyLogoDocumentId": "9615d6c2-7d51-41bf-b2e9-4133abfe7b86",
  "candidateId": "d6dd534c-fd20-4cec-87c9-a6178e78f933",
  "candidateUserId": "f9ae2e14-f689-4a3e-8c2f-249776d0b650",
  "candidateFullName": "Nguyen Minh Khoa",
  "candidateEmail": "khoa.nguyen@example.com",
  "candidatePhone": "0912345678",
  "candidateAvatarDocumentId": "9615d6c2-7d51-41bf-b2e9-4133abfe7b86",
  "candidateAvatarUrl": "https://minio.local/nexhire/avatar-url",
  "candidateCvId": "3c31a5db-870d-4f70-a589-0556f35b46d4",
  "cvDocumentId": "7bb46232-eb8d-40c8-ae0a-7e49ab98e26b",
  "cvTitle": "Backend Engineer CV",
  "cvFileName": "backend-cv.pdf",
  "cvMimeType": "application/pdf",
  "cvSize": 234567,
  "cvParseStatus": "PARSED",
  "matchScore": 92,
  "matchLevel": "EXCELLENT",
  "coverLetter": "I am interested in this role.",
  "status": "SUBMITTED",
  "statusNote": null,
  "currentProgressStep": "CV_RECEIVED",
  "progress": {
    "currentProgressStep": "CV_RECEIVED",
    "events": [
      {
        "id": "9b8f3b9f-7257-47f7-9d8c-70304f279b4a",
        "step": "CV_RECEIVED",
        "title": "NTD đã tiếp nhận hồ sơ",
        "description": null,
        "actorType": "SYSTEM",
        "actorUserId": null,
        "note": null,
        "metadata": null,
        "occurredAt": "2026-07-15T10:00:00.000Z",
        "isLatest": true
      },
      {
        "id": "3c60b33a-ef7b-4a1f-9ff2-814566b1e817",
        "step": "CV_SUBMITTED",
        "title": "Ứng viên gửi hồ sơ thành công",
        "description": null,
        "actorType": "CANDIDATE",
        "actorUserId": "f9ae2e14-f689-4a3e-8c2f-249776d0b650",
        "note": null,
        "metadata": null,
        "occurredAt": "2026-07-15T10:00:00.000Z",
        "isLatest": false
      }
    ]
  },
  "submittedAt": "2026-07-15T10:00:00.000Z",
  "decidedAt": null,
  "cancelledAt": null,
  "firstCvReceivedAt": "2026-07-15T10:00:00.000Z",
  "firstCvViewedAt": null,
  "createdAt": "2026-07-15T10:00:00.000Z",
  "updatedAt": "2026-07-15T10:00:00.000Z"
}
```

## Candidate endpoints

### `POST /api/v1/applications`

Summary: Apply to a published job with an existing candidate CV.

Auth:

- Required
- Roles: `CANDIDATE`

Request body:

| Field           | Type    | Required | Note                                                                                     |
| --------------- | ------- | -------- | ---------------------------------------------------------------------------------------- |
| `jobId`         | uuid    | Yes      | Published and applyable job id                                                           |
| `candidateCvId` | uuid    | Yes      | CV id from candidate-service `candidate_cvs`                                             |
| `coverLetter`   | string  | No       | Max 5000 chars                                                                           |
| `parse`         | boolean | No       | Defaults to `false`; when parsing is requested, apply parsed information to profile. Automatic matching is requested regardless of this flag; parsed CVs are reused. |

```json
{
  "jobId": "11c72a94-a00f-4f1a-83ca-87e4c67fba3f",
  "candidateCvId": "3c31a5db-870d-4f70-a589-0556f35b46d4",
  "coverLetter": "I am interested in this role.",
  "parse": false
}
```

Success response: application response object, status `201`.

The Gateway allows up to 45 seconds for this request while Application validates
the upstream snapshots, saves the application, publishes its event, and requests
CV parsing or queues matching. The response does not wait for AI inference.
If the request times out, check `GET /api/v1/applications/me` before resubmitting
because the application may already have been saved.

Errors:

| Status | Meaning                                                  |
| ------ | -------------------------------------------------------- |
| 400    | Job is not applyable or request is invalid               |
| 401    | Missing/invalid access token                             |
| 403    | User role is not allowed                                 |
| 404    | Job or candidate CV not found                            |
| 409    | Candidate already has an active application for this job |
| 503    | Upstream job/candidate/document service unavailable      |

### `GET /api/v1/applications/me`

Summary: List current candidate applications.

Auth:

- Required
- Roles: `CANDIDATE`

Query:

| Field    | Type   | Required | Note                                                         |
| -------- | ------ | -------- | ------------------------------------------------------------ |
| `page`   | number | No       | Default pagination behavior                                  |
| `limit`  | number | No       | Default pagination behavior                                  |
| `status` | enum   | No       | `SUBMITTED`, `OFFERED`, `REJECTED`, `CANCELLED` |

Success response: paginated array of application response objects, including `progress` for
candidate timeline UI.

### `GET /api/v1/applications/me/:id`

Summary: Get current candidate application detail.

Auth:

- Required
- Roles: `CANDIDATE`

Success response: application response object, including `progress` for candidate timeline UI.

Errors: `401`, `403`, `404`.

### `GET /api/v1/applications/me/:id/cv`

Summary: Get a short-lived URL for the CV used in this application.

Auth:

- Required
- Roles: `CANDIDATE`

Success response:

```json
{
  "success": true,
  "data": {
    "documentId": "7bb46232-eb8d-40c8-ae0a-7e49ab98e26b",
    "fileName": "backend-cv.pdf",
    "mimeType": "application/pdf",
    "size": 234567,
    "url": "https://minio.local/nexhire/cv-url",
    "expiresInSeconds": 900
  }
}
```

Errors: `401`, `403`, `404`, `503`.

## Recruiter endpoints

### `GET /api/v1/recruiter/applications`

Summary: List applications for jobs owned by the recruiter's company.

Auth:

- Required
- Roles: `RECRUITER`
- User must have `companyId` in access token/gateway identity.

Query:

| Field           | Type                                     | Required | Note                                             |
| --------------- | ---------------------------------------- | -------- | ------------------------------------------------ |
| `page`          | number                                   | No       | Default pagination behavior                      |
| `limit`         | number                                   | No       | Default pagination behavior                      |
| `jobId`         | uuid                                     | No       | Filter by one job                                |
| `status`        | enum                                     | No       | Application status                               |
| `search`        | string                                   | No       | Searches candidate name/email/job title snapshot |
| `matchLevel`    | `LOW`, `MEDIUM`, `HIGH`, `EXCELLENT`     | No       | Filter by stored application match level         |
| `minMatchScore` | number 0..100                            | No       | Filter by stored application match score         |
| `sortBy`        | `submittedAt`, `updatedAt`, `matchScore` | No       | Defaults to `submittedAt`                        |
| `sortOrder`     | `asc`, `desc`                            | No       | Defaults to `desc`                               |

Success response: paginated array of application response objects.

FE notes:

- `matchScore` and `matchLevel` may be `null` when matching-service has not scored the application yet.
- Recent candidate cards can use this endpoint with `limit=3`; no separate recent endpoint is required right now.
- For job-specific ranking, call this endpoint with `jobId=...&sortBy=matchScore&sortOrder=desc`.

### `GET /api/v1/recruiter/candidates`

Summary: List company candidates derived from applications.

This endpoint is for the recruiter "Candidates" page. It returns **candidate profiles within the
recruiter's company scope**, not global candidates. A candidate appears here only if they have at
least one application for a job owned by the recruiter's company.

Auth:

- Required
- Roles: `RECRUITER`
- User must have `companyId` in access token/gateway identity.

Query:

| Field           | Type                                                                   | Required | Note                                                         |
| --------------- | ---------------------------------------------------------------------- | -------- | ------------------------------------------------------------ |
| `page`          | number                                                                 | No       | Default pagination behavior                                  |
| `limit`         | number                                                                 | No       | Default pagination behavior                                  |
| `jobId`         | uuid                                                                   | No       | Restrict candidates to those who applied to one job          |
| `status`        | enum                                                                   | No       | Restrict by application status within company                |
| `search`        | string                                                                 | No       | Searches latest candidate name/email and job title snapshots |
| `matchLevel`    | `LOW`, `MEDIUM`, `HIGH`, `EXCELLENT`                                   | No       | Restrict by application match level                          |
| `minMatchScore` | number 0..100                                                          | No       | Restrict by application match score                          |
| `sortBy`        | `lastAppliedAt`, `bestMatchScore`, `applicationCount`, `candidateName` | No       | Defaults to `lastAppliedAt`                                  |
| `sortOrder`     | `asc`, `desc`                                                          | No       | Defaults to `desc`                                           |

Success response:

```json
{
  "success": true,
  "data": [
    {
      "candidateId": "66666666-6666-6666-6666-666666666666",
      "candidateUserId": "11111111-1111-1111-1111-111111111111",
      "fullName": "Candidate One",
      "email": "candidate@nexhire.vn",
      "phone": "0912345678",
      "avatarDocumentId": null,
      "avatarUrl": null,
      "headline": "Backend Developer",
      "location": "Ha Noi",
      "skills": [
        {
          "name": "NestJS",
          "level": "ADVANCED",
          "yearsOfExperience": 3
        }
      ],
      "latestApplicationId": "44444444-4444-4444-4444-444444444444",
      "latestJobId": "55555555-5555-5555-5555-555555555555",
      "latestJobTitle": "Backend Engineer",
      "latestStatus": "SUBMITTED",
      "applicationCount": 2,
      "lastAppliedAt": "2026-07-15T00:00:00.000Z",
      "bestMatchScore": 92,
      "bestMatchLevel": "EXCELLENT",
      "bestMatchedApplicationId": "44444444-4444-4444-4444-444444444444",
      "bestMatchedJobId": "55555555-5555-5555-5555-555555555555",
      "bestMatchedJobTitle": "Backend Engineer"
    }
  ],
  "meta": {
    "page": 1,
    "limit": 20,
    "total": 1,
    "totalPages": 1
  }
}
```

FE notes:

- This is not a global talent pool. It is the company candidate database derived from company applications.
- `skills`, `headline`, and `location` are best-effort enriched from candidate-service after company scope is verified.
- If enrichment is temporarily unavailable, BE still returns the candidate card with `skills=[]`.

### `GET /api/v1/recruiter/candidates/:candidateId`

Summary: Get a company candidate detail and their application history inside the recruiter company.

Auth:

- Required
- Roles: `RECRUITER`

Rules:

- Candidate must have at least one application for the recruiter's company.
- Response does not expose applications that belong to another company.

Success response: same candidate fields as list item, plus:

```json
{
  "applications": [
    {
      "id": "44444444-4444-4444-4444-444444444444",
      "jobId": "55555555-5555-5555-5555-555555555555",
      "jobTitle": "Backend Engineer",
      "status": "SUBMITTED",
      "matchScore": 92,
      "matchLevel": "EXCELLENT"
    }
  ]
}
```

### `GET /api/v1/recruiter/applications/stats`

Summary: Return recruiter application counts and day buckets for dashboard charts.

Auth:

- Required
- Roles: `RECRUITER`
- User must have `companyId` in access token/gateway identity.

Query:

| Field  | Type                  | Required | Note                                        |
| ------ | --------------------- | -------- | ------------------------------------------- |
| `from` | ISO date `YYYY-MM-DD` | No       | Start date. Defaults to 6 days before `to`. |
| `to`   | ISO date `YYYY-MM-DD` | No       | End date. Defaults to today.                |

Success response:

```json
{
  "success": true,
  "data": {
    "total": 10,
    "byStatus": {
      "SUBMITTED": 3,
      "OFFERED": 2,
      "REJECTED": 1,
      "CANCELLED": 0
    },
    "byDay": [
      {
        "date": "2026-07-15",
        "submitted": 2,
        "offered": 1,
        "rejected": 0,
        "cancelled": 0
      }
    ],
    "responseRate": 30
  }
}
```

Rules:

- `responseRate = round((OFFERED + REJECTED) / total * 100)`.
- Missing statuses are returned as `0`.
- Day buckets are inclusive from `from` to `to`.

Errors: `401`, `403`, `422`.

### `GET /api/v1/recruiter/applications/:id`

Summary: Get application detail for the recruiter company.

Auth:

- Required
- Roles: `RECRUITER`

Success response: application response object.

Errors: `401`, `403`, `404`.

### `GET /api/v1/recruiter/applications/:id/cv`

Summary: Get a short-lived URL for the submitted CV.

Auth:

- Required
- Roles: `RECRUITER`

Success response: same shape as candidate CV download response.

Side effect:

- Marks application progress `CV_VIEWED` once.
- For legacy applications without `CV_RECEIVED`, creates `CV_RECEIVED` before `CV_VIEWED`.
- Repeated calls do not duplicate progress events.
- When `CV_VIEWED` is created for the first time, application-service publishes
  `application.cv-viewed`; notification-service consumes it and creates one candidate in-app
  notification with type `APPLICATION_CV_VIEWED`.

Errors: `401`, `403`, `404`, `503`.

## Internal endpoints

### `PATCH /api/v1/internal/applications/:id/match-snapshot`

Internal only.

Summary: Update matching score snapshot for an application after matching-service scores it.

Auth:

- Required
- Internal service token header: `x-internal-service-token`

Request body:

| Field        | Type                                       | Required | Note                                                   |
| ------------ | ------------------------------------------ | -------- | ------------------------------------------------------ |
| `matchScore` | number                                     | Yes      | 0..100.                                                |
| `matchLevel` | `LOW` \| `MEDIUM` \| `HIGH` \| `EXCELLENT` | No       | If omitted, application-service derives it from score. |

```json
{
  "matchScore": 92
}
```

Success response: application response object with updated `matchScore` and `matchLevel`.

Derived level rules:

- `90..100` -> `EXCELLENT`
- `75..89` -> `HIGH`
- `50..74` -> `MEDIUM`
- `<50` -> `LOW`

### `GET /api/v1/internal/applications/cv-documents/:documentId/retention`

Internal only.

Summary: Tell candidate-service whether a CV document can be physically deleted from document-storage/MinIO.

Auth:

- Required
- Internal service token header: `x-internal-service-token`

Query params:

| Field            | Type          | Required | Note                                                          |
| ---------------- | ------------- | -------- | ------------------------------------------------------------- |
| `terminalBefore` | ISO date-time | No       | Terminal applications older than this are no longer blockers. |

Success response:

```json
{
  "success": true,
  "data": {
    "documentId": "7bb46232-eb8d-40c8-ae0f-249776d0b650",
    "canDelete": true,
    "activeApplicationCount": 0,
    "recentTerminalApplicationCount": 0,
    "blockingStatus": null
  }
}
```

Retention rules:

- `SUBMITTED` and `OFFERED` are active blockers.
- `REJECTED` and `CANCELLED` block cleanup until their terminal timestamp is older than `terminalBefore`.
- Candidate-service only calls this after the candidate has already soft-deleted the CV.
- Existing application snapshots remain queryable until document-storage physically removes the CV document after retention.

### `PATCH /api/v1/recruiter/applications/:id/status`

Summary: Mark an application as offered or rejected.

Auth:

- Required
- Roles: `RECRUITER`

Request body:

| Field    | Type   | Required | Note                    |
| -------- | ------ | -------- | ----------------------- |
| `status` | enum   | Yes      | `OFFERED` or `REJECTED` |
| `note`   | string | No       | Max 2000 chars          |

```json
{
  "status": "OFFERED",
  "note": "Candidate is suitable for interview."
}
```

Success response: application response object with updated status.

Errors:

| Status | Meaning                                     |
| ------ | ------------------------------------------- |
| 400    | Request body invalid                        |
| 401    | Missing/invalid access token                |
| 403    | User role is not allowed                    |
| 404    | Application not found                       |
| 409    | Application cannot move to requested status |

## Events

### Local startup and null-only matching snapshots

Swagger generation during local startup requires explicit primitive metadata for
the null-only `UpdateApplicationMatchSnapshotDto.matchScore` and `matchLevel`
fields. Their documented `number`/`string` types support nullable OpenAPI schemas;
the request contract remains `scoringStatus: "NOT_AVAILABLE"` with both fields
explicitly `null`. Numeric scores, string levels, and omitted fields are rejected
by the existing validation. Swagger stays enabled; no scoring behavior changes.

Application-service publishes:

| Routing key                 | When                                           |
| --------------------------- | ---------------------------------------------- |
| `application.submitted`     | After a successful application submit          |
| `application.stage-changed` | After offer, reject, or cancellation |

Application-service consumes:

| Routing key                          | Behavior                                                                    |
| ------------------------------------ | --------------------------------------------------------------------------- |
| `job.unpublished`                    | No-op for existing applications; recruiters may still process them          |
| `job.closed`                         | Active `SUBMITTED`/`OFFERED` applications are moved to `CANCELLED`          |
| `candidate.profile-snapshot-changed` | Updates candidate name/email/phone/avatar snapshot on existing applications |


## AI2 current-plan binding

AI2 single-score/pool reads now verify current JD/plan before returning READY. No HR plan (`UNPREPARED` with null plan/content) is supported normally for unchanged whole-source scores. Confirmed v2 query observations require the matching `M1_REQUIREMENT_OBSERVATIONS_V1`/schema/content-hash triple, without a whole-query-v1 identity restriction. Legacy scores without a stored plan hash cannot establish compatibility with an active HR plan; stale/missing bindings return unavailable. Failed current-plan reads are distinct from absence of a plan. Pools retain all active eligible applications, reject duplicate candidates/partial/ineligible pools; invalid pool size400/inactive requested application409. READY API reads now require `CURRENT_CV_REVALIDATED_AT_CHECK_TIME`/`currentCvRevalidated=true` with sourceCheckedAt. Matching rereads the active owned PARSED CV and its latest saved parse, reconstructs it using the same parsed-CV converter and compares the stored matching snapshot digest. Changed/missing/unreadable source makes the score unavailable and the complete pool empty (`CURRENT_CV_CHANGED`/`CURRENT_CV_UNAVAILABLE`). Historical/nonready projections may remain `STORED_MATCHING_SNAPSHOT_ONLY`/false. This is a point-in-time check, not atomic/continuous freshness or a check that the original storage object is retrievable. AI2-only upstream timeout is15s; other client calls retain their configured budget. No provider, new matching or candidate rejection occurs on these read endpoints.
