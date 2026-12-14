# Chapter 2: PostgreSQL Storage & AbstractModel

## 2.1 Purpose

The storage subsystem provides named PostgreSQL pools, parameterized query execution, transaction boundaries, and a persistence base class with an optional Redis L2 cache. It never creates tables for a caller: each model owns its DDL inside its static `init()`.

## 2.2 Pool Architecture

```mermaid
flowchart TD
  App[Application] -->|initDatabase or initPool| Registry[DatabasePoolManager]
  Registry -->|creates| Pool[pg.Pool]
  Pool --> Conn1[Connection]
  Pool --> Conn2[Connection]
  App -->|query| Registry
  App -->|transaction| Registry
  Registry -->|BEGIN / COMMIT / ROLLBACK| Pool
  Pool --> DB[(PostgreSQL)]
```

Pools live until the caller closes them. No environment variable and no idle timer changes their lifecycle.

## 2.3 Pool Configuration

`initPool(name, config)` and `initDatabase(config)` accept a PostgreSQL connection URL or an options object.

| Field | Type | Required | Rule |
| --- | --- | --- | --- |
| `host` | string | object form: yes | Non-empty. |
| `database` | string | object form: yes | Non-empty. |
| `user` | string | object form: yes | Non-empty. |
| `port` | integer | no | 1 to 65535; defaults to `5432`. |
| `password` | string | no | String when present; never logged. |
| `max` | integer | no | Positive; forwarded to `pg.Pool`. |
| `idleTimeoutMillis` | integer | no | Zero or greater. |
| `connectionTimeoutMillis` | integer | no | Positive. |
| `ssl` | boolean or object | no | Forwarded to `pg.Pool`. |

Options not listed here are forwarded to `pg.Pool` unchanged. Connection strings must use the standard PostgreSQL URL scheme.

## 2.4 API Reference

| Export | Signature | Behaviour |
| --- | --- | --- |
| `DatabasePoolManager.initPool` | `(name = 'default', config) => Pool` | Registers a named pool. |
| `DatabasePoolManager.getPool` | `(name = 'default') => Pool` | Returns a registered pool or throws. |
| `DatabasePoolManager.closePool` | `(name = 'default') => Promise<void>` | Ends and unregisters one pool. |
| `DatabasePoolManager.closeAll` | `() => Promise<void>` | Ends every registered pool. |
| `DatabasePoolManager.has` | `(name) => boolean` | Registry membership. |
| `DatabasePoolManager.query` | `(text, params = [], poolName = 'default') => Promise<QueryResult>` | Runs a parameterized statement. |
| `DatabasePoolManager.transaction` | `(callback, poolName = 'default') => Promise<*>` | Runs the callback between `BEGIN` and `COMMIT`. |
| `initDatabase` | `(config) => Pool` | Default pool shorthand. |
| `getDatabase` | `() => Pool` | Default pool lookup. |
| `query` | `(text, params = []) => Promise<QueryResult>` | Default pool shorthand. |
| `transaction` | `(callback) => Promise<*>` | Default pool shorthand. |

## 2.5 Query Execution

1. `text` must be a non-empty string and `params` must be an array; both are validated before a connection is acquired.
2. The pool executes `pool.query(text, params)`.
3. Queries slower than 1000 ms are logged at `warn` with the pool name and statement.
4. Failures are logged at `severe` with the original cause and rethrown unchanged.

## 2.6 Transaction Boundaries

```mermaid
sequenceDiagram
  participant Caller
  participant Manager as DatabasePoolManager
  participant Client as pg.PoolClient
  participant DB as PostgreSQL

  Caller->>Manager: transaction(callback)
  Manager->>Client: connect()
  Manager->>DB: BEGIN
  Manager->>Caller: callback(client)
  alt callback succeeds
    Manager->>DB: COMMIT
    Manager-->>Caller: callback result
  else callback throws
    Manager->>DB: ROLLBACK
    Manager-->>Caller: original error
  end
  Manager->>Client: release()
```

Every statement inside the callback must use the supplied `client`. A callback that never touches the client is still committed as an empty transaction. When `ROLLBACK` itself fails, the manager raises `AggregateError` containing both the work failure and the rollback failure, then releases the client.

## 2.7 AbstractModel Contract

`AbstractModel` supplies the persistence primitives; subclasses supply the schema and the SQL.

| Member | Kind | Contract |
| --- | --- | --- |
| `static database` | pool | Required before construction. |
| `static redis` | client | Required for cache reads and writes. |
| `static init()` | abstract async | Must be overridden; creates tables. |
| `static cacheKey(id)` | static | Returns `ModelName:id` after validating `id`. |
| `static getFromCache(id)` | static async | Returns the parsed payload or `null` on a miss. |
| `static invalidateCache(id)` | static async | Deletes the key. |
| `static resetInitialization()` | static | Clears database and Redis bindings. |
| `constructor()` | instance | Throws when the subclass has no database binding. |
| `save()` | abstract async | Must be overridden with a parameterized write. |
| `delete()` | abstract async | Must be overridden with a parameterized delete. |
| `toJSON()` | instance | Public enumerable fields; keys starting with `_` are omitted. Subclasses with external contracts override it. |
| `cache(ttlSeconds = 1800)` | instance async | Writes `toJSON()` under `EX ttlSeconds`. |
| `invalidate()` | instance async | Deletes the current entity key. |

Cache keys are namespaced by class name, so two models that share an identifier value never collide.

## 2.8 Cache Payload

`cache()` stores the JSON encoding of `toJSON()`. `getFromCache()` parses it and fails when the stored value is not valid JSON; a corrupt entry is never treated as a miss.

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$id": "https://velozitty.com/schema/commons/model-cache.schema.json",
  "title": "AbstractModelCachePayload",
  "type": "object",
  "additionalProperties": true
}
```

## 2.9 Error Matrix

| Trigger | Error | Message |
| --- | --- | --- |
| Pool name is not a non-empty string | `TypeError` | `pool name must be a non-empty string` |
| Config is neither object nor string | `TypeError` | `config must be an object or connection string` |
| Connection string is not a valid URL | `TypeError` | `config must be a valid connection URL` |
| URL uses another scheme | `TypeError` | `config connection string must use the ... scheme` |
| Missing object host, database, or user | `TypeError` | Field-specific message. |
| Port, pool size, or timeout outside range | `RangeError` | Field-specific message. |
| Duplicate pool registration | `Error` | `Database pool "<name>" is already initialized` |
| Lookup or close on a missing pool | `Error` | `Database pool "<name>" has not been initialized` |
| Empty SQL statement | `TypeError` | `text must be a non-empty SQL string` |
| Non-array parameters | `TypeError` | `params must be an array` |
| Transaction callback is not a function | `TypeError` | `callback must be a function` |
| Rollback fails after a work failure | `AggregateError` | `Transaction failed and rollback failed on pool "<name>"` |
| Model constructed without a database | `Error` | `subclass <Name> must declare a static database client` |
| Cache access without Redis binding | `Error` | `subclass <Name> must declare a static redis client` |
| Cache TTL is not a positive integer | `TypeError` | `ttlSeconds must be a positive integer` |
| Cache read finds malformed JSON | `SyntaxError` | Native `JSON.parse` error propagated. |
