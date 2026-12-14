/**
 * Abstract base model providing L2 (Redis) caching and L3 (PostgreSQL) persistence primitives.
 * Subclasses own their SQL DDL, parameterized queries, and serialization contract.
 *
 * @see docs/02-storage-and-models.md
 */

/**
 * Checks whether a cache identifier is usable.
 *
 * @param {*} id - Candidate identifier
 * @throws {TypeError} If the identifier is not a non-empty string
 */
function verifyId(id) {
  if (typeof id !== 'string' || id.length === 0) {
    throw new TypeError('id must be a non-empty string')
  }
}

/**
 * Checks whether a cache TTL is usable.
 *
 * @param {*} ttlSeconds - Candidate time-to-live in seconds
 * @throws {TypeError} If the TTL is not a positive integer
 */
function verifyTtl(ttlSeconds) {
  if (!Number.isInteger(ttlSeconds) || ttlSeconds <= 0) {
    throw new TypeError('ttlSeconds must be a positive integer')
  }
}

export class AbstractModel {

  /** @type {import('pg').Pool|null} */
  static database = null

  /** @type {import('ioredis').Redis|null} */
  static redis = null

  // Lifecycle

  /**
   * Creates a model instance bound to the subclass persistence layer.
   *
   * @throws {Error} If the subclass has not declared a static database client
   */
  constructor() {
    if (!this.constructor.database) {
      throw new Error(`subclass ${this.constructor.name} must declare a static database client`)
    }
  }

  /**
   * Clears the class-level database and Redis bindings.
   * Used by test suites and during process teardown.
   */
  static resetInitialization() {
    this.database = null
    this.redis = null
  }

  // Public Static Methods

  /**
   * Initializes the model persistence layer.
   * Subclasses must override this method and create their tables explicitly.
   *
   * @returns {Promise<void>}
   * @throws {Error} Always, unless overridden
   */
  static async init() {
    throw new Error(`subclass ${this.name} must implement static init()`)
  }

  /**
   * Builds the namespaced Redis cache key for an identifier.
   * Namespacing prevents collisions between models that share an identifier value.
   *
   * @param {string} id - Entity identifier
   * @returns {string} Cache key in the form `ModelName:id`
   * @throws {TypeError} If the identifier is not a non-empty string
   */
  static cacheKey(id) {
    verifyId(id)

    return `${this.name}:${id}`
  }

  /**
   * Reads a cached entity representation.
   *
   * @param {string} id - Entity identifier
   * @returns {Promise<Object|null>} Parsed payload, or null on a cache miss
   * @throws {TypeError} If the identifier is invalid
   * @throws {Error} If the subclass has not declared a static Redis client
   */
  static async getFromCache(id) {
    const key = AbstractModel.cacheKey.call(this, id)
    const client = this.redis

    if (!client) {
      throw new Error(`subclass ${this.name} must declare a static redis client`)
    }

    const cached = await client.get(key)

    if (cached === null) {
      return null
    }

    return JSON.parse(cached)
  }

  /**
   * Removes an entity representation from the cache.
   *
   * @param {string} id - Entity identifier
   * @returns {Promise<void>}
   * @throws {TypeError} If the identifier is invalid
   * @throws {Error} If the subclass has not declared a static Redis client
   */
  static async invalidateCache(id) {
    const key = AbstractModel.cacheKey.call(this, id)
    const client = this.redis

    if (!client) {
      throw new Error(`subclass ${this.name} must declare a static redis client`)
    }

    await client.del(key)
  }

  // Public Methods

  /**
   * Persists the current entity state.
   * Subclasses must override this method with synchronous validation and a
   * parameterized, transactional write.
   *
   * @returns {Promise<void>}
   * @throws {Error} Always, unless overridden
   */
  async save() {
    throw new Error(`${this.constructor.name} must implement save()`)
  }

  /**
   * Deletes the current entity.
   * Subclasses must override this method with a parameterized delete.
   *
   * @returns {Promise<void>}
   * @throws {Error} Always, unless overridden
   */
  async delete() {
    throw new Error(`${this.constructor.name} must implement delete()`)
  }

  /**
   * Serializes the entity's public enumerable state.
   * Subclasses with external contracts must override this method with the
   * explicit field mapping required by `patterns/backend/javascript/serialization.md`.
   *
   * @returns {Object} Public fields only; members prefixed with `_` are omitted
   */
  toJSON() {
    const payload = {}

    for (const [key, value] of Object.entries(this)) {
      if (!key.startsWith('_')) {
        payload[key] = value
      }
    }

    return payload
  }

  /**
   * Writes the serialized entity to Redis with a time-to-live.
   *
   * @param {number} [ttlSeconds=1800] - Cache lifetime in seconds
   * @returns {Promise<void>}
   * @throws {TypeError} If the entity lacks an `id` or the TTL is invalid
   * @throws {Error} If the subclass has not declared a static Redis client
   */
  async cache(ttlSeconds = 1800) {
    verifyTtl(ttlSeconds)

    const client = this.constructor.redis

    if (!client) {
      throw new Error(`subclass ${this.constructor.name} must declare a static redis client`)
    }

    const key = this.constructor.cacheKey(this.id)

    await client.set(key, JSON.stringify(this.toJSON()), 'EX', ttlSeconds)
  }

  /**
   * Removes the current entity from the cache.
   *
   * @returns {Promise<void>}
   * @throws {TypeError} If the entity lacks an `id`
   * @throws {Error} If the subclass has not declared a static Redis client
   */
  async invalidate() {
    if (!this.constructor.redis) {
      throw new Error(`subclass ${this.constructor.name} must declare a static redis client`)
    }

    await this.constructor.invalidateCache(this.id)
  }
}
