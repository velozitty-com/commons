/**
 * K-Sortable Globally Unique Identifier (KSUID) generator and parser.
 * Encodes a 32-bit timestamp and a 128-bit cryptographically secure payload in Base62.
 * Supports an optional lowercase prefix joined with a dot: `usr.0o5f...`.
 */

import crypto from 'node:crypto'

const BASE62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'
const EPOCH = 1400000000
const ENCODED_LENGTH = 27
const PREFIX_PATTERN = /^[a-z]{2,5}$/
const KSUID_PATTERN = /^[0-9A-Za-z]{27}$/

export class Ksuid {

  // Public Methods

  /**
   * Generates a new KSUID, optionally prefixed.
   *
   * @param {string|null} [prefix=null] - Lowercase prefix of 2 to 5 letters
   * @returns {string} 27-character KSUID, or `prefix.ksuid`
   * @throws {TypeError} If the prefix is not a non-empty lowercase string
   * @throws {RangeError} If the prefix does not match 2 to 5 lowercase letters
   */
  static generate(prefix = null) {
    if (prefix !== null && (typeof prefix !== 'string' || prefix.length === 0)) {
      throw new TypeError('prefix must be a non-empty string when provided')
    }

    if (prefix !== null && !PREFIX_PATTERN.test(prefix)) {
      throw new RangeError('prefix must contain 2 to 5 lowercase letters')
    }

    const timestamp = Math.floor(Date.now() / 1000) - EPOCH

    if (timestamp < 0 || timestamp > 0xffffffff) {
      throw new RangeError('current time is outside the KSUID timestamp range')
    }

    const buffer = Buffer.alloc(20)
    buffer.writeUInt32BE(timestamp, 0)
    crypto.randomBytes(16).copy(buffer, 4)

    const encoded = Ksuid.#encode(buffer)

    return prefix === null ? encoded : `${prefix}.${encoded}`
  }

  /**
   * Parses a KSUID (prefixed or bare) into its components.
   *
   * @param {string} id - KSUID string
   * @returns {{ prefix: string|null, ksuid: string, timestamp: number }} Parsed components
   * @throws {TypeError} If the identifier is not a non-empty string
   * @throws {RangeError} If the identifier is malformed
   */
  static parse(id) {
    if (!id || typeof id !== 'string') {
      throw new TypeError('id must be a non-empty string')
    }

    const segments = id.split('.')

    if (segments.length > 2) {
      throw new RangeError('Invalid KSUID identifier format')
    }

    const prefix = segments.length === 2 ? segments[0] : null
    const ksuid = segments.length === 2 ? segments[1] : segments[0]

    if (prefix !== null && !PREFIX_PATTERN.test(prefix)) {
      throw new RangeError('Invalid KSUID prefix format')
    }

    if (ksuid.length !== ENCODED_LENGTH) {
      throw new RangeError(`Invalid KSUID length: expected ${ENCODED_LENGTH} characters, got ${ksuid.length}`)
    }

    if (!KSUID_PATTERN.test(ksuid)) {
      throw new RangeError('Invalid character in KSUID payload')
    }

    return {
      prefix,
      ksuid,
      timestamp: Ksuid.#extractTimestamp(ksuid)
    }
  }

  /**
   * Checks whether a value is a structurally valid KSUID.
   *
   * @param {*} id - Candidate identifier
   * @param {string|null} [expectedPrefix=null] - Required prefix when provided
   * @returns {boolean}
   * @throws {TypeError} If expectedPrefix is neither null nor a non-empty string
   */
  static isValid(id, expectedPrefix = null) {
    if (expectedPrefix !== null && (typeof expectedPrefix !== 'string' || expectedPrefix.length === 0)) {
      throw new TypeError('expectedPrefix must be a non-empty string when provided')
    }

    if (typeof id !== 'string' || id.length === 0) {
      return false
    }

    const segments = id.split('.')

    if (segments.length > 2) {
      return false
    }

    const prefix = segments.length === 2 ? segments[0] : null
    const ksuid = segments.length === 2 ? segments[1] : segments[0]

    if (prefix !== null && !PREFIX_PATTERN.test(prefix)) {
      return false
    }

    if (expectedPrefix !== null && prefix !== expectedPrefix) {
      return false
    }

    return KSUID_PATTERN.test(ksuid)
  }

  // Private Methods

  /**
   * Decodes a Base62 KSUID payload and returns its Unix timestamp in seconds.
   *
   * @param {string} encoded - 27-character Base62 payload
   * @returns {number} Unix timestamp in seconds
   */
  static #extractTimestamp(encoded) {
    let value = 0n

    for (const character of encoded) {
      const index = BASE62.indexOf(character)
      value = value * 62n + BigInt(index)
    }

    const timestamp = value >> 128n

    return Number(timestamp) + EPOCH
  }

  /**
   * Encodes a 20-byte buffer into a 27-character Base62 string.
   *
   * @param {Buffer} buffer - 20-byte KSUID payload
   * @returns {string}
   */
  static #encode(buffer) {
    let value = BigInt(`0x${buffer.toString('hex')}`)
    let encoded = ''

    while (value > 0n) {
      const remainder = Number(value % 62n)
      encoded = BASE62[remainder] + encoded
      value = value / 62n
    }

    return encoded.padStart(ENCODED_LENGTH, '0')
  }
}
