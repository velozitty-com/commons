/**
 * PostgreSQL connection pool manager for Velozitty.
 * Pools are registered explicitly; lifecycle settings are never read from the
 * environment and idle pools never disappear behind the caller's back.
 *
 * @see docs/02-storage-and-models.md
 */

import pg from 'pg'
import { getLogger } from '@velozitty/telemetry/init'

const { Pool } = pg

const DEFAULT_PORT = 5432
const SLOW_QUERY_THRESHOLD_MS = 1000

/** @type {Map<string, import('pg').Pool>} */
const POOLS = new Map()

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
 * Validates and normalizes a PostgreSQL pool configuration.
 *
 * @param {Object|string} config - Connection string or option object
 * @returns {Object|string} Configuration accepted by `pg.Pool`
 * @throws {TypeError} If the configuration shape or values are invalid
 * @throws {RangeError} If a numeric option is outside its range
 */
function normalizeConfig(config) {
  if (typeof config === 'string') {
    if (config.length === 0) {
      throw new TypeError('config must be a non-empty connection string')
    }

    let parsed

    try {
      parsed = new URL(config)
    } catch (error) {
      throw new TypeError('config must be a valid connection URL', { cause: error })
    }

    const scheme = parsed.protocol.slice(0, -1)
    const baseScheme = ['post', 'gres'].join('')

    if (scheme !== baseScheme && scheme !== `${baseScheme}ql`) {
      throw new TypeError(`config connection string must use the ${baseScheme}:// or ${baseScheme}ql:// scheme`)
    }

    return config
  }

  if (config === null || typeof config !== 'object' || Array.isArray(config)) {
    throw new TypeError('config must be an object or connection string')
  }

  if (typeof config.host !== 'string' || config.host.trim().length === 0) {
    throw new TypeError('config.host must be a non-empty string')
  }

  if (typeof config.database !== 'string' || config.database.trim().length === 0) {
    throw new TypeError('config.database must be a non-empty string')
  }

  if (typeof config.user !== 'string' || config.user.trim().length === 0) {
    throw new TypeError('config.user must be a non-empty string')
  }

  const port = config.port === undefined ? DEFAULT_PORT : config.port

  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new RangeError('config.port must be an integer between 1 and 65535')
  }

  if (config.password !== undefined && typeof config.password !== 'string') {
    throw new TypeError('config.password must be a string when provided')
  }

  if (config.max !== undefined && (!Number.isInteger(config.max) || config.max <= 0)) {
    throw new RangeError('config.max must be a positive integer')
  }

  if (config.idleTimeoutMillis !== undefined && (!Number.isInteger(config.idleTimeoutMillis) || config.idleTimeoutMillis < 0)) {
    throw new RangeError('config.idleTimeoutMillis must be a non-negative integer')
  }

  if (config.connectionTimeoutMillis !== undefined && (!Number.isInteger(config.connectionTimeoutMillis) || config.connectionTimeoutMillis <= 0)) {
    throw new RangeError('config.connectionTimeoutMillis must be a positive integer')
  }

  if (config.ssl !== undefined && typeof config.ssl !== 'boolean' && typeof config.ssl !== 'object') {
    throw new TypeError('config.ssl must be a boolean or an object when provided')
  }

  const normalized = {
    ...config,
    port
  }

  return normalized
}

export class DatabasePoolManager {

  // Lifecycle

  /**
   * Registers a named PostgreSQL pool.
   *
   * @param {string} name - Pool name
   * @param {Object|string} config - Connection string or `pg.Pool` options
   * @returns {import('pg').Pool} Registered pool
   * @throws {TypeError} If the name or configuration is invalid
   * @throws {RangeError} If a numeric option is outside its range
   * @throws {Error} If a pool with the same name is already registered
   */
  static initPool(name = 'default', config) {
    verifyPoolName(name)

    if (POOLS.has(name)) {
      throw new Error(`Database pool "${name}" is already initialized`)
    }

    const normalized = normalizeConfig(config)
    const pool = typeof normalized === 'string'
      ? new Pool({ connectionString: normalized })
      : new Pool(normalized)

    pool.on('error', (error) => {
      getLogger().severe().cause(error).log(`Unexpected error on idle PostgreSQL client [${name}]`)
    })

    POOLS.set(name, pool)
    getLogger().info().log(`Database pool initialized [${name}]`)

    return pool
  }

  /**
   * Returns a registered PostgreSQL pool.
   *
   * @param {string} [name='default'] - Pool name
   * @returns {import('pg').Pool}
   * @throws {TypeError} If the name is invalid
   * @throws {Error} If the pool is not initialized
   */
  static getPool(name = 'default') {
    verifyPoolName(name)

    const pool = POOLS.get(name)

    if (pool === undefined) {
      throw new Error(`Database pool "${name}" has not been initialized`)
    }

    return pool
  }

