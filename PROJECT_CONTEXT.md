# PROJECT_CONTEXT — NexHire Backend

> Tài liệu ngữ cảnh kỹ thuật tổng quan cho repository `nexhire-BE`, tổng hợp trực tiếp từ mã nguồn, cấu hình và quy ước phát triển hiện hành.

Đọc [bản đồ dự án](docs/PROJECT_MAP.md) để tra luồng xuyên service, routing key và đường dẫn source. [API docs](api-docs/README.md) lập chỉ mục endpoint, còn [development rules](development-rules/README.md) tập hợp các quy ước khi sửa code.

## Đọc nhanh các thay đổi gần đây

| Khu vực | Hành vi hiện tại |
| --- | --- |
| Gateway | `POST /api/v1/applications` có timeout upstream 45 giây để Application kiểm tra snapshot, lưu đơn, phát event và khởi động bước chuẩn bị matching. [ProxyService](apps/gateway/src/proxy/proxy.service.ts) |
| Auth và Candidate | Đăng nhập Google điền tên tài khoản mới hoặc tên đang trống. Khi đọc hồ sơ ứng viên, Candidate điền tên từ Auth nếu hồ sơ còn trống và phát event cập nhật snapshot. Tên ứng viên đã nhập được ưu tiên. [Auth API](api-docs/auth-service.md) · [Candidate API](api-docs/candidate-service.md) |
| Đơn đã nộp và CV | CV xóa mềm được ẩn khỏi thư viện và không dùng cho đơn mới. Đơn đang hoạt động có thể retry parse tệp đã nộp còn được lưu giữ. Retry này chỉ cập nhật trạng thái parse. [CvService](apps/candidate-service/src/cv/cv.service.ts) |
| Matching và HR | Với yêu cầu kỹ năng chỉ ghi REST, M1 có thể giữ đoạn nhắc rõ REST API hoặc REST endpoint ở vị trí thứ ba trong danh sách bằng chứng. Điểm semantic dẫn đầu và trạng thái truy hồi dùng cho AI2 được giữ nguyên. Application lưu tóm tắt AI theo kết quả matching và ngôn ngữ. Usage `EVIDENCE_SUMMARY` có `parseRequestId=null` và lưu `metadata.matchingResultId`. [M1 runtime](apps/matching-service/app/matching/m1_runtime.py) · [Application API](api-docs/application-service.md) · [CV Parsing API](api-docs/cv-parsing-service.md) |
| Job | Module và route skill dictionary đã được gỡ. Migration `DropSkillDictionary` xóa các bảng tương ứng khi được áp dụng. [Job module](apps/job-service/src/job-service.module.ts) · [Migration](apps/job-service/src/migrations/1796300000000-DropSkillDictionary.ts) |

---

## 1. Tổng quan kiến trúc

NexHire Backend là hệ thống tìm việc và quản lý tuyển dụng (ATS) theo kiến trúc **Microservices** trong một **NestJS Monorepo**, kết hợp một service xử lý AI/Matching viết bằng **Python/FastAPI**. Hệ thống gồm **10 tiến trình logic** (1 API Gateway + 9 service nghiệp vụ/hỗ trợ), áp dụng mô hình **Database-per-Service** trên cùng một instance PostgreSQL local.

