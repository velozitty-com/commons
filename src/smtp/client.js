/**
 * Stateless transactional SMTP mailer for Velozitty Commons.
 * The client is generic and decoupled from domain logic: host, credentials,
 * templates, and TLS policy are always supplied by the caller.
 *
 * @see docs/03-smtp.md
 */

import fs from 'node:fs/promises'
import crypto from 'node:crypto'
import nodemailer from 'nodemailer'
import { getLogger } from '@velozitty/telemetry/init'

const DEFAULT_PORT = 587
const DEFAULT_TIMEOUT_MS = 10000
const DEFAULT_SOCKET_TIMEOUT_MS = 15000
const PLACEHOLDER_PATTERN = /\{\{([A-Za-z0-9_]+)\}\}/g
const PLACEHOLDER_KEY_PATTERN = /^[A-Za-z0-9_]+$/

/** @type {Map<string, SMTP>} */
const INSTANCES = new Map()

/**
 * Validates an optional string option.
 *
 * @param {*} value - Candidate value
 * @param {string} label - Field name used in the error message
 * @param {boolean} required - Whether the value must be present
 * @throws {TypeError} If the value is present but invalid, or missing when required
 */
function verifyOptionalString(value, label, required = false) {
  if (value === undefined || value === null) {
    if (required) {
      throw new TypeError(`${label} must be a non-empty string`)
    }

    return
  }

  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new TypeError(`${label} must be a non-empty string`)
  }
}

/**
 * Validates the placeholder map used by `SMTP.loadTemplate`.
 *
 * @param {*} placeholders - Candidate placeholder map
 * @throws {TypeError} If the map or one of its values is invalid
 */
function verifyPlaceholders(placeholders) {
  if (placeholders === null || typeof placeholders !== 'object' || Array.isArray(placeholders)) {
    throw new TypeError('placeholders must be a plain object')
  }

  for (const [key, value] of Object.entries(placeholders)) {
    if (!PLACEHOLDER_KEY_PATTERN.test(key)) {
      throw new TypeError(`placeholder key "${key}" must contain only letters, digits, and underscores`)
    }

    const type = typeof value

    if (type !== 'string' && type !== 'number' && type !== 'boolean') {
      throw new TypeError(`placeholder "${key}" must be a string, number, or boolean`)
    }
  }
}

export class SMTP {

  #transporter = null

  // Lifecycle

  /**
   * Creates a new generic SMTP client instance.
   *
   * @param {Object} config
   * @param {string} [config.profile='default'] - Identifying profile name
   * @param {string} config.host - SMTP server hostname
   * @param {number} [config.port=587] - SMTP server port
   * @param {string} config.username - SMTP username
   * @param {string} config.password - SMTP password
   * @param {string} [config.from] - Default "From" header; defaults to `username`
   * @param {boolean} [config.secure] - Use implicit TLS; defaults to `port === 465`
   * @param {boolean} [config.rejectUnauthorized=true] - Verify the server certificate
   * @param {number} [config.timeoutMs=10000] - Connection and greeting timeout
   * @param {number} [config.socketTimeoutMs=15000] - Socket inactivity timeout
   * @throws {TypeError} If a required field is missing or a field has the wrong type
   * @throws {RangeError} If a numeric option is outside its range
   */
  constructor({
    profile = 'default',
    host,
    port = DEFAULT_PORT,
    username,
    password,
    from,
    secure,
    rejectUnauthorized = true,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    socketTimeoutMs = DEFAULT_SOCKET_TIMEOUT_MS
  }) {
    // Verifications
    verifyOptionalString(profile, 'profile', true)
    verifyOptionalString(host, 'host', true)
    verifyOptionalString(username, 'username', true)
    verifyOptionalString(password, 'password', true)
    verifyOptionalString(from, 'from')

    if (!Number.isInteger(port) || port <= 0 || port > 65535) {
      throw new RangeError('port must be an integer between 1 and 65535')
    }

    if (secure !== undefined && typeof secure !== 'boolean') {
      throw new TypeError('secure must be a boolean when provided')
    }

    if (typeof rejectUnauthorized !== 'boolean') {
      throw new TypeError('rejectUnauthorized must be a boolean')
    }

    if (!Number.isInteger(timeoutMs) || timeoutMs <= 0) {
      throw new RangeError('timeoutMs must be a positive integer')
    }

    if (!Number.isInteger(socketTimeoutMs) || socketTimeoutMs <= 0) {
      throw new RangeError('socketTimeoutMs must be a positive integer')
    }

    this.profile = profile
    this.host = host
    this.port = port
    this.username = username
    this.password = password
    this.defaultFrom = from === undefined ? username : from
    this.secure = secure === undefined ? port === 465 : secure
    this.rejectUnauthorized = rejectUnauthorized
    this.timeoutMs = timeoutMs
    this.socketTimeoutMs = socketTimeoutMs
  }

