/**
 * @fileoverview Server-side telemetry ingestion broker extending Node.js EventEmitter.
 * Validates incoming sensor payloads, classifies critical vs. normal readings,
 * forwards alerts asynchronously, and enforces clean listener teardown (Lessons 20 & 21).
 */

import { EventEmitter } from 'node:events';

/**
 * Standardized server-side telemetry event topics.
 * @readonly
 * @enum {string}
 */
export const TELEMETRY_EVENTS = Object.freeze({
  CRITICAL: 'telemetry:critical',
  NORMAL: 'telemetry:normal',
  FORWARDED: 'telemetry:forwarded',
  ERROR: 'error',
});

/**
 * Node.js EventEmitter ingestion worker for AegisGrid field sensor telemetry.
 *
 * @extends EventEmitter
 */
export class TelemetryBroker extends EventEmitter {
  /**
   * Creates a new TelemetryBroker instance.
   *
   * @param {object} [options={}] - Broker configuration options.
   * @param {number} [options.criticalThreshold=85] - Numeric reading threshold for critical classification.
   * @param {string} [options.webhookUrl='https://aegisgrid.internal/api/alerts'] - Downstream alert endpoint.
   * @param {boolean} [options.attachFallbackErrorHandler=false] - Attach a safe default 'error' handler on init.
   * @param {Function} [options.errorLogger=console.error] - Logger used by the fallback error handler.
   */
  constructor(options = {}) {
    super();

    /** @type {number} */
    this.criticalThreshold =
      typeof options.criticalThreshold === 'number' ? options.criticalThreshold : 85;

    /** @type {string} */
    this.webhookUrl =
      typeof options.webhookUrl === 'string'
        ? options.webhookUrl
        : 'https://aegisgrid.internal/api/alerts';

    /** @private */
    this._errorLogger = typeof options.errorLogger === 'function' ? options.errorLogger : console.error;
    /** @private */
    this._fallbackErrorHandler = null;
    /** @private */
    this._isShutdown = false;

    if (options.attachFallbackErrorHandler) {
      this.attachFallbackErrorHandler();
    }
  }

  /**
   * Attaches a safe fallback 'error' listener so unhandled error events
   * never crash the Node.js process (Lesson 20).
   *
   * @returns {Function} The bound fallback listener reference.
   */
  attachFallbackErrorHandler() {
    if (this._fallbackErrorHandler) {
      return this._fallbackErrorHandler;
    }

    this._fallbackErrorHandler = (err) => {
      this._errorLogger(`[TelemetryBroker Fallback Error] ${err.name}: ${err.message}`);
    };

    this.on(TELEMETRY_EVENTS.ERROR, this._fallbackErrorHandler);
    return this._fallbackErrorHandler;
  }

  /**
   * Validates and ingests an incoming sensor telemetry packet.
   * - Emits 'error' with a descriptive TypeError if validation fails.
   * - Emits 'telemetry:critical' for readings >= criticalThreshold (or severity === 'critical').
   * - Emits 'telemetry:normal' for nominal readings.
   *
   * @param {object} packet - Raw sensor telemetry payload.
   * @param {string} packet.sensorId - Non-empty sensor identifier.
   * @param {number} packet.reading - Finite numeric sensor reading.
   * @param {string} packet.unit - Measurement unit (e.g., "C", "PSI", "kV").
   * @param {string} [packet.severity] - Optional explicit severity override.
   * @returns {boolean} True if packet was valid and emitted, false if validation failed.
   */
  ingestPacket(packet) {
    if (this._isShutdown) {
      this.emit(
        TELEMETRY_EVENTS.ERROR,
        new Error('TelemetryBroker has been shut down and cannot ingest packets.')
      );
      return false;
    }

    const validationError = this._validatePacket(packet);
    if (validationError) {
      this.emit(TELEMETRY_EVENTS.ERROR, validationError);
      return false;
    }

    const enrichedPacket = Object.freeze({
      sensorId: packet.sensorId.trim(),
      reading: packet.reading,
      unit: packet.unit.trim(),
      receivedAt: new Date().toISOString(),
    });

    const isCritical =
      packet.severity === 'critical' || enrichedPacket.reading >= this.criticalThreshold;

    if (isCritical) {
      this.emit(TELEMETRY_EVENTS.CRITICAL, enrichedPacket);
    } else {
      this.emit(TELEMETRY_EVENTS.NORMAL, enrichedPacket);
    }

    return true;
  }

