# Repository Guidelines

## Project Structure & Module Organization

Yubi App is split into a Go backend and a Next.js frontend. Backend source lives in `backend/`: `cmd/server` starts the API, `cmd/*` contains batch/tools, and `internal/` follows Clean Architecture (`domain`, `usecase`, `repository`, `infra`, `interfaces/http`), with configuration and logging in `platform/` and cross-cutting helpers in `shared/`. Database, cache, and storage implementations live under `infra/`; import boundaries are tested in `internal/architecture/`. Backend tests are colocated as `*_test.go`.

Frontend source lives in `frontend/src/`. App Router routes are under `app/`, feature modules under `features/`, shared UI under `components/`, shared hooks and utilities under `lib/`, and API client setup under `lib/api/`. Static assets belong in `frontend/public/`. The API contract is `openapi/openapi.yaml`; generated files live in `backend/internal/gen/openapi/` and `frontend/src/lib/api/generated/`.

## Build, Test, and Development Commands

All standard commands run in Docker containers. Copy env files first:

```bash
cp backend/.env.example backend/.env
cp frontend/.env.sample frontend/.env
make up PLATFORM=arm64   # Apple Silicon; use make up for amd64
make migrate
make seed
```

Useful commands:

- `make be-test` runs Go tests.
- `make be-fmt` formats backend code with `go fmt`.
- `make be-lint` runs `staticcheck`.
- `make fe-lint` runs ESLint.
- `make fe-fmt` formats frontend code with Prettier.
- `make fe-ci` runs frontend lint, import boundary check, format check, typecheck, and build.
- `make be-generate-api` and `make fe-generate-api` regenerate code from OpenAPI.

## Coding Style & Naming Conventions

Keep backend changes aligned with existing Clean Architecture boundaries: business rules in `usecase`/`domain`, DB access behind the interfaces in `repository` (implemented in `infra/persistence`), HTTP concerns in `interfaces/http`. Use Go naming conventions and `go fmt`.

Frontend code uses TypeScript, React Server Components where appropriate, feature-scoped hooks such as `use-episodes-query.ts`, and shared primitives from `frontend/src/components/ui`. Use Prettier and ESLint; avoid hand-editing generated API files.

## Testing Guidelines

Add focused Go tests next to changed backend code using `*_test.go`. Run `make be-test` before submitting backend changes. Frontend currently relies on linting, formatting, typechecking, and build checks via `make fe-ci`; add tests only if introducing a test framework or matching an existing local pattern.

## Commit & Pull Request Guidelines

Always use English Conventional/Semantic Commit messages for this repository. Valid examples include `feat: ...`, `fix: ...`, `chore: ...`, `docs: ...`, `test: ...`, and `refactor: ...`. PR titles should follow the same style, for example `feat(backend): add episode export`.

### Public Repository Safety

This GitHub repository is **public**. Treat every commit, branch name, commit message, PR, and issue as published permanently. These rules apply to all agents and all worktrees.

- Commit or push only when the user explicitly asks.
- Never commit secrets: private keys, certificates, tokens, API keys, passwords, OAuth client secrets, credentialed connection strings, or `.env` files. Use obvious placeholders in samples, docs, and tests.
- Never commit the user's personal information: real name, personal email address, phone number, postal address, home-directory paths such as `/Users/<name>/...`, private hostnames or IP addresses, or personal data in logs, screenshots, PDFs, and file metadata. The configured GitHub username and noreply commit address are allowed.
- Stage files by explicit path only: `git add -- path/to/file1 path/to/file2`. Do not use `git add .`, `git add -A`, `git add -u`, `git add <directory>`, globs, or `git commit -a`. Do not use `git add -f` to bypass `.gitignore`.
- Before every commit, run `git status --short`, `git diff --cached --name-only`, and `git diff --cached`. Confirm that only intended files are staged and read the full staged diff for secrets and personal information.
- Before every commit, confirm that `git config user.email` is a GitHub noreply address.
- Before every push, review all outgoing commits, including their messages and author details, with `git log -p --format=fuller origin/main..HEAD`. Removing a secret in a later commit does not remove it from history.
- If something suspicious is found, stop and tell the user without repeating the secret value. If a secret was already pushed, tell the user immediately so it can be revoked; do not rewrite history without approval.

#### Automated check

`checks/check-public-safety.mjs` runs last in `.husky/pre-commit` on staged content, and in CI on every commit of a pull request. It blocks private keys, common token formats, credentialed URLs, `.env` and key files, home-directory paths, and real values for secret-like keys in env templates such as `.env.example`. File names are checked too. The local hook also blocks a non-noreply author or committer email; CI only warns about it. It reports the file, line, and rule name, never the matched value.

A pull request can change both the workflow and the check that judges it, so CI does not stop a deliberate bypass. Changes to `checks/`, `.husky/`, and `.github/workflows/` need human review.

Activate the hook once per clone; the setting covers all worktrees: `git config core.hooksPath .husky`. It requires Node.js on the host.

The check is a safety net, not a replacement for reading the staged diff: it cannot recognize every secret or kind of personal information, and local hooks can be skipped. A hook also cannot see how files were staged, so staging by explicit path is a written rule that nothing enforces.

### Working Documents and Pull Requests

Do not stage or commit in-progress design/specification review documents, such as files under `docs/superpowers/specs/` or `docs/superpowers/plans/`, unless the user explicitly asks to commit them. Treat these documents as working notes for review by default.

PRs should explain what changed and why, link related issues, include screenshots for UI changes, mention migrations or generated code, and confirm relevant checks passed.

## Security & Configuration Tips

Do not commit `.env` files or secrets. The frontend signs in with Google, but the backend trusts identity headers such as `X-User-ID`; do not treat this as production-grade security. For API changes, edit `openapi/openapi.yaml` first, regenerate both clients, and review generated diffs.
