# Chapter 1: Redis Pools & Pub/Sub

## 1.1 Purpose

The Redis subsystem owns named connections and the published event envelope. A service registers one pool per logical role (default, cache, rate limiter, subscriber) and receives the same client on every lookup for the lifetime of the process.

## 1.2 Architecture

```mermaid
flowchart LR
  App[Application] -->|initRedis or initPool| Registry[RedisPoolManager]
  Registry -->|creates| Client[ioredis client]
  Client -->|commands| Redis[(Redis server)]
  App -->|publishEvent| Registry
  Registry -->|PUBLISH| Redis
  Redis -->|message| Sub[Subscriber client]
```

The registry is module-scoped: one process, one map per pool name. A second registration with the same name fails instead of leaking the previous connection.

## 1.3 Configuration Contract

`initPool(name, config)` and `initRedis(config)` accept either a connection URL or an options object.

| Field | Type | Required | Default | Rule |
| --- | --- | --- | --- | --- |
| `host` | string | object form: yes | none | Non-empty. |
| `port` | integer | no | `6379` | 1 to 65535. |
| `db` | integer | no | `0` | Zero or greater. |
| `username` | string | no | none | Forwarded to Redis ACL. |
| `password` | string | no | none | Never logged. |
| `tls` | boolean or object | no | none | Enables TLS; a `rediss://` URL also enables it. |
| `connectTimeout` | integer | no | `10000` | Milliseconds, positive. |
| `maxRetriesPerRequest` | integer | no | `1` | Zero or greater. |
| `retryStrategy` | function | no | backoff capped at 2000 ms | Caller-supplied reconnect policy. |

Connection string IDs must begin with `redis://` or `rediss://`.

## 1.4 Configuration Schema

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$id": "https://velozitty.com/schema/commons/redis-config.schema.json",
  "title": "RedisPoolConfig",
  "type": "object",
  "required": ["host"],
  "additionalProperties": true,
  "properties": {
    "host": { "type": "string", "minLength": 1 },
    "port": { "type": "integer", "minimum": 1, "maximum": 65535, "default": 6379 },
    "db": { "type": "integer", "minimum": 0, "default": 0 },
    "username": { "type": "string" },
    "password": { "type": "string" },
    "tls": { "type": ["boolean", "object"] },
    "connectTimeout": { "type": "integer", "minimum": 1, "default": 10000 },
    "maxRetriesPerRequest": { "type": "integer", "minimum": 0, "default": 1 }
  }
}
```

## 1.5 API Reference

| Export | Signature | Behaviour |
| --- | --- | --- |
| `RedisPoolManager.initPool` | `(name = 'default', config) => Redis` | Registers and connects a named pool. |
| `RedisPoolManager.getPool` | `(name = 'default') => Redis` | Returns a registered client or throws. |
| `RedisPoolManager.closePool` | `(name = 'default') => Promise<void>` | Quits and unregisters one pool. |
| `RedisPoolManager.closeAll` | `() => Promise<void>` | Closes every registered pool. |
| `RedisPoolManager.has` | `(name) => boolean` | Registry membership. |
| `RedisPoolManager.publishEvent` | `(channel, event, poolName = 'default') => Promise<number>` | Publishes a timestamped JSON envelope; returns subscriber count. |
| `RedisPoolManager.createClient` | `(config, label = 'standalone') => Redis` | Opens an unregistered client for blocking or dedicated subscriptions. |
| `initRedis` | `(config) => Redis` | Default pool shorthand. |
| `getRedis` | `() => Redis` | Default pool lookup. |
| `publishEvent` | `(channel, event) => Promise<number>` | Default pool shorthand. |
| `createRedisClient` | `(config, label) => Redis` | Standalone client shorthand. |

## 1.6 Event Envelope

`publishEvent` serializes the caller fields plus a `timestamp`:

```json
{
  "entity": "user",
  "id": "usr.0o5f9m1c8a2b4d6e8f0g2h4i6j",
  "action": "created",
  "timestamp": "2026-12-13T18:00:00.000Z"
}
```

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$id": "https://velozitty.com/schema/commons/redis-event.schema.json",
  "title": "RedisEventEnvelope",
  "type": "object",
  "required": ["timestamp"],
  "properties": {
    "timestamp": { "type": "string", "format": "date-time" }
  },
  "additionalProperties": true
}
```

Caller fields keep their names and types; `timestamp` is always overwritten with the publication time.

## 1.7 Error Matrix

| Trigger | Error | Message |
| --- | --- | --- |
| Pool name is not a non-empty string | `TypeError` | `pool name must be a non-empty string` |
| Config is neither object nor string | `TypeError` | `config must be an object or connection string` |
| Object config has no host | `TypeError` | `config.host must be a non-empty string` |
| Port outside 1-65535 | `RangeError` | `config.port must be an integer between 1 and 65535` |
| URL uses another scheme | `TypeError` | `config connection string must start with redis:// or rediss://` |
| Pool is already registered | `Error` | `Redis pool "<name>" is already initialized` |
| Lookup or close on a missing pool | `Error` | `Redis pool "<name>" has not been initialized` |
| Channel is empty | `TypeError` | `channel must be a non-empty string` |
| Event is null, an array, or not an object | `TypeError` | `event must be a plain object` |
| `QUIT` fails during close | Original `Error` | Rethrown after the socket is disconnected and logged. |

## 1.8 Operational Guidance

- Commands use the registered pool. Blocking operations (`SUBSCRIBE`, `BLPOP`, `XREAD BLOCK`) use `createClient` so they never stall ordinary traffic.
- The `error` listener is attached by the registry. Consumers do not need to duplicate it; they only observe command failures.
- `closeAll` closes every pool and raises `AggregateError` when any close fails, after attempting all of them.
- Publish failures propagate to the caller; the envelope is never reported as delivered when `PUBLISH` rejected it.