  // Private Methods

  /**
   * Lazily creates the underlying nodemailer transport.
   *
   * @returns {import('nodemailer').Transporter}
   */
  #getTransporter() {
    if (this.#transporter === null) {
      this.#transporter = nodemailer.createTransport({
        host: this.host,
        port: this.port,
        secure: this.secure,
        auth: {
          user: this.username,
          pass: this.password
        },
        tls: {
          rejectUnauthorized: this.rejectUnauthorized
        },
        connectionTimeout: this.timeoutMs,
        greetingTimeout: this.timeoutMs,
        socketTimeout: this.socketTimeoutMs
      })
    }

    return this.#transporter
  }

  // Public Methods

  /**
   * Actively verifies the connection and credentials against the SMTP host.
   *
   * @returns {Promise<boolean>}
   * @throws {Error} If the SMTP server rejects the connection or credentials
   */
  async verify() {
    try {
      await this.#getTransporter().verify()
    } catch (error) {
      getLogger().severe().cause(error).log(`SMTP verification failed for ${this.profile} (${this.host}:${this.port})`)
      throw error
    }

    getLogger().info().log(`SMTP connection verified for ${this.profile} (${this.host}:${this.port})`)

    return true
  }

  /**
   * Sends a transactional email.
   *
   * @param {Object} options
   * @param {string} options.to - Recipient address
   * @param {string} options.subject - Subject line
   * @param {string} options.html - HTML body
   * @param {string} [options.text] - Plain-text alternative
   * @param {string} [options.from] - Overrides the profile default sender
   * @param {string} [options.replyTo] - Reply-To address
   * @param {string} [options.inReplyTo] - Message-ID this email answers
   * @param {string} [options.references] - Thread reference chain
   * @param {Record<string, string>} [options.headers] - Extra headers
   * @returns {Promise<{ messageId: string, accepted: Array<string> }>}
   * @throws {TypeError} If a required field is missing or a field has the wrong type
   * @throws {Error} If the SMTP server rejects the message
   */
  async sendMail({
    to,
    subject,
    html,
    text,
    from,
    replyTo,
    inReplyTo,
    references,
    headers
  }) {
    verifyOptionalString(to, 'recipient email', true)
    verifyOptionalString(subject, 'subject', true)
    verifyOptionalString(html, 'html body', true)
    verifyOptionalString(text, 'text body')
    verifyOptionalString(from, 'from')
    verifyOptionalString(replyTo, 'replyTo')
    verifyOptionalString(inReplyTo, 'inReplyTo')
    verifyOptionalString(references, 'references')

    if (headers !== undefined && headers !== null && (typeof headers !== 'object' || Array.isArray(headers))) {
      throw new TypeError('headers must be a plain object when provided')
    }

    const mailOptions = {
      from: from === undefined ? this.defaultFrom : from,
      to,
      subject,
      html
    }

    if (text !== undefined && text !== null) {
      mailOptions.text = text
    }

    if (replyTo !== undefined && replyTo !== null) {
      mailOptions.replyTo = replyTo
    }

    if (inReplyTo !== undefined && inReplyTo !== null) {
      mailOptions.inReplyTo = inReplyTo
    }

    if (references !== undefined && references !== null) {
      mailOptions.references = references
    }

    if (headers !== undefined && headers !== null) {
      mailOptions.headers = headers
    }

    const recipientHash = crypto.createHash('sha256').update(String(to).toLowerCase().trim()).digest('hex').slice(0, 12)

    try {
      const info = await this.#getTransporter().sendMail(mailOptions)

      getLogger().info().log(`Delivered email "${subject}" to recipient_hash=${recipientHash} via ${this.profile} (id: ${info.messageId})`)

      return {
        messageId: info.messageId,
        accepted: info.accepted
      }
    } catch (error) {
      getLogger().severe().cause(error).log(`Failed to deliver email "${subject}" to recipient_hash=${recipientHash} via ${this.profile}`)
      throw error
    }
  }

  /**
   * Closes the underlying transport and releases its sockets.
   *
   * @returns {Promise<void>}
   */
  async close() {
    if (this.#transporter !== null) {
      this.#transporter.close()
      this.#transporter = null
    }
  }

  // Public Static Methods

  /**
   * Loads an HTML template from disk and interpolates `{{key}}` placeholders.
   * Every placeholder left unresolved fails the call instead of shipping a
   * half-rendered email.
   *
   * @param {string} filePath - Path to the HTML template file
   * @param {Object<string, string|number|boolean>} [placeholders={}] - Placeholder values
   * @returns {Promise<string>} Interpolated HTML
   * @throws {TypeError} If the path or placeholders are invalid
   * @throws {Error} If the file cannot be read or a placeholder has no value
   */
  static async loadTemplate(filePath, placeholders = {}) {
    verifyOptionalString(filePath, 'filePath', true)
    verifyPlaceholders(placeholders)

    const template = await fs.readFile(filePath, 'utf8')
    const unresolved = new Set()

    const rendered = template.replace(PLACEHOLDER_PATTERN, (match, key) => {
      if (!Object.prototype.hasOwnProperty.call(placeholders, key)) {
        unresolved.add(key)
        return match
      }

      return String(placeholders[key])
    })

    if (unresolved.size > 0) {
      throw new Error(`Missing template placeholders: ${Array.from(unresolved).join(', ')}`)
    }

    return rendered
  }

  /**
   * Registers and initializes a named SMTP client.
   *
   * @param {string} [profile='default'] - Profile identifier
   * @param {Object} config - Client configuration
   * @returns {SMTP}
   * @throws {TypeError} If the profile is invalid
   * @throws {Error} If the profile is already initialized
   */
  static init(profile = 'default', config) {
    verifyOptionalString(profile, 'profile', true)

    if (INSTANCES.has(profile)) {
      throw new Error(`SMTP client profile "${profile}" is already initialized`)
    }

    const client = new SMTP({ ...config, profile })

    INSTANCES.set(profile, client)

    return client
  }

  /**
   * Reports whether a profile is registered.
   *
   * @param {string} [profile='default'] - Profile identifier
   * @returns {boolean}
   * @throws {TypeError} If the profile is invalid
   */
  static isInitialized(profile = 'default') {
    verifyOptionalString(profile, 'profile', true)

    return INSTANCES.has(profile)
  }

  /**
   * Retrieves a registered SMTP client by profile name.
   *
   * @param {string} [profile='default'] - Profile identifier
   * @returns {SMTP}
   * @throws {TypeError} If the profile is invalid
   * @throws {Error} If the profile is not initialized
   */
  static get(profile = 'default') {
    verifyOptionalString(profile, 'profile', true)

    const client = INSTANCES.get(profile)

    if (client === undefined) {
      throw new Error(`SMTP client profile "${profile}" has not been initialized`)
    }

    return client
  }

  /**
   * Sends an email through a registered profile.
   *
   * @param {Object} options - Message options accepted by `sendMail`
   * @param {string} [profile='default'] - Profile identifier
   * @returns {Promise<{ messageId: string, accepted: Array<string> }>}
   */
  static async send(options, profile = 'default') {
    return SMTP.get(profile).sendMail(options)
  }

  /**
   * Closes and unregisters every SMTP profile.
   *
   * @returns {Promise<void>}
   * @throws {AggregateError} If one or more profiles fail to close
   */
  static async closeAll() {
    const clients = Array.from(INSTANCES.values())
    INSTANCES.clear()
    const results = await Promise.allSettled(clients.map((client) => client.close()))
    const failures = results
      .filter((result) => result.status === 'rejected')
      .map((result) => result.reason)

    if (failures.length > 0) {
      throw new AggregateError(failures, 'Failed to close one or more SMTP profiles')
    }
  }

  /**
   * Closes and unregisters one SMTP profile.
   *
   * @param {string} [profile='default'] - Profile identifier
   * @returns {Promise<void>}
   * @throws {TypeError} If the profile is invalid
   * @throws {Error} If the profile is not initialized
   */
  static async closeProfile(profile = 'default') {
    verifyOptionalString(profile, 'profile', true)

    const client = INSTANCES.get(profile)

    if (client === undefined) {
      throw new Error(`SMTP client profile "${profile}" has not been initialized`)
    }

    INSTANCES.delete(profile)
    await client.close()
  }
}

export const SMTPClient = SMTP
