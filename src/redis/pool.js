/**
 * Redis connection pool and pub/sub client manager for Velozitty.
 * Named pools are configured explicitly by the caller; no environment variable
 * is read implicitly and no connection option is silently inferred.
 *
 * @see docs/01-redis.md
 */

import Redis from 'ioredis'
import { getLogger } from '@velozitty/telemetry/init'

const DEFAULT_PORT = 6379
const DEFAULT_CONNECT_TIMEOUT_MS = 10000
const DEFAULT_MAX_RETRIES_PER_REQUEST = 1

/** @type {Map<string, Redis>} */
const CLIENTS = new Map()

/** @type {Map<string, Object>} */
const CONFIGS = new Map()

/**
 * Validates a pool name.
 *
 * @param {*} name - Candidate pool name
 * @throws {TypeError} If the name is not a non-empty string
 */
function verifyPoolName(name) {
  if (!name || typeof name !== 'string') {
    throw new TypeError('pool name must be a non-empty string')
  }
}

/**
 * Validates and normalizes an object Redis configuration.
 *
 * @param {Object} config - Raw Redis configuration
 * @returns {Object} Normalized ioredis configuration
 */
function normalizeObjectConfig(config) {
  if (typeof config.host !== 'string' || config.host.trim().length === 0) {
    throw new TypeError('config.host must be a non-empty string')
  }

  const port = config.port === undefined ? DEFAULT_PORT : config.port

  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new RangeError('config.port must be an integer between 1 and 65535')
  }

  const db = config.db === undefined ? 0 : config.db

  if (!Number.isInteger(db) || db < 0) {
    throw new RangeError('config.db must be a non-negative integer')
  }

  const connectTimeout = config.connectTimeout === undefined
    ? DEFAULT_CONNECT_TIMEOUT_MS
    : config.connectTimeout

  if (!Number.isInteger(connectTimeout) || connectTimeout <= 0) {
    throw new RangeError('config.connectTimeout must be a positive integer')
  }

  const maxRetriesPerRequest = config.maxRetriesPerRequest === undefined
    ? DEFAULT_MAX_RETRIES_PER_REQUEST
    : config.maxRetriesPerRequest

  if (!Number.isInteger(maxRetriesPerRequest) || maxRetriesPerRequest < 0) {
    throw new RangeError('config.maxRetriesPerRequest must be a non-negative integer')
  }

  if (config.password !== undefined && typeof config.password !== 'string') {
    throw new TypeError('config.password must be a string when provided')
  }

  if (config.username !== undefined && typeof config.username !== 'string') {
    throw new TypeError('config.username must be a string when provided')
  }

  if (config.tls !== undefined && typeof config.tls !== 'boolean' && typeof config.tls !== 'object') {
    throw new TypeError('config.tls must be a boolean or an object when provided')
  }

  const normalized = {
    host: config.host,
    port,
    db,
    connectTimeout,
    maxRetriesPerRequest,
    retryStrategy: config.retryStrategy === undefined
      ? (attempt) => Math.min(attempt * 200, 2000)
      : config.retryStrategy
  }

  if (config.username !== undefined) {
    normalized.username = config.username
  }

  if (config.password !== undefined) {
    normalized.password = config.password
  }

  if (config.tls !== undefined) {
    normalized.tls = config.tls
  }

  return normalized
}

/**
 * Validates a Redis connection configuration.
 *
 * @param {Object|string} config - Connection URL string or option object
 * @returns {{ type: 'url', url: string }|{ type: 'object', options: Object }} Normalized configuration
 * @throws {TypeError} If the configuration shape or values are invalid
 */
function normalizeConfig(config) {
  if (typeof config === 'string') {
    if (config.length === 0) {
      throw new TypeError('config must be a non-empty connection string')
    }

    if (!config.startsWith('redis://') && !config.startsWith('rediss://')) {
      throw new TypeError('config connection string must start with redis:// or rediss://')
    }

    return { type: 'url', url: config }
  }

  if (config === null || typeof config !== 'object' || Array.isArray(config)) {
    throw new TypeError('config must be an object or connection string')
  }

  return { type: 'object', options: normalizeObjectConfig(config) }
}

/**
 * Attaches the mandatory error listener to a Redis client.
 * ioredis emits `error` outside every awaited command; an unhandled listener
 * would terminate the process, so every client is logged and kept observable.
 *
 * @param {Redis} client - ioredis client
 * @param {string} label - Pool or client label used in log messages
 * @returns {Redis} The same client
 */
function attachErrorListener(client, label) {
  client.on('error', (error) => {
    getLogger().severe().cause(error).log(`Unexpected error on Redis client [${label}]`)
  })
  return client
}

export class RedisPoolManager {

  // Lifecycle

  /**
   * Registers a named Redis pool and opens its connection eagerly.
   *
   * @param {string} name - Pool name
   * @param {Object|string} config - Redis options or `redis://` connection string
   * @returns {Redis} Connected ioredis client
   * @throws {TypeError} If the name or configuration is invalid
   * @throws {Error} If a pool with the same name is already registered
   */
  static initPool(name = 'default', config) {
    verifyPoolName(name)

    if (CLIENTS.has(name)) {
      throw new Error(`Redis pool "${name}" is already initialized`)
    }

    const normalized = normalizeConfig(config)
    const client = normalized.type === 'url'
      ? new Redis(normalized.url, { maxRetriesPerRequest: DEFAULT_MAX_RETRIES_PER_REQUEST })
      : new Redis(normalized.options)

    attachErrorListener(client, name)
    CLIENTS.set(name, client)
    CONFIGS.set(name, normalized)

    getLogger().info().log(`Redis pool initialized [${name}]`)

    return client
  }