```mermaid
flowchart LR
  FE["Frontend (React/Vite)"] -->|HTTP /api/v1| GW["Gateway :3000"]
  subgraph NestJS["NestJS Services"]
    Auth["auth-service :3001"]
    Can["candidate-service :3002"]
    Co["company-service :3003"]
    Job["job-service :3004"]
    App["application-service :3005"]
    CV["cv-parsing-service :3006"]
    Not["notification-service :3008"]
    Doc["document-storage-service :3009"]
  end
  GW --> Auth & Can & Co & Job & App & CV & Not & Doc
  GW --> Match["matching-service (FastAPI) :3007"]
  App --> Job & Can & CV & Doc & Match
  Can --> Auth & Co & Job & App & CV & Match
  Job --> Co & Match
  Match --> Job & Can & CV
  Auth & Can & Co & Job & CV --> Doc
  Doc --> S3["MinIO / S3"]
  CV --> LLM["Gemini / OpenAI"]
  Not --> Auth & SMTP["SMTP / Telegram"]
  Auth & Can & Co & Job & App --> Redis["Redis 7"]
  Auth & Can & Co & Job & App & CV & Match & Not & Doc --> PG["PostgreSQL 18 (9 DBs)"]
  Auth & Can & Co & Job & App & CV & Match & Not --- RMQ["RabbitMQ 4 (nexhire.events)"]
```

### Danh sách Services & Trách nhiệm

| Service | Runtime | Port | Database sở hữu | Trách nhiệm cốt lõi |
| --- | --- | ---: | --- | --- |
| `gateway` | NestJS | 3000 | — | Reverse proxy `/api/v1/*`, xác thực JWT, dựng identity headers, rate limit, CORS, Swagger (`/api/docs`), dashboard tổng hợp. |
| `auth-service` | NestJS | 3001 | `auth_service_db` | Đăng ký/đăng nhập (email & Google OAuth), cấp/rotate/revoke JWT (Redis), xác thực email/reset mật khẩu (OTP), liên kết recruiter–company, quản trị user. |
| `candidate-service` | NestJS | 3002 | `candidate_service_db` | Hồ sơ ứng viên, quản lý CV (`NOT_PARSED` → `PARSING` → `PARSED`), CV templates/presets, saved jobs, followed companies, chuẩn bị & gợi ý việc làm. |
| `company-service` | NestJS | 3003 | `company_service_db` | Hồ sơ doanh nghiệp, xác minh giấy tờ pháp lý, trust score & lịch sử trust, quản lý tenant công ty. |
| `job-service` | NestJS | 3004 | `job_service_db` | Vòng đời tin tuyển dụng, revisions, kiểm duyệt (moderation), categories, JD requirement plan. |
| `application-service` | NestJS | 3005 | `application_service_db` | Nộp đơn, quản lý vòng tuyển dụng (ATS), lưu snapshot job/candidate/file, điều phối luồng parse & match, HR review workspace. |
| `cv-parsing-service` | NestJS | 3006 | `cv_parsing_service_db` | Parse CV bằng Gemini hoặc OpenAI, tóm tắt bằng chứng tuyển dụng, quản lý cấu hình và usage AI, import thiết kế CV template từ PDF. |
| `matching-service` | **FastAPI (Python)** | 3007 | `matching_service_db` | Hàng đợi DB `match_requests`, truy hồi bằng chứng AI1 (local M1 embeddings), JD plan helper, gợi ý việc làm, AI2 demo ranking (XGBRanker opt-in). |
| `notification-service` | NestJS | 3008 | `notification_service_db` | Thông báo in-app (PostgreSQL), gửi email qua SMTP (auth/lifecycle), monitor RabbitMQ queue & cảnh báo Telegram. |
| `document-storage-service` | NestJS | 3009 | `document_storage_service_db` | Gateway lưu trữ file (upload multipart, metadata, signed download URL, xóa object) làm việc với MinIO/S3. |

### Cơ chế giao tiếp

