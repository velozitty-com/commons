# Chapter 3: SMTP Delivery

## 3.1 Purpose

The SMTP subsystem delivers transactional email through a lazily created nodemailer transport. One client owns one credential profile; a registry maps profile names to clients for processes that need more than one sender.

## 3.2 Transport Lifecycle

```mermaid
sequenceDiagram
  participant App
  participant SMTP
  participant Transport as nodemailer transport
  participant Server as SMTP server

  App->>SMTP: new SMTP(config)
  Note over SMTP: validate host, port, credentials, timeouts
  App->>SMTP: sendMail(options)
  SMTP->>Transport: create on first use
  Transport->>Server: TCP connect, EHLO, AUTH
  Transport->>Server: MAIL FROM, RCPT TO, DATA
  Server-->>Transport: 250 queued
  SMTP-->>App: { messageId, accepted }
  App->>SMTP: close()
  SMTP->>Transport: close sockets
```

The transport is created on first delivery or verification and reused afterwards. `close()` releases it; a later send recreates it from the same validated configuration.

## 3.3 Configuration Contract

| Field | Type | Required | Default | Rule |
| --- | --- | --- | --- | --- |
| `profile` | string | no | `default` | Non-empty. Set by `SMTP.init`. |
| `host` | string | yes | none | Non-empty. |
| `port` | integer | no | `587` | 1 to 65535. |
| `username` | string | yes | none | Non-empty. |
| `password` | string | yes | none | Non-empty; never logged. |
| `from` | string | no | `username` | Default sender header. |
| `secure` | boolean | no | `port === 465` | Implicit TLS. |
| `rejectUnauthorized` | boolean | no | `true` | Certificate verification. |
| `timeoutMs` | integer | no | `10000` | Connection and greeting timeout. |
| `socketTimeoutMs` | integer | no | `15000` | Socket inactivity timeout. |

TLS verification is never disabled implicitly and no environment variable can change it.

## 3.4 API Reference

| Member | Signature | Behaviour |
| --- | --- | --- |
| `new SMTP` | `(config)` | Validates the complete configuration synchronously. |
| `verify()` | `() => Promise<boolean>` | Authenticates against the server; throws on failure. |
| `sendMail()` | `(options) => Promise<{ messageId, accepted }>` | Delivers one email. |
| `close()` | `() => Promise<void>` | Closes the transport and clears it. |
| `SMTP.loadTemplate` | `(filePath, placeholders = {}) => Promise<string>` | Reads and interpolates an HTML template. |
| `SMTP.init` | `(profile = 'default', config) => SMTP` | Registers and constructs a profile. |
| `SMTP.isInitialized` | `(profile = 'default') => boolean` | Registry membership. |
| `SMTP.get` | `(profile = 'default') => SMTP` | Returns a registered client or throws. |
| `SMTP.send` | `(options, profile = 'default') => Promise` | Sends through a registered profile. |
| `SMTP.closeProfile` | `(profile = 'default') => Promise<void>` | Closes and unregisters one profile. |
| `SMTP.closeAll` | `() => Promise<void>` | Closes every registered profile. |

## 3.5 Message Options

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `to` | string | yes | Recipient address. |
| `subject` | string | yes | Subject line. |
| `html` | string | yes | HTML body. |
| `text` | string | no | Plain-text alternative. |
| `from` | string | no | Overrides the profile default. |
| `replyTo` | string | no | Reply-To header. |
| `inReplyTo` | string | no | Message-ID answered by this email. |
| `references` | string | no | Thread reference chain. |
| `headers` | object | no | Extra headers. |

Delivery result:

```json
{
  "messageId": "<f3c1...@mail.example.com>",
  "accepted": ["recipient@example.com"]
}
```

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$id": "https://velozitty.com/schema/commons/smtp-result.schema.json",
  "title": "SmtpDeliveryResult",
  "type": "object",
  "required": ["messageId", "accepted"],
  "additionalProperties": false,
  "properties": {
    "messageId": { "type": "string", "minLength": 1 },
    "accepted": { "type": "array", "items": { "type": "string" } }
  }
}
```

Recipients are logged as a truncated SHA-256 hash, never in clear text.

## 3.6 Template Contract

`SMTP.loadTemplate(filePath, placeholders)` replaces every `{{key}}` token.

1. `filePath` must be a non-empty string; read errors propagate.
2. `placeholders` must be a plain object whose values are strings, numbers, or booleans.
3. Keys contain only letters, digits, and underscores.
4. Every token must have a matching key. The call fails with the ordered list of unresolved keys instead of shipping a partially rendered email.

## 3.7 Error Matrix

| Trigger | Error | Message |
| --- | --- | --- |
| Missing or blank host, username, or password | `TypeError` | Field-specific message. |
| Port outside 1-65535 | `RangeError` | `port must be an integer between 1 and 65535` |
| Non-boolean `secure` or `rejectUnauthorized` | `TypeError` | Field-specific message. |
| Non-positive timeout | `RangeError` | `timeoutMs must be a positive integer` |
| Missing recipient, subject, or HTML body | `TypeError` | Field-specific message. |
| `headers` is not an object | `TypeError` | `headers must be a plain object when provided` |
| Template placeholders are not a plain object | `TypeError` | `placeholders must be a plain object` |
| Placeholder value is an object or `null` | `TypeError` | `placeholder "<key>" must be a string, number, or boolean` |
| Unresolved placeholder | `Error` | `Missing template placeholders: <keys>` |
| Server rejects authentication or delivery | Original `Error` | Logged with cause and rethrown. |
| Duplicate profile registration | `Error` | `SMTP client profile "<profile>" is already initialized` |
| Lookup or close on a missing profile | `Error` | `SMTP client profile "<profile>" has not been initialized` |

## 3.8 Operational Guidance

- Call `verify()` once during startup when the deployment must fail before accepting traffic.
- Use one profile per sender identity (transactional, support, notifications) and close them through `SMTP.closeAll()`.
- Set `rejectUnauthorized` to `false` only for a known local relay; the option is explicit for that reason.
- `sendMail` resolves only after the SMTP server accepts the message. A rejected recipient is surfaced in `accepted` and in the error returned by the transport.
