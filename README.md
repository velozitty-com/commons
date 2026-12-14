# @velozitty/commons

Shared foundation library for Velozitty services: fail-fast configuration, KSUID identifiers, named Redis pools with pub/sub, named PostgreSQL pools with `AbstractModel` persistence, and transactional SMTP delivery.

## Overview

Commons contains the infrastructure every Velozitty service repeats: strict environment reads, sortable identifiers, connection registries, a persistence base class with an optional Redis L2 cache, and a mailer with template loading. It contains no domain logic, no HTTP routing, no AI integrations, and no service-specific schema.

Every public entry point validates its inputs synchronously and throws on invalid configuration, unresolved template placeholders, unregistered pools, or malformed cache entries. Nothing reads the environment on its own and no idle timer closes a connection behind the caller's back.

## Exports

- `.` - Everything below.
- `./redis` - `RedisPoolManager`, `initRedis`, `getRedis`, `publishEvent`, `createRedisClient`.
- `./storage` - `AbstractModel`, `DatabasePoolManager`, `initDatabase`, `getDatabase`, `query`, `transaction`.
- `./smtp` - `SMTP`, `SMTPClient`.
- `./util` - `Config`, `Ksuid`.

## Installation

```sh
npm install @velozitty/commons
```

The package is private and consumed from this repository as a workspace dependency:

```json
{
  "dependencies": {
    "@velozitty/commons": "file:../commons"
  }
}
```

## Quick Start

### Configuration and identifiers

```js
import { Config, Ksuid } from '@velozitty/commons/util'

const host = Config.get('REDIS_HOST')
const port = Config.optionalInteger('REDIS_PORT', 6379)
const userId = Ksuid.generate('usr')

console.log({ host, port, userId })
```

### Redis pool and pub/sub

```js
import { initRedis, publishEvent, RedisPoolManager } from '@velozitty/commons/redis'

initRedis({ host: '127.0.0.1', port: 6379 })

await publishEvent('user.events', { entity: 'user', action: 'created' })
await RedisPoolManager.closeAll()
```

### PostgreSQL and a model

```js
import { Config } from '@velozitty/commons/util'
import { initDatabase, query, transaction } from '@velozitty/commons/storage'

initDatabase({
  host: '127.0.0.1',
  port: 5432,
  database: 'app',
  user: 'app',
  password: Config.get('DATABASE_PASSWORD')
})

const rows = await query('SELECT id, label FROM items WHERE id = $1', [itemId])

await transaction(async (client) => {
  await client.query('UPDATE items SET label = $1 WHERE id = $2', [label, itemId])
})
```

`AbstractModel` adds a Redis-backed cache to the same pool:

```js
import { AbstractModel } from '@velozitty/commons/storage'

export class Item extends AbstractModel {
  static async init() {
    await query('CREATE TABLE IF NOT EXISTS items (id TEXT PRIMARY KEY, label TEXT NOT NULL)')
  }

  async save() {
    await query('INSERT INTO items (id, label) VALUES ($1, $2)', [this.id, this.label])
  }
}
```

### SMTP

```js
import { SMTP } from '@velozitty/commons/smtp'

SMTP.init('default', {
  host: 'smtp.example.com',
  port: 587,
  username: Config.get('SMTP_USERNAME'),
  password: Config.get('SMTP_PASSWORD'),
  from: 'no-reply@example.com'
})

const html = await SMTP.loadTemplate('./templates/welcome.html', { name: 'Ana' })

await SMTP.send({
  to: 'ana@example.com',
  subject: 'Welcome',
  html
})

await SMTP.closeAll()
```

## Development

Install dependencies:

```sh
npm install
```

## Documentation

- [Documentation suite](docs/README.md)
- [00 - Organization](docs/00-organization.md)
- [01 - Redis Pools & Pub/Sub](docs/01-redis.md)
- [02 - PostgreSQL Storage & AbstractModel](docs/02-storage-and-models.md)
- [03 - SMTP Delivery](docs/03-smtp.md)
- [04 - Configuration & Identifiers](docs/04-configuration-and-identifiers.md)

## License

MIT