- **REST HTTP công khai (Client ↔ Gateway ↔ Services)**: Toàn bộ API đi qua Gateway prefix `/api/v1`. Gateway chạy `OptionalJwtAuthGuard`, trích xuất `sub`, `role`, `companyId` rồi truyền xuống service nội bộ qua header `x-user-id`, `x-user-role`, `x-company-id`, `x-request-id`.
- **Internal REST HTTP (Service ↔ Service)**: Giao tiếp đồng bộ dùng `@nestjs/axios` (Node) và `httpx` (Python). Các endpoint nội bộ dùng guard theo contract. Các route Matching FastAPI và các endpoint NestJS gắn `InternalServiceTokenGuard` kiểm tra header `x-internal-service-token`.
- **Message Queue bất đồng bộ (RabbitMQ — không dùng gRPC)**:
  - Exchange mặc định: `nexhire.events` (type `topic`, durable).
  - Các nhóm event chính: `cv.uploaded`, `cv.parsed`, `cv.parse-failed`, `matching.completed`, `application.submitted`, `application.stage-changed`, `application.cv-viewed`, `company.posting-snapshot-changed`, `job.published`/`unpublished`/`closed`, `job.review-*`, `auth.email-verification-requested`, `auth.password-reset-requested`, `user.lifecycle-changed`.
  - Độ tin cậy: Các queue nghiệp vụ trọng yếu dùng `setupReliableQueue` trong `@nexhire/infra` (`<exchange>.retry` với TTL 10s → tối đa 3 lần retry → `<exchange>.dlx` → `<queue>.dlq`).

---

## 2. Tech stack & Thư viện cốt lõi

| Nhóm | NestJS Services (9 apps) | Matching Service (Python) |
| --- | --- | --- |
| **Ngôn ngữ / Runtime** | TypeScript `5.6`, Node.js `22` (Docker) | Python `3.11` (`.venv` local / `/opt/matching-venv` Docker) |
| **Web Framework** | NestJS `10.4` (`@nestjs/platform-express`, Express `5.2`) | FastAPI `0.115`, Uvicorn `0.30.6` |
| **Database & ORM** | PostgreSQL `18`, TypeORM `0.3.20`, `pg` `8.13` (`synchronize: false`) | PostgreSQL `18`, SQLAlchemy `2.0.35`, `asyncpg` `0.29`, raw SQL migrations |
| **Message Broker** | RabbitMQ `4`, `amqplib` `0.10`, `amqp-connection-manager` `4.1` | RabbitMQ `4`, `aio-pika` `9.4.3` |
| **Cache / Token Store** | Redis `7`, `ioredis` `5.4` | — |
| **Object Storage** | MinIO / S3 (`@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner`, `minio`) | — |
| **AI / ML** | `@google/generative-ai` `0.21`, OpenAI-compatible HTTP client | `sentence-transformers` `3.0.1` (AI1 M1), `xgboost` `2.1.4` (AI2 demo opt-in) |
| **Validation / Config** | `class-validator`, `class-transformer`, `joi`, `@nestjs/config` | `pydantic-settings` `2.5.2` |
| **Auth / Security / Docs** | `passport-jwt`, `@nestjs/jwt`, `bcrypt`, `helmet`, `@nestjs/throttler`, `@nestjs/swagger`, `@nestjs/terminus` | Custom `x-internal-service-token` dependency |
| **Email** | `@nestjs-modules/mailer`, `nodemailer` `9`, `handlebars` | — |

### Thư viện dùng chung trong Monorepo (`packages/*`)

- **`@nexhire/shared`** (`packages/shared/src`): Chỉ chứa contract và thành phần cross-cutting — enums (`UserRole`, `JobStatus`, `ApplicationStage`, ...), constants (`EVENTS`, `QUEUES`, `HEADERS`, `ERROR_CODES`), interfaces (`AuthUser`, `ParsedResume`, `EventEnvelope`, ...), DTO chuẩn (`ApiResponse`, `PaginationQueryDto`, `paginated`), decorators (`@Public`, `@Roles`, `@CurrentUser`, `@ApiSuccessResponse`), guards (`JwtAuthGuard`, `InternalAuthGuard`, `InternalServiceTokenGuard`, `RolesGuard`), `AllExceptionsFilter`, `ResponseInterceptor`, và helper `setupApp` / `logAppLinks`.
- **`@nexhire/infra`** (`packages/infra/src`): Chỉ chứa adapter hạ tầng — `BaseEntity` (UUID PK + timestamps + soft delete), `SnakeNamingStrategy`, `typeorm.factory`, `RedisModule`, `EventBusModule` / `EventPublisherService` / `rabbitmq-reliability`, `StorageModule` / `StorageService`, `infra.config`.
- **Chiều phụ thuộc bắt buộc**: `apps -> @nexhire/shared`, `apps -> @nexhire/infra`. **Cấm tuyệt đối** import chéo giữa các `apps/*`.

