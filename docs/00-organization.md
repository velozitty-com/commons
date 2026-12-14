# Chapter 0: Organization

## 0.1 Purpose

`@velozitty/commons` provides the foundation every Velozitty service shares: strict environment configuration, KSUID identifiers, named Redis pools with pub/sub, named PostgreSQL pools with transaction support and an `AbstractModel` persistence base, and a transactional SMTP client. It contains no domain logic, no route handlers, and no service-specific schema.

## 0.2 Package Identity

| Property | Value |
| --- | --- |
| Package name | `@velozitty/commons` |
| Entry point | `src/index.js` |
| Module type | ESM |
| Runtime | Node.js 20 or newer |
| License | MIT |

Runtime dependencies:

| Dependency | Role |
| --- | --- |
| `@velozitty/telemetry` | Structured logger used by every subsystem. |
| `ioredis` | Redis client used by the pool manager and pub/sub. |
| `pg` | PostgreSQL pool used by the storage subsystem. |
| `nodemailer` | SMTP transport used by the mailer. |

## 0.3 Directory Layout

| Path | Responsibility |
| --- | --- |
| `src/index.js` | Master barrel export for all subsystems. |
| `src/redis/pool.js` | Named Redis pool registry, pub/sub publishing, standalone clients. |
| `src/storage/pool.js` | Named PostgreSQL pool registry, query execution, transactions. |
| `src/storage/abstract-model.js` | Persistence base class with Redis-backed L2 cache. |
| `src/smtp/client.js` | Transactional SMTP client, template loading, profile registry. |
| `src/util/config.js` | Fail-fast environment reader. |
| `src/util/ksuid.js` | KSUID generation, parsing, and validation. |

## 0.4 Architectural Invariants

1. **Explicit configuration:** No module reads an environment variable on its own. Callers read configuration through `Config` and pass it in.
2. **Fail-fast validation:** Every public entry point validates names, identifiers, numbers, and payload shapes synchronously and throws `TypeError` or `RangeError` before touching a network resource.
3. **No silent fallbacks:** Missing pools, uninitialized profiles, unresolved template placeholders, and malformed cache payloads raise errors. Only genuine absences (`Config.optional`, a cache miss, an entity with no `id` for cache writes) return an empty value.
4. **Caller-owned lifecycle:** Every registry has explicit `init`, `get`, `close`, and `closeAll` operations. No idle timer closes a pool behind the caller's back.
5. **Structured observability:** Connection failures, slow queries, transaction rollbacks, mail delivery outcomes, and shutdown failures are logged through `@velozitty/telemetry` with the profile or pool name.
6. **Parameterized persistence:** Storage helpers never interpolate values into SQL. Callers supply placeholders and a parameter array.

## 0.5 Startup and Shutdown Order

```mermaid
sequenceDiagram
  participant App
  participant Config
  participant Redis
  participant Database
  participant SMTP

  App->>Config: read required variables
  Config-->>App: validated values
  App->>Redis: initRedis(config)
  App->>Database: initDatabase(config)
  App->>SMTP: SMTP.init(profile, config)
  Note over App: serve traffic
  App->>SMTP: SMTP.closeAll()
  App->>Database: DatabasePoolManager.closeAll()
  App->>Redis: RedisPoolManager.closeAll()
```

Initialization precedes every query or delivery. Shutdown runs in reverse dependency order so background work drains before the pools disappear.

## 0.6 Delivery Checklist

- [ ] Every required environment variable is read through `Config.get` or `Config.integer`.
- [ ] Every pool and SMTP profile is registered before its first use.
- [ ] Every SQL statement uses `$1..$n` placeholders.
- [ ] Every transaction is executed through `DatabasePoolManager.transaction`.
- [ ] Every shutdown path calls `closeAll` on the registries that were initialized.