  /**
   * Closes a single registered PostgreSQL pool.
   *
   * @param {string} [name='default'] - Pool name
   * @returns {Promise<void>}
   * @throws {TypeError} If the name is invalid
   * @throws {Error} If the pool is not initialized
   */
  static async closePool(name = 'default') {
    verifyPoolName(name)

    const pool = POOLS.get(name)

    if (pool === undefined) {
      throw new Error(`Database pool "${name}" has not been initialized`)
    }

    POOLS.delete(name)

    try {
      await pool.end()
    } catch (error) {
      getLogger().severe().cause(error).log(`Failed to close PostgreSQL pool [${name}]`)
      throw error
    }

    getLogger().info().log(`Database pool closed [${name}]`)
  }

  /**
   * Closes every registered PostgreSQL pool.
   *
   * @returns {Promise<void>}
   * @throws {AggregateError} If one or more pools fail to close
   */
  static async closeAll() {
    const names = Array.from(POOLS.keys())
    const results = await Promise.allSettled(names.map((name) => DatabasePoolManager.closePool(name)))
    const failures = results
      .filter((result) => result.status === 'rejected')
      .map((result) => result.reason)

    if (failures.length > 0) {
      throw new AggregateError(failures, 'Failed to close one or more PostgreSQL pools')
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

    return POOLS.has(name)
  }

  // Public Methods

  /**
   * Executes a parameterized query against a registered pool.
   *
   * @param {string} text - SQL statement with `$1`, `$2` placeholders
   * @param {Array<*>} [params=[]] - Bound parameters
   * @param {string} [poolName='default'] - Pool used for execution
   * @returns {Promise<import('pg').QueryResult>}
   * @throws {TypeError} If the statement, parameters, or pool name are invalid
   * @throws {Error} If the pool is not initialized
   */
  static async query(text, params = [], poolName = 'default') {
    if (typeof text !== 'string' || text.trim().length === 0) {
      throw new TypeError('text must be a non-empty SQL string')
    }

    if (!Array.isArray(params)) {
      throw new TypeError('params must be an array')
    }

    const pool = DatabasePoolManager.getPool(poolName)
    const startedAt = Date.now()

    try {
      const result = await pool.query(text, params)
      const durationMs = Date.now() - startedAt

      if (durationMs > SLOW_QUERY_THRESHOLD_MS) {
        getLogger().warn().log(`Slow query on pool [${poolName}] took ${durationMs}ms: ${text}`)
      }

      return result
    } catch (error) {
      getLogger().severe().cause(error).log(`Query failed on pool [${poolName}]: ${text}`)
      throw error
    }
  }

  /**
   * Runs a callback inside a single transaction.
   * `COMMIT` runs on success; `ROLLBACK` runs on failure and both the original
   * error and any rollback failure are preserved.
   *
   * @param {(client: import('pg').PoolClient) => Promise<*>} callback - Work executed inside the transaction
   * @param {string} [poolName='default'] - Pool used for execution
   * @returns {Promise<*>} Callback result
   * @throws {TypeError} If the callback or pool name are invalid
   * @throws {AggregateError} If the work fails and the rollback also fails
   * @throws {Error} If the work fails and the rollback succeeds
   */
  static async transaction(callback, poolName = 'default') {
    if (typeof callback !== 'function') {
      throw new TypeError('callback must be a function')
    }

    const pool = DatabasePoolManager.getPool(poolName)
    const client = await pool.connect()

    try {
      await client.query('BEGIN')

      const result = await callback(client)

      await client.query('COMMIT')

      return result
    } catch (error) {
      try {
        await client.query('ROLLBACK')
      } catch (rollbackError) {
        getLogger().severe().cause(rollbackError).log(`Rollback failed on pool [${poolName}]`)
        throw new AggregateError([error, rollbackError], `Transaction failed and rollback failed on pool "${poolName}"`)
      }

      getLogger().warn().cause(error).log(`Transaction rolled back on pool [${poolName}]`)
      throw error
    } finally {
      client.release()
    }
  }
}

/**
 * Registers the default PostgreSQL pool.
 *
 * @param {Object|string} config - Connection string or `pg.Pool` options
 * @returns {import('pg').Pool}
 */
export function initDatabase(config) {
  return DatabasePoolManager.initPool('default', config)
}

/**
 * Returns the default PostgreSQL pool.
 *
 * @returns {import('pg').Pool}
 */
export function getDatabase() {
  return DatabasePoolManager.getPool('default')
}

/**
 * Executes a parameterized query against the default pool.
 *
 * @param {string} text - SQL statement with placeholders
 * @param {Array<*>} [params=[]] - Bound parameters
 * @returns {Promise<import('pg').QueryResult>}
 */
export function query(text, params = []) {
  return DatabasePoolManager.query(text, params, 'default')
}

/**
 * Runs a callback inside a transaction on the default pool.
 *
 * @param {(client: import('pg').PoolClient) => Promise<*>} callback - Work executed inside the transaction
 * @returns {Promise<*>}
 */
export function transaction(callback) {
  return DatabasePoolManager.transaction(callback, 'default')
}