---

## 3. Cấu trúc thư mục chuẩn & Luồng dữ liệu chính

### Cấu trúc Monorepo

```text
nexhire-BE/
├── apps/
│   ├── gateway/                     # API Gateway (entry: src/main.ts)
│   ├── auth-service/                # NestJS service mẫu
│   ├── candidate-service/
│   ├── company-service/
│   ├── job-service/
│   ├── application-service/
│   ├── cv-parsing-service/
│   ├── matching-service/            # Runtime thật nằm ở app/, SQL ở migrations/, ML ở ml/
│   ├── notification-service/
│   └── document-storage-service/
├── packages/
│   ├── shared/src/                  # Contracts, guards, filters, interceptors, bootstrap
│   └── infra/src/                   # DB factory, Redis, RabbitMQ, S3/MinIO adapters
├── scripts/                         # Bootstrap local, migration, seed, matching launcher, Docker start
├── api-docs/                        # API contract cho FE & tài liệu event-bus
├── development-rules/               # 14 file quy ước code bắt buộc
├── docs/                            # PROJECT_MAP.md & tài liệu hand-off
├── test/test-flows/                 # Kịch bản tích hợp gọi HTTP API trực tiếp
├── docker-compose.yml               # Hạ tầng local: Postgres, RabbitMQ, Redis, MinIO
├── nest-cli.json                    # Khai báo monorepo (10 apps + 2 libs)
└── .env.example                     # Mẫu cấu hình môi trường đầy đủ
```

### Cấu trúc chuẩn của một NestJS Service (`apps/<service>/`)

```text
apps/<service>/
├── data-source.ts                   # TypeORM CLI DataSource trỏ tới DB riêng
├── tsconfig.app.json
├── Dockerfile
└── src/
    ├── main.ts                      # Gọi setupApp(app, { serviceName }) & logAppLinks()
    ├── <service>.module.ts          # Root module (Config, TypeORM, Health, Features, APP_GUARD)
    ├── config/                      # <service>.config.ts (registerAs) + env.validation.ts (Joi)
    ├── health/                      # /api/v1/health (@nestjs/terminus)
    ├── migrations/                  # <timestamp>-<Name>.ts
    ├── seeds/                       # *.seed.ts (nếu có)
    └── <feature>/
        ├── <feature>.module.ts
        ├── <feature>.controller.ts  # Thin controller, DTO validation, Swagger, Auth decorators
        ├── <feature>.service.ts     # Nghiệp vụ, ownership/tenancy check, transaction
        ├── dto/                     # Request/Response DTOs
        ├── entities/                # TypeORM entities kế thừa BaseEntity
        ├── events/                  # Publisher & consumers/
        └── test/                    # Unit tests (*.spec.ts)
```

### Luồng dữ liệu chính

1. **Luồng HTTP đồng bộ (Request → Response)**:
   `Client` → `Gateway` (`Helmet` → `CORS` → `Throttler` → `OptionalJwtAuthGuard` → inject `x-user-*` headers) → `Domain Controller` (`InternalAuthGuard` → `RolesGuard` → `ValidationPipe` whitelist/transform) → `Service` (kiểm tra ownership/companyId tenancy → xử lý nghiệp vụ & transaction → gọi Internal HTTP Client hoặc publish event nếu cần) → `TypeORM Repository / PostgreSQL` → `ResponseInterceptor` bọc `{ success: true, data, meta? }` (hoặc `AllExceptionsFilter` bọc `{ success: false, error, requestId }`).

