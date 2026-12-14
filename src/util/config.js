/**
 * Fail-fast environment configuration reader.
 * Rejects missing, blank, or malformed variables at the boundary instead of
 * substituting silent defaults.
 *
 * @see patterns/backend/anti-hacks.md
 */

export class Config {

  // Public Methods

  /**
   * Reads a mandatory environment variable.
   *
   * @param {string} name - Environment variable name
   * @returns {string} Trimmed, non-empty value
   * @throws {TypeError} If the name is not a non-empty string
   * @throws {Error} If the variable is missing or blank
   */
  static get(name) {
    if (!name || typeof name !== 'string') {
      throw new TypeError('name must be a non-empty string')
    }

    const value = process.env[name]

    if (value === undefined) {
      throw new Error(`Missing required environment variable: ${name}`)
    }

    const trimmed = value.trim()

    if (trimmed.length === 0) {
      throw new Error(`Environment variable ${name} must not be blank`)
    }

    return trimmed
  }

  /**
   * Reads a mandatory environment variable as a base-10 integer.
   *
   * @param {string} name - Environment variable name
   * @returns {number}
   * @throws {RangeError} If the value is not an integer
   */
  static integer(name) {
    const raw = Config.get(name)
    const parsed = Number(raw)

    if (!Number.isInteger(parsed)) {
      throw new RangeError(`Environment variable ${name} must be an integer`)
    }

    return parsed
  }

  /**
   * Reads an optional environment variable.
   *
   * @param {string} name - Environment variable name
   * @param {string|undefined} [fallback=undefined] - Value returned when unset or blank
   * @returns {string|undefined}
   * @throws {TypeError} If the name is invalid
   */
  static optional(name, fallback = undefined) {
    if (!name || typeof name !== 'string') {
      throw new TypeError('name must be a non-empty string')
    }

    if (fallback !== undefined && typeof fallback !== 'string') {
      throw new TypeError('fallback must be a string when provided')
    }

    const value = process.env[name]

    if (value === undefined) {
      return fallback
    }

    const trimmed = value.trim()

    if (trimmed.length === 0) {
      return fallback
    }

    return trimmed
  }

  /**
   * Reads an optional environment variable as an integer.
   *
   * @param {string} name - Environment variable name
   * @param {number} fallback - Value returned when unset or blank
   * @returns {number}
   * @throws {TypeError} If the fallback is not an integer
   * @throws {RangeError} If the present value is not an integer
   */
  static optionalInteger(name, fallback) {
    if (!Number.isInteger(fallback)) {
      throw new TypeError('fallback must be an integer')
    }

    const raw = Config.optional(name)

    if (raw === undefined) {
      return fallback
    }

    const parsed = Number(raw)

    if (!Number.isInteger(parsed)) {
      throw new RangeError(`Environment variable ${name} must be an integer`)
    }

    return parsed
  }

  /**
   * Reads an optional environment variable as a boolean.
   * Accepts `true`/`1` and `false`/`0`; rejects every other spelling.
   *
   * @param {string} name - Environment variable name
   * @param {boolean} [fallback=false] - Value returned when unset or blank
   * @returns {boolean}
   * @throws {TypeError} If the fallback is not a boolean
   * @throws {RangeError} If the present value is not a recognised boolean
   */
  static boolean(name, fallback = false) {
    if (typeof fallback !== 'boolean') {
      throw new TypeError('fallback must be a boolean')
    }

    const raw = Config.optional(name)

    if (raw === undefined) {
      return fallback
    }

    const normalized = raw.toLowerCase()

    if (normalized === 'true' || normalized === '1') {
      return true
    }

    if (normalized === 'false' || normalized === '0') {
      return false
    }

    throw new RangeError(`Environment variable ${name} must be one of: true, false, 1, 0`)
  }
}