  /**
   * Returns a registered Redis client.
   *
   * @param {string} [name='default'] - Pool name
   * @returns {Redis}
   * @throws {TypeError} If the name is invalid
   * @throws {Error} If the pool is not initialized
   */
  static getPool(name = 'default') {
    verifyPoolName(name)

    const client = CLIENTS.get(name)

    if (client === undefined) {
      throw new Error(`Redis pool "${name}" has not been initialized`)
    }

    return client
  }

  /**
   * Closes a single registered Redis pool.
   *
   * @param {string} [name='default'] - Pool name
   * @returns {Promise<void>}
   * @throws {TypeError} If the name is invalid
   * @throws {Error} If the pool is not initialized
   */
  static async closePool(name = 'default') {
    verifyPoolName(name)

    const client = CLIENTS.get(name)

    if (client === undefined) {
      throw new Error(`Redis pool "${name}" has not been initialized`)
    }

    CLIENTS.delete(name)
    CONFIGS.delete(name)

    try {
      await client.quit()
    } catch (error) {
      client.disconnect()
      getLogger().severe().cause(error).log(`Failed to close Redis pool [${name}]`)
      throw error
    }

    getLogger().info().log(`Redis pool closed [${name}]`)
  }

  /**
   * Closes every registered Redis pool.
   *
   * @returns {Promise<void>}
   * @throws {AggregateError} If one or more pools fail to close
   */
  static async closeAll() {
    const names = Array.from(CLIENTS.keys())
    const results = await Promise.allSettled(names.map((name) => RedisPoolManager.closePool(name)))
    const failures = results
      .filter((result) => result.status === 'rejected')
      .map((result) => result.reason)

    if (failures.length > 0) {
      throw new AggregateError(failures, 'Failed to close one or more Redis pools')
    }
  }

  /**
   * Reports whether a pool name is registered.
   *
   * @param {string} name - Pool name
   * @returns {boolean}
   * @throws {TypeError} If the name is invalid
   */
  static has(name) {
    verifyPoolName(name)

    return CLIENTS.has(name)
  }

  // Public Methods

  /**
   * Publishes a JSON event envelope to a Redis pub/sub channel.
   * The envelope carries every caller field plus an ISO-8601 `timestamp`.
   *
   * @param {string} channel - Pub/sub channel name
   * @param {Object} event - Plain event payload
   * @param {string} [poolName='default'] - Pool used for publishing
   * @returns {Promise<number>} Number of subscribers that received the message
   * @throws {TypeError} If the channel or payload is invalid
   * @throws {Error} If the pool is not initialized
   */
  static async publishEvent(channel, event, poolName = 'default') {
    if (typeof channel !== 'string' || channel.length === 0) {
      throw new TypeError('channel must be a non-empty string')
    }

    if (event === null || typeof event !== 'object' || Array.isArray(event)) {
      throw new TypeError('event must be a plain object')
    }

    const envelope = {
      ...event,
      timestamp: new Date().toISOString()
    }

    const subscribers = await RedisPoolManager.getPool(poolName).publish(channel, JSON.stringify(envelope))

    getLogger().debug().log(`Published Redis event on ${channel} to ${subscribers} subscriber(s)`)

    return subscribers
  }

  /**
   * Creates a standalone Redis client outside the named pool registry.
   * Used for short-lived dedicated connections such as blocking subscribers.
   *
   * @param {Object|string} config - Redis options or connection string
   * @param {string} [label='standalone'] - Label used in error logs
   * @returns {Redis}
   * @throws {TypeError} If the configuration is invalid
   */
  static createClient(config, label = 'standalone') {
    verifyPoolName(label)

    const normalized = normalizeConfig(config)
    const client = normalized.type === 'url'
      ? new Redis(normalized.url, { maxRetriesPerRequest: DEFAULT_MAX_RETRIES_PER_REQUEST })
      : new Redis(normalized.options)

    return attachErrorListener(client, label)
  }
}

/**
 * Registers the default Redis pool.
 *
 * @param {Object|string} config - Redis options or connection string
 * @returns {Redis}
 */
export function initRedis(config) {
  return RedisPoolManager.initPool('default', config)
}

/**
 * Returns the default Redis client.
 *
 * @returns {Redis}
 */
export function getRedis() {
  return RedisPoolManager.getPool('default')
}

/**
 * Publishes an event through the default Redis pool.
 *
 * @param {string} channel - Pub/sub channel name
 * @param {Object} event - Plain event payload
 * @returns {Promise<number>}
 */
export function publishEvent(channel, event) {
  return RedisPoolManager.publishEvent(channel, event, 'default')
}

/**
 * Creates a standalone Redis client.
 *
 * @param {Object|string} config - Redis options or connection string
 * @param {string} [label='standalone'] - Label used in error logs
 * @returns {Redis}
 */
export function createRedisClient(config, label = 'standalone') {
  return RedisPoolManager.createClient(config, label)
}