2. **Luồng Event bất đồng bộ (RabbitMQ)**:
   `Producer Service` (sau khi commit DB) → `EventPublisherService` publish vào exchange `nexhire.events` → `Consumer` (đăng ký qua `setupReliableQueue`) → unwrap payload/envelope → gọi `Domain Service` (xử lý idempotent bằng dedupe key / processed marker) → `ack` (nếu lỗi → `retryOrDeadLetter` đẩy sang `.retry` TTL 10s, tối đa 3 lần trước khi sang `.dlq`).

3. **Luồng nghiệp vụ trọng tâm (Upload CV → Apply → Parse → Match)**:
   - Upload CV: `Candidate Service` đẩy file sang `Document Storage` (MinIO/S3), lưu CV ở trạng thái `NOT_PARSED`.
   - Ứng tuyển: `Application Service` lấy snapshot Job/Candidate, lưu đơn `SUBMITTED` và publish `application.submitted` (cho `Job` đếm số đơn và `Notification` tạo thông báo in-app).
   - Parse CV: `Application` dùng lại kết quả chuẩn hóa mới nhất nếu có. Khi cần parse hoặc parse lại, `Candidate` chuyển CV sang `PARSING` và publish `cv.uploaded` kèm signed URL. `CV Parsing` gọi Gemini/OpenAI, lưu kết quả và publish `cv.parsed` hoặc `cv.parse-failed`. Trong lúc chờ, trạng thái matching của đơn là `WAITING_FOR_CV_PARSE`.
   - Matching: Khi có `ParsedResume`, `Application` gọi `POST /matching/applications/:id/requests` (có `x-internal-service-token`) → `Matching FastAPI` ghi `match_requests` → background worker poll mỗi 3s (`FOR UPDATE SKIP LOCKED`, batch 5, tối đa 3 lần thử) → sinh kết quả `evidence-only-v1` → publish `matching.completed` → `Application` cập nhật snapshot.

---

## 4. Quy ước code (Coding Conventions)

### Đặt tên (Naming Conventions)
- **Files**: `kebab-case`, không dấu, hậu tố rõ vai trò: `.module.ts`, `.controller.ts`, `.service.ts`, `.entity.ts`, `.dto.ts`, `.enum.ts`, `.interface.ts`, `.guard.ts`, `.filter.ts`, `.interceptor.ts`, `.config.ts`, `.spec.ts`, `.e2e-spec.ts`. Migration: `<timestamp>-<PascalCaseName>.ts`.
- **Code**: `PascalCase` cho Class/Interface/Enum/Type (`CreateJobDto`, `ApplicationStage`); `camelCase` cho biến/hàm/property (boolean bắt đầu bằng `is`/`has`/`can`/`should`); `UPPER_SNAKE_CASE` cho hằng số, env key, enum member (`JobStatus.OPEN`). Entity là danh từ thuần (`Job`, `User`).
- **Database**: `snake_case`, tên bảng số nhiều (`users`, `applications`, `job_revisions`), khóa ngoại `<entity>_id`, index `idx_<table>_<cols>`, unique `uq_<table>_<cols>`.
- **Routes & Events**: Route `kebab-case` số nhiều dưới `/api/v1/...`. Routing key event dạng `<aggregate>.<event>` và custom headers phải khai báo tập trung trong `@nexhire/shared`.

