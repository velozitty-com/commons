# Chapter 4: Configuration & Identifiers

## 4.1 Purpose

The utility subsystem supplies the two values every service needs at its boundary: validated environment configuration and sortable unique identifiers. Neither reads configuration at import time.

## 4.2 Environment Configuration

`Config` reads `process.env` on demand and validates the value before returning it.

| Method | Signature | Missing or blank behaviour |
| --- | --- | --- |
| `get` | `(name) => string` | Throws. Returns the trimmed value. |
| `integer` | `(name) => number` | Throws. Rejects non-integers. |
| `optional` | `(name, fallback = undefined) => string \| undefined` | Returns the fallback. |
| `optionalInteger` | `(name, fallback) => number` | Returns the fallback; validates the fallback. |
| `boolean` | `(name, fallback = false) => boolean` | Returns the fallback; rejects unknown spellings. |

```js
import { Config } from '@velozitty/commons/util'

const redisConfig = {
  host: Config.get('REDIS_HOST'),
  port: Config.optionalInteger('REDIS_PORT', 6379),
  password: Config.optional('REDIS_PASSWORD'),
  tls: Config.boolean('REDIS_TLS')
}
```

Boolean values accept `true`, `1`, `false`, and `0` in any letter case. Every other spelling fails so a typo cannot silently disable a security option.

## 4.3 KSUID Structure

`Ksuid` encodes a 32-bit timestamp and a 128-bit cryptographically secure payload in Base62.

```mermaid
flowchart LR
  A[4-byte timestamp<br/>seconds since 1400000000] --> C[20-byte payload]
  B[16 random bytes] --> C
  C -->|Base62| D[27-character KSUID]
  D --> E[optional prefix<br/>usr.0o5f...]
```

| Component | Size | Encoding |
| --- | --- | --- |
| Timestamp | 4 bytes | Unsigned big-endian, Unix seconds minus 1,400,000,000. |
| Payload | 16 bytes | `crypto.randomBytes(16)`. |
| Encoded body | 27 characters | Base62 `0-9A-Za-z`, left-padded with `0`. |
| Prefix | 2 to 5 characters | Lowercase `a-z`, separated by a dot. |

## 4.4 API Reference

| Method | Signature | Behaviour |
| --- | --- | --- |
| `Ksuid.generate` | `(prefix = null) => string` | Returns a bare or prefixed KSUID. |
| `Ksuid.parse` | `(id) => { prefix, ksuid, timestamp }` | Decodes a valid identifier. |
| `Ksuid.isValid` | `(id, expectedPrefix = null) => boolean` | Structural check without throwing on malformed input. |

```js
import { Ksuid } from '@velozitty/commons/util'

const id = Ksuid.generate('usr')
const parsed = Ksuid.parse(id)

Ksuid.isValid(id, 'usr') // true
Ksuid.isValid(id, 'ord') // false
```

Parse result:

```json
{
  "prefix": "usr",
  "ksuid": "0o5f9m1c8a2b4d6e8f0g2h4i6j",
  "timestamp": 1765648800
}
```

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$id": "https://velozitty.com/schema/commons/ksuid-parse.schema.json",
  "title": "KsuidParseResult",
  "type": "object",
  "required": ["prefix", "ksuid", "timestamp"],
  "additionalProperties": false,
  "properties": {
    "prefix": { "type": ["string", "null"], "pattern": "^[a-z]{2,5}$" },
    "ksuid": { "type": "string", "pattern": "^[0-9A-Za-z]{27}$" },
    "timestamp": { "type": "integer", "minimum": 1400000000 }
  }
}
```

## 4.5 Error Matrix

| Trigger | Error | Message |
| --- | --- | --- |
| Config name is not a non-empty string | `TypeError` | `name must be a non-empty string` |
| Required variable is absent | `Error` | `Missing required environment variable: <name>` |
| Required variable is blank | `Error` | `Environment variable <name> must not be blank` |
| Integer variable is not an integer | `RangeError` | `Environment variable <name> must be an integer` |
| Optional fallback has the wrong type | `TypeError` | Fallback-specific message. |
| Boolean variable uses an unknown spelling | `RangeError` | `Environment variable <name> must be one of: true, false, 1, 0` |
| Prefix is empty or not a string | `TypeError` | `prefix must be a non-empty string when provided` |
| Prefix is not 2 to 5 lowercase letters | `RangeError` | `prefix must contain 2 to 5 lowercase letters` |
| Identifier is not a non-empty string | `TypeError` | `id must be a non-empty string` |
| Identifier has more than one dot | `RangeError` | `Invalid KSUID identifier format` |
| Body is not 27 characters | `RangeError` | `Invalid KSUID length: expected 27 characters, got <n>` |
| Body contains non-Base62 characters | `RangeError` | `Invalid character in KSUID payload` |
| Expected prefix is empty or not a string | `TypeError` | `expectedPrefix must be a non-empty string when provided` |

## 4.6 Language and Numeric Locale

Identifiers use ASCII only. Timestamps return integer Unix seconds, so services can compare, sort, and store them without locale-dependent parsing.