  /**
   * Forwards a validated telemetry alert payload to the downstream HTTP endpoint
   * using native global.fetch.
   *
   * @param {object} payload - Validated telemetry payload to forward.
   * @param {string} [endpoint=this.webhookUrl] - Destination HTTP endpoint URL.
   * @returns {Promise<{status: number, data: unknown}>} Resolves with HTTP status and parsed body on 2xx.
   * @throws {Error} Rejects and emits 'error' on non-2xx HTTP status or network failure.
   */
  async forwardAlert(payload, endpoint = this.webhookUrl) {
    try {
      const response = await globalThis.fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
      });

      if (!response.ok) {
        const httpError = new Error(
          `Telemetry forwarding failed with HTTP ${response.status} ${response.statusText || ''}`.trim()
        );
        httpError.status = response.status;
        this.emit(TELEMETRY_EVENTS.ERROR, httpError);
        throw httpError;
      }

      const data = typeof response.json === 'function' ? await response.json() : null;
      const result = { status: response.status, data };
      this.emit(TELEMETRY_EVENTS.FORWARDED, { payload, ...result });
      return result;
    } catch (err) {
      // Avoid double-emitting if this error was already emitted above on !response.ok
      if (typeof err?.status !== 'number') {
        const networkError = err instanceof Error ? err : new Error(String(err));
        this.emit(TELEMETRY_EVENTS.ERROR, networkError);
        throw networkError;
      }
      throw err;
    }
  }

  /**
   * Validates the shape and types of a telemetry packet.
   *
   * @param {unknown} packet - Candidate packet.
   * @returns {TypeError|null} Descriptive TypeError if invalid, otherwise null.
   * @private
   */
  _validatePacket(packet) {
    if (packet === null || typeof packet !== 'object' || Array.isArray(packet)) {
      return new TypeError('Invalid telemetry packet: payload must be a non-null object.');
    }

    if (typeof packet.sensorId !== 'string' || packet.sensorId.trim().length === 0) {
      return new TypeError('Invalid telemetry packet: "sensorId" must be a non-empty string.');
    }

    if (typeof packet.reading !== 'number' || !Number.isFinite(packet.reading)) {
      return new TypeError('Invalid telemetry packet: "reading" must be a finite number.');
    }

    if (typeof packet.unit !== 'string' || packet.unit.trim().length === 0) {
      return new TypeError('Invalid telemetry packet: "unit" must be a non-empty string.');
    }

    return null;
  }

  /**
   * Gracefully shuts down the broker, explicitly detaching tracked listeners via .off()
   * and clearing all remaining listeners via .removeAllListeners() to prevent
   * MaxListenersExceededWarning and memory leaks (Lessons 20 & 21).
   */
  shutdown() {
    if (this._fallbackErrorHandler) {
      this.off(TELEMETRY_EVENTS.ERROR, this._fallbackErrorHandler);
      this._fallbackErrorHandler = null;
    }

    this.removeAllListeners();
    this._isShutdown = true;
  }

  /**
   * Indicates whether the broker has been shut down.
   * @returns {boolean}
   */
  get isShutdown() {
    return this._isShutdown;
  }
}

/**
 * Runner factory that returns a TelemetryBroker pre-configured with a safe
 * fallback error handler so unhandled 'error' events never crash Node.js.
 *
 * @param {object} [options={}] - Optional TelemetryBroker configuration overrides.
 * @returns {TelemetryBroker}
 */
export function createSafeTelemetryBroker(options = {}) {
  return new TelemetryBroker({
    ...options,
    attachFallbackErrorHandler: true,
  });
}