### Xử lý lỗi (Error Handling) & Format Response
- **Ngoại lệ**: Luôn throw các subclass của NestJS `HttpException` kèm `{ code, message }` khi cần mã lỗi nghiệp vụ. Không throw chuỗi thô, không để `catch {}` rỗng, không làm rò rỉ stack trace/SQL/secrets ra client.
- **Error Codes**: Dùng hằng số `ERROR_CODES` trong `@nexhire/shared/constants/error-codes.ts` theo format `<DOMAIN>.<ERROR_KEY>` (VD: `AUTH.INVALID_CREDENTIALS`, `COMMON.VALIDATION_FAILED`). Frontend dựa vào `code` để i18n, không dựa vào `message`.
- **Success Envelope** (tự động qua `ResponseInterceptor`, dùng helper `paginated(items, total, page, limit)` khi phân trang):
  ```json
  {
    "success": true,
    "data": {},
    "meta": { "page": 1, "limit": 20, "total": 135 }
  }
  ```
- **Error Envelope** (tự động qua `AllExceptionsFilter`, FastAPI cũng trả tương thích cấu trúc `success: false, error: { code, message }`):
  ```json
  {
    "success": false,
    "error": {
      "code": "AUTH.INVALID_CREDENTIALS",
      "message": "Invalid email or password",
      "details": [{ "field": "", "issue": "..." }]
    },
    "requestId": "..."
  }
  ```

### Quy tắc viết Test
- **NestJS Unit Test**: Jest + `ts-jest` + `@nestjs/testing`, đặt tại `apps/<service>/src/<feature>/test/*.spec.ts`. Bắt buộc mock toàn bộ DB repository, HTTP client, AI provider, RabbitMQ, Redis, MinIO (không gọi mạng/DB thật). Target tối thiểu **70% line coverage** cho `*.service.ts`.
- **E2E & Integration**: `apps/<service>/test/*.e2e-spec.ts` (Supertest, chạy `npm run test:e2e`). Suite ghi PostgreSQL thật phải trỏ vào DB/role test riêng (VD: `HR_WORKSPACE_TEST_DB_URL`).
- **Manual API Flows**: Kịch bản đầu-cuối theo nghiệp vụ nằm trong `test/test-flows/*.ts`, chạy bằng `npm run test:script <path>` (có `npm run test:flows:preflight` để kiểm tra trước).
- **Python Matching Test**: `unittest` nằm trong `apps/matching-service/tests/`, chạy bằng `npm run matching:test`.

---

## 5. Những điểm cần lưu ý (Gotchas)

1. **Port PostgreSQL local là `5436`, không phải `5432`**: `docker-compose.yml` map `5436:5432` và `.env.example` đặt `DB_PORT=5436`, nhưng fallback trong code mặc định là `5432`. Thiếu env sẽ kết nối nhầm hoặc lỗi connection refused.
2. **Matching Service chạy Python/FastAPI nhưng vẫn còn khung NestJS cũ**:
   - `nest-cli.json` và `apps/matching-service/src/` vẫn tồn tại khung NestJS + `data-source.ts`, khiến `npm run db:all:run` chạy TypeORM qua cả `matching-service`.
   - Runtime thực tế (`npm run start:matching-service` và `Dockerfile`) chạy **FastAPI** và dùng bộ SQL migrations riêng trong `apps/matching-service/migrations/` (`001`–`004`) thông qua `npm run matching:migrate`.
   - Script `scripts/matching-service.js` hiện hardcode `--port 3007` khi chạy local (bỏ qua `MATCHING_SERVICE_PORT`).
3. **Runtime Matching chính trả `score = null` & AI1/AI2 là opt-in**:
   - Worker mặc định lưu kết quả `evidence-only-v1` với `scoringStatus=NOT_AVAILABLE` và các điểm fit / `matchLevel` đều là `null` (khác với một số mô tả cũ trong README).
   - AI1 local (`MATCHING_AI1_BACKEND=local_m1`) yêu cầu cấu hình đúng `MATCHING_AI1_MANIFEST_PATH` và `MATCHING_AI1_MANIFEST_SHA256`; gợi ý việc làm yêu cầu migration `004` + `MATCHING_JOB_RECOMMENDATIONS_ENABLED=true`.
   - AI2 demo (`MATCHING_AI2_DEMO_ENABLED=true`) cần cài thêm `requirements-ai2-demo.txt` (`xgboost`) và có đủ bộ artifact tại `MATCHING_AI2_DEMO_ARTIFACT_PATH`.
   - Python Settings mặc định tắt AI1/AI2. `.env.example` cấu hình bật cả hai và cần artifact tương ứng. AI2 trả điểm xếp hạng tương đối theo nhóm hồ sơ tương thích của tin. Launcher Docker/Render có thể tải artifact từ Hugging Face khi có `HF_MODEL_REPO_ID`.
