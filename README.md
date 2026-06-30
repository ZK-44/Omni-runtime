# Omni MVP

Omni is a multi-agent trusted execution platform. This repository is being built incrementally from an empty workspace.

## Current Scope

This first step only provides:

- Monorepo project structure
- Root workspace configuration
- `docker-compose.yml` for PostgreSQL and Redis
- Initial Prisma schema for Gateway, Scheduler, RBAC, Adapter, and Audit domains
- Baseline documentation

No business logic is implemented yet.

## Planned Modules

1. Gateway
2. Scheduler
3. OpenClaw Adapter
4. Codex Adapter
5. Claude Adapter
6. RBAC
7. Audit

## Repository Layout

```text
apps/
  api/            NestJS backend entrypoint
  web/            React + Vite frontend
packages/
  adapters/       Unified adapter contracts and provider implementations
  audit/          Audit domain module
  config/         Shared configuration
  contracts/      Shared types and DTO contracts
  rbac/           RBAC domain module
  scheduler/      Scheduler domain module
prisma/
  schema.prisma   Database schema
```

## Local Infrastructure

The local stack is defined in `docker-compose.yml`:

- PostgreSQL 16
- Redis 7

## Next Step

The next implementation step should start with the Gateway module, while preserving these constraints:

- All key operations must emit audit events
- RBAC checks must exist in both Gateway and Scheduler
- All adapters must conform to one unified interface
- Codex and Claude adapters start with mock executors and leave extension points for real CLI or SDK integration
