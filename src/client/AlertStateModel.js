/**
 * @fileoverview Zero-view-reference client domain model for AegisGrid incident alerts.
 * Implements synchronous CustomEvent dispatching over native EventTarget (Lesson 19).
 */

/**
 * Standardized event topic constants to prevent silent typo mismatches.
 * @readonly
 * @enum {string}
 */
export const EVENTS = Object.freeze({
  ALERT_TRIGGERED: 'alert:triggered',
  ALERT_RESOLVED: 'alert:resolved',
});

/**
 * Allowed severity levels for AegisGrid incident alerts.
 * @readonly
 * @type {ReadonlyArray<string>}
 */
export const VALID_SEVERITIES = Object.freeze(['critical', 'warning', 'info']);

/**
 * Decoupled client-side incident state model extending native EventTarget.
 * Holds zero DOM, window, or view references so it can execute identically
 * in browser runtimes and headless Node.js unit tests.
 *
 * @extends EventTarget
 */
export class AlertStateModel extends EventTarget {
  /**
   * Creates a new AlertStateModel instance.
   */
  constructor() {
    super();

    /**
     * Internal registry of active alerts keyed by incidentId.
     * @type {Map<string, {incidentId: string, severity: string, message: string, timestamp: string}>}
     * @private
     */
    this._activeAlerts = new Map();
  }

  /**
   * Triggers a new incident alert, updates internal domain state, and
   * synchronously dispatches a bubbling CustomEvent with a structured payload.
   *
   * @param {string} incidentId - Unique identifier for the incident (e.g., "INC-1042").
   * @param {'critical'|'warning'|'info'} severity - Severity classification of the incident.
   * @param {string} message - Human-readable alert message from telemetry.
   * @returns {{incidentId: string, severity: string, message: string, timestamp: string}} The stored alert record.
   * @throws {TypeError} If incidentId, severity, or message are invalid.
   */
  triggerAlert(incidentId, severity, message) {
    if (typeof incidentId !== 'string' || incidentId.trim().length === 0) {
      throw new TypeError('incidentId must be a non-empty string.');
    }

    const normalizedSeverity = typeof severity === 'string' ? severity.toLowerCase().trim() : '';
    if (!VALID_SEVERITIES.includes(normalizedSeverity)) {
      throw new TypeError(
        `severity must be one of: ${VALID_SEVERITIES.join(', ')}. Received: "${severity}".`
      );
    }

    if (typeof message !== 'string' || message.trim().length === 0) {
      throw new TypeError('message must be a non-empty string.');
    }

    const detail = Object.freeze({
      incidentId: incidentId.trim(),
      severity: normalizedSeverity,
      message: message.trim(),
      timestamp: new Date().toISOString(),
    });

    this._activeAlerts.set(detail.incidentId, detail);

    const event = new CustomEvent(EVENTS.ALERT_TRIGGERED, {
      bubbles: true,
      cancelable: true,
      detail,
    });

    this.dispatchEvent(event);
    return detail;
  }

  /**
   * Marks an active incident as resolved, updates internal domain state,
   * and synchronously dispatches an "alert:resolved" synthetic event.
   *
   * @param {string} incidentId - Unique identifier of the incident to resolve.
   * @returns {boolean} True if an active alert existed and was removed, false otherwise.
   * @throws {TypeError} If incidentId is not a non-empty string.
   */
  resolveAlert(incidentId) {
    if (typeof incidentId !== 'string' || incidentId.trim().length === 0) {
      throw new TypeError('incidentId must be a non-empty string.');
    }

    const normalizedId = incidentId.trim();
    const existed = this._activeAlerts.delete(normalizedId);

    const event = new CustomEvent(EVENTS.ALERT_RESOLVED, {
      bubbles: true,
      cancelable: true,
      detail: Object.freeze({
        incidentId: normalizedId,
        resolvedAt: new Date().toISOString(),
      }),
    });

    this.dispatchEvent(event);
    return existed;
  }

  /**
   * Retrieves a single active alert by its incident ID.
   *
   * @param {string} incidentId - Incident identifier to look up.
   * @returns {{incidentId: string, severity: string, message: string, timestamp: string}|undefined}
   */
  getAlert(incidentId) {
    return this._activeAlerts.get(incidentId);
  }

  /**
   * Returns a shallow array snapshot of all currently active alerts.
   *
   * @returns {Array<{incidentId: string, severity: string, message: string, timestamp: string}>}
   */
  getActiveAlerts() {
    return Array.from(this._activeAlerts.values());
  }

  /**
   * Returns the total count of currently active alerts.
   *
   * @returns {number}
   */
  get activeCount() {
    return this._activeAlerts.size;
  }
}