4. **Ranh giới bảo mật Gateway ↔ Internal Services**:
   - Các service nội bộ tin tưởng header `x-user-id` / `x-user-role` / `x-company-id` qua `InternalAuthGuard`. **Không bao giờ** expose trực tiếp port `3001–3009` ra ngoài internet.
   - Gateway proxy có route `matching/*` nhưng chỉ gắn identity headers, trong khi các route FastAPI matching yêu cầu `x-internal-service-token`. Các luồng HR/Candidate đi gián tiếp qua `application-service` / `candidate-service` / `job-service`.
5. **Giới hạn Body Size 25MB chỉ bật ở 2 service**: Chỉ `gateway` và `candidate-service` tắt `bodyParser` mặc định để đặt `json`/`urlencoded` limit `25mb` (phục vụ CV canvas/template). Các service khác dùng giới hạn mặc định của Express.
6. **Quy tắc DB, Migration & Foreign Key**:
   - Luôn giữ `synchronize: false`; không bao giờ sửa migration đã apply; không tạo ORM relation xuyên DB (chỉ lưu UUID + snapshot).
   - Lệnh generate dùng tên ngắn (`npm run db:candidate:generate -- <Name>`), nhưng lệnh lint dùng tên đầy đủ kèm hậu tố (`npm run db:migration:lint -- candidate-service`).
   - Lưu ý 6 FK nội DB có ràng buộc chặt: xóa vật lý `users` hoặc `applications` sẽ `CASCADE` xóa `recruiter_company_links` / `application_progress_events`; xóa vật lý `categories` hoặc `companies` bị `RESTRICT` nếu còn `jobs`/`job_revisions` hoặc `verification_documents`/`trust_histories`.
7. **Quy tắc fallback của Storage & SMTP**:
   - Object storage ưu tiên bộ biến `STORAGE_*`; muốn dùng MinIO local (`MINIO_*`) thì phải để trống các biến `STORAGE_*`.
   - Email dùng `SMTP_HOST` và `SMTP_PORT`, mặc định Gmail port 587. Riêng `SMTP_USER` và `SMTP_PASS` có fallback tương ứng sang `MAILTRAP_SMTP_USER` và `MAILTRAP_SMTP_PASS`.
8. **Sai lệch tài liệu cũ & các phần stub**:
   - `notification-service` thực tế **có sở hữu DB** (`notification_service_db` cho thông báo in-app), dù README/rule cũ ghi là non-DB.
   - `web-push`, `hr-account`, và `token`/`permission` controller hiện là stub chưa triển khai đầy đủ; email template cho application đã có file `.hbs` nhưng chưa nối vào `email-events.consumer.ts`.
   - Script `npm run db:auth:seed` trong `package.json` truyền cú pháp cũ; chạy seed chuẩn bằng `npm run seed -- auth-role` (hoặc `admin-account`, `cv-template-presets`).
9. **Vận hành an toàn trong repo**:
   - Không đọc, sửa hoặc commit `.env`, `.env.local`, `.env.deploy` hay các API key bí mật. Dùng `.env.example` để đối chiếu; dùng `npm run start:local -- <script>` khi chạy với `.env.local`.
   - Tránh chạy `npm run lint` / `npm run format` ở root vì sẽ ghi lại toàn bộ repo; hãy chạy ESLint/Prettier trực tiếp trên danh sách file thay đổi.
