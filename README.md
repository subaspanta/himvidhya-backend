# HimVidhya API

This is the backend of HimVidhya, a private online classroom for teachers and
students. It handles accounts, class membership, announcements, comments, and
study materials, and decides who may see or change each of them.

The web application is in
[himvidhya-frontend](https://github.com/subaspanta/himvidhya-frontend). Its
README introduces the whole project, including the system overview and the main
user flows. This document covers the API.

**Contents:** [Architecture](#architecture) ·
[Data model](#data-model) ·
[Security](#security) ·
[Endpoints](#endpoints) ·
[Run it locally](#run-it-locally) ·
[Development](#development)

**Built with:** Node.js 24, Express 4, MongoDB with Mongoose, Zod, MinIO or any
S3-compatible storage, Winston, Jest, and Supertest.

## Architecture

Every request passes through the same layers. Each layer has one job, so rules
are easy to find and test.

```mermaid
flowchart TB
    REQ(["Request"]) --> R["Route"]
    R --> MW

    subgraph MW["Middleware"]
        direction LR
        AU["Log-in check"]
        RO["Role check"]
        RL["Rate limit"]
        VA["Zod validation"]
    end

    MW --> C["Controller<br/>HTTP only"]
    C --> S["Service<br/>business rules"]
    S --> G["Guards<br/>class owner, member,<br/>or archived"]
    S --> M["Mongoose model"]
    M --> DB[("MongoDB")]
    S --> ST[("MinIO or S3")]

    MW -. "error" .-> EH["Error handler"]
    S -. "error" .-> EH
```

Each route uses only the middleware it needs. Services throw typed errors, and
one handler turns them into responses. Successful JSON responses share one
shape:

```json
{
  "success": true,
  "message": "Classes retrieved",
  "data": {},
  "timestamp": "2026-01-01T00:00:00.000Z"
}
```

### Join requests

Two people can act on the same request at the same moment, so the database makes
the final decision:

```mermaid
stateDiagram-v2
    [*] --> pending: student enters class code
    pending --> approved: owner approves
    pending --> rejected: owner rejects
    approved --> [*]: membership becomes active
    rejected --> [*]: student may ask again
```

- A request changes only if it is still pending. If one teacher action wins, the
  other receives `409 Conflict`.
- A unique partial index allows one pending request per student and class.
- If saving the membership fails after an approval, the request returns to
  pending so that the teacher can try again.

### File transfers

```mermaid
sequenceDiagram
    participant B as Browser
    participant A as API
    participant S as Storage
    participant D as MongoDB

    B->>A: Request an upload link
    A->>A: Check owner, type, and size
    A-->>B: Signed link and storage key
    B->>S: PUT file
    B->>A: Confirm upload
    A->>S: HEAD file
    A->>D: Save metadata
    A-->>B: Saved file, without its storage key
    B->>A: Request a download link
    A->>D: Check active membership
    A-->>B: Signed link
    B->>S: GET file
```

Links expire after 5 minutes. Allowed types are PDF, DOC, DOCX, PPT, PPTX, XLS,
XLSX, PNG, JPG, and JPEG, up to 25 MB each.

There are two kinds of files:

- **Materials** are the searchable class library, for resources students need
  again.
- **Post attachments** belong to one announcement. A post can have up to 10
  files, links, or YouTube videos.

## Data model

```mermaid
erDiagram
    USERS ||--o{ CLASSES : "owns"
    USERS ||--o{ CLASS_MEMBERS : "is member through"
    CLASSES ||--o{ CLASS_MEMBERS : "has"
    USERS ||--o{ JOIN_REQUESTS : "sends"
    CLASSES ||--o{ JOIN_REQUESTS : "receives"
    CLASSES ||--o{ POSTS : "contains"
    USERS ||--o{ POSTS : "writes"
    POSTS ||--o{ ATTACHMENTS : "embeds"
    POSTS ||--o{ COMMENTS : "has"
    USERS ||--o{ COMMENTS : "writes"
    CLASSES ||--o{ MATERIALS : "contains"
    USERS ||--o{ MATERIALS : "uploads"

    USERS {
        string email UK
        string passwordHash
        string role "teacher or student"
    }
    CLASSES {
        string name
        string joinCode UK
        ObjectId owner FK
        string status "active or archived"
    }
    CLASS_MEMBERS {
        ObjectId classId FK
        ObjectId userId FK
        string status "active, left, or removed"
    }
    JOIN_REQUESTS {
        ObjectId class FK
        ObjectId user FK
        string status "pending, approved, or rejected"
    }
    POSTS {
        ObjectId classId FK
        ObjectId authorId FK
        boolean isPinned
        date deletedAt
    }
    ATTACHMENTS {
        string type "file, link, or youtube"
        string storageKey "hidden in read responses"
    }
    COMMENTS {
        ObjectId postId FK
        ObjectId authorId FK
        date deletedAt
    }
    MATERIALS {
        ObjectId classId FK
        string title
        string storageKey "hidden in read responses"
    }
```

- The class owner is stored on the class and has no `CLASS_MEMBERS` record.
- A student has one membership record per class. Leaving or being removed
  changes its status, so the history is kept.
- Deleted posts and comments are marked with `deletedAt` rather than erased.
- Posts, comments, and materials are loaded in pages with cursors.

## Security

| Area            | Protection                                                                                      |
| --------------- | ----------------------------------------------------------------------------------------------- |
| Passwords       | Stored as bcrypt hashes                                                                         |
| Sessions        | HTTP-only cookies: a 15-minute access token and a 7-day refresh token limited to the refresh endpoint |
| Password change | Ends every session that started before the change                                                |
| Reset codes     | Stored as hashes, valid for 10 minutes, limited to 5 wrong tries, and usable once                |
| Permissions     | Role checks on routes, then ownership and membership checks in services                          |
| Input           | Request bodies validated with Zod                                                               |
| Files           | Private bucket, short-lived links, and storage keys left out of read responses                  |
| Abuse           | Rate limits per user, so a shared school network is not blocked, with extra limits per account for sign-in and reset codes |

## Endpoints

All paths start with `/api/v1`. "Member" means the class owner or an active
student member.

### Accounts

| Method | Path                    | Access    | Purpose                            |
| ------ | ----------------------- | --------- | ---------------------------------- |
| POST   | `/auth/register`        | Public    | Create a teacher or student account |
| POST   | `/auth/login`           | Public    | Log in                             |
| POST   | `/auth/refresh-token`   | Refresh cookie | Renew the access token        |
| POST   | `/auth/logout`          | Logged in | Log out                            |
| POST   | `/auth/forget-password` | Public    | Email a reset code                 |
| POST   | `/auth/verify-otp`      | Public    | Check a reset code                 |
| POST   | `/auth/reset-password`  | Public    | Set a new password with a code     |
| POST   | `/auth/change-password` | Logged in | Change the password; signs out other devices |
| GET    | `/auth/me`, `/users/me` | Logged in | Get the current user               |
| PATCH  | `/users/me`             | Logged in | Change your own name               |

### Classes and membership

| Method | Path                                    | Access    | Purpose                        |
| ------ | --------------------------------------- | --------- | ------------------------------ |
| POST   | `/classes`                              | Teacher   | Create a class                 |
| GET    | `/classes`                              | Logged in | List my classes; `?q=` searches name and subject |
| GET    | `/classes/:id`                          | Member    | Get class details              |
| PATCH  | `/classes/:classId`                     | Owner     | Edit a class                   |
| POST   | `/classes/:classId/archive`             | Owner     | Make a class read-only         |
| POST   | `/classes/:classId/restore`             | Owner     | Make it active again           |
| POST   | `/classes/:classId/join-code/regenerate` | Owner    | Replace the join code          |
| POST   | `/classes/join`                         | Student   | Ask to join with a code        |
| GET    | `/classes/requests`                     | Teacher   | List join requests             |
| GET    | `/classes/requests/count`               | Teacher   | Count join requests            |
| PATCH  | `/classes/requests/:requestId/approve`  | Owner     | Approve a request              |
| PATCH  | `/classes/requests/:requestId/reject`   | Owner     | Reject a request               |
| GET    | `/classes/:classId/members`             | Member    | List members                   |
| DELETE | `/classes/:classId/members/me`          | Student   | Leave a class                  |
| DELETE | `/classes/:classId/members/:userId`     | Owner     | Remove a student               |

### Posts and comments

| Method       | Path                                                    | Access  | Purpose                        |
| ------------ | ------------------------------------------------------- | ------- | ------------------------------ |
| GET          | `/classes/:classId/posts`                               | Member  | List posts                     |
| POST         | `/classes/:classId/posts`                               | Owner   | Create a post                  |
| POST         | `/classes/:classId/posts/attachment-upload-url`         | Owner   | Get an attachment upload link  |
| DELETE       | `/classes/:classId/posts/attachment-upload-url`         | Owner   | Discard an unused upload       |
| GET          | `/posts/:postId`                                        | Member  | Get a post                     |
| PATCH/DELETE | `/posts/:postId`                                        | Author  | Edit or delete a post          |
| POST/DELETE  | `/posts/:postId/pin`                                    | Owner   | Pin or unpin a post            |
| GET          | `/posts/:postId/attachments/:attachmentId/download-url` | Member  | Get an attachment download link |
| GET/POST     | `/posts/:postId/comments`                               | Member  | List or add comments           |
| PATCH        | `/comments/:commentId`                                  | Author  | Edit a comment                 |
| DELETE       | `/comments/:commentId`                                  | Author or owner | Delete a comment               |

### Materials

| Method       | Path                                    | Access | Purpose                          |
| ------------ | --------------------------------------- | ------ | -------------------------------- |
| GET          | `/classes/:classId/materials`           | Member | List and search materials        |
| POST         | `/classes/:classId/materials/upload-url` | Owner | Get an upload link               |
| POST         | `/classes/:classId/materials`           | Owner  | Confirm an upload and save it    |
| GET          | `/materials/:materialId`                | Member | Get material details             |
| GET          | `/materials/:materialId/download-url`   | Member | Get a download link              |
| POST         | `/materials/:materialId/replace-url`    | Owner  | Get a link for a replacement file |
| PATCH/DELETE | `/materials/:materialId`                | Owner  | Edit or delete a material        |

`GET /health` and `GET /api/v1/health` report whether the API and database are
available.

## Run it locally

You need Node.js 24, npm 11, and Docker.

1. Install dependencies and create the environment file:

   ```bash
   npm ci
   cp .env.example .env
   ```

2. Set the required values in `.env`:

   ```env
   PORT=5000
   MONGODB_URI=mongodb://localhost:27017/himvidhya
   JWT_ACCESS_SECRET=replace_with_a_long_random_value
   JWT_REFRESH_SECRET=replace_with_a_different_long_random_value
   ACCESS_TOKEN_EXPIRES_IN=15m
   REFRESH_TOKEN_EXPIRES_IN=7d
   CLIENT_URL=http://localhost:3000
   ```

   See `.env.example` for the storage and logging settings. Password reset
   emails also need `EMAIL_SENDER_USER` and `EMAIL_SENDER_PASSWORD`.

   When the API runs behind a proxy or load balancer, set `TRUST_PROXY_HOPS`
   to the number of proxies, usually `1`. Without it, every visitor appears to
   have the proxy's address and shares one rate limit. Leave it unset locally.

3. Start MongoDB and MinIO in Docker, then the API:

   ```bash
   docker compose up -d mongo minio minio-init
   npm run dev
   ```

The API runs at `http://localhost:5000/api/v1` and the MinIO console at
`http://localhost:9001`. Do not start the Compose `server` service at the same
time, because both would use port 5000.

### Other Docker options

| Goal                                         | Command                                                              |
| -------------------------------------------- | -------------------------------------------------------------------- |
| API, MongoDB, and MinIO in Docker            | `docker compose up -d`                                               |
| Everything, with the web app in `../client`  | `docker compose --profile fullstack up -d`                           |
| Everything, with the web app somewhere else  | `CLIENT_PATH=../himvidhya-frontend docker compose --profile fullstack up -d` |
| Follow the API logs                          | `docker compose logs -f server`                                      |
| Stop everything                              | `docker compose down`                                                |

### Demo data

With MongoDB and MinIO running, add sample classes and accounts:

```bash
npm run seed:demo
```

| Role    | Email                        | Password          |
| ------- | ---------------------------- | ----------------- |
| Teacher | `demo.teacher@himvidhya.app` | `DemoTeacher123!` |
| Student | `demo.student@himvidhya.app` | `DemoStudent123!` |

You can run the command again to reset the two demo classes and their content.
Other data is not changed. It is blocked in production unless
`ALLOW_DEMO_SEED=true` is set. These passwords are public, so never use them for
a real account.

## Development

### Project structure

```text
config/         Database, JWT, and storage setup
controllers/    HTTP requests and responses
middleware/     Login, roles, validation, rate limits, and errors
models/         Mongoose schemas and indexes
routes/         Endpoint definitions
schemas/        Zod request schemas
services/       Business rules, with permission guards in services/guards/
scripts/        Command-line tasks
tests/          Jest tests
utils/          Responses, cursors, email, and error types
```

### Scripts

| Command               | Purpose                                   |
| --------------------- | ----------------------------------------- |
| `npm run dev`         | Start the API and restart on changes      |
| `npm start`           | Start the API                             |
| `npm run seed:demo`   | Create or reset the demo data             |
| `npm test`            | Run the tests                             |
| `npm run lint`        | Run ESLint                                |
| `npm run typecheck`   | Check types in the JavaScript code        |
| `npm run health:deps` | Audit dependencies and list outdated ones |

Tests send real HTTP requests to the app and use a temporary in-memory MongoDB,
so they need no running database.

Before opening a pull request, run:

```bash
npm run lint && npm run typecheck && npm test
```
