/**
 * @fileoverview Memory-safe, WCAG 2.2 accessible, and XSS-safe incident alert UI widget.
 * Enforces cached bound handler references, { once: true } dismiss controls,
 * strict textContent-only DOM updates, and ARIA live region announcements (Lessons 21 & 23).
 */

import { EVENTS } from './AlertStateModel.js';

/**
 * Renders live incident alerts from an AlertStateModel into a host container
 * while preventing lapsed-listener memory leaks and Cross-Site Scripting (XSS).
 */
export class IncidentWidget {
  /**
   * Creates and mounts an IncidentWidget instance.
   *
   * @param {import('./AlertStateModel.js').AlertStateModel} model - Decoupled domain model.
   * @param {HTMLElement} container - Host DOM element where the widget will mount.
   * @param {Document} [documentRef=globalThis.document] - Document reference (injectable for testing).
   * @throws {TypeError} If model, container, or documentRef are missing.
   */
  constructor(model, container, documentRef = globalThis.document) {
    if (!model || typeof model.addEventListener !== 'function') {
      throw new TypeError('IncidentWidget requires an EventTarget-compatible AlertStateModel.');
    }
    if (!container || typeof container.appendChild !== 'function') {
      throw new TypeError('IncidentWidget requires a valid DOM container element.');
    }
    if (!documentRef || typeof documentRef.createElement !== 'function') {
      throw new TypeError('IncidentWidget requires a valid Document reference.');
    }

    /** @private */
    this._model = model;
    /** @private */
    this._container = container;
    /** @private */
    this._doc = documentRef;
    /** @private */
    this._destroyed = false;

    /**
     * Tracks rendered alert card elements by incidentId for O(1) teardown.
     * @type {Map<string, HTMLElement>}
     * @private
     */
    this._cards = new Map();

    // Cache bound handler references in constructor (Lesson 21) so
    // removeEventListener() can detach the exact function reference in destroy().
    /** @private */
    this._onAlertTriggered = this.renderAlert.bind(this);
    /** @private */
    this._onAlertResolved = this.renderResolved.bind(this);

    // Construct root widget structure strictly via createElement + textContent (strictly DOM APIs, no raw HTML parsing).
    /** @private */
    this._rootEl = this._doc.createElement('section');
    this._rootEl.className = 'incident-widget';
    this._rootEl.setAttribute('aria-label', 'Live Incident Alerts');

    // WCAG 2.2 (4.1.3 Status Messages) dynamic ARIA live region container.
    /** @private */
    this._statusRegion = this._doc.createElement('div');
    this._statusRegion.className = 'sr-status-banner';
    this._statusRegion.setAttribute('role', 'status');
    this._statusRegion.setAttribute('aria-live', 'polite');
    this._statusRegion.setAttribute('aria-atomic', 'true');
    this._statusRegion.textContent = 'System nominal. Monitoring municipal telemetry feeds.';

    /** @private */
    this._listEl = this._doc.createElement('ul');
    this._listEl.className = 'incident-list';
    this._listEl.setAttribute('aria-label', 'Active incident queue');

    this._rootEl.appendChild(this._statusRegion);
    this._rootEl.appendChild(this._listEl);
    this._container.appendChild(this._rootEl);

    // Subscribe to domain model using cached bound references.
    this._model.addEventListener(EVENTS.ALERT_TRIGGERED, this._onAlertTriggered);
    this._model.addEventListener(EVENTS.ALERT_RESOLVED, this._onAlertResolved);
  }

  /**
   * Handles incoming "alert:triggered" events and renders an XSS-safe alert card.
   * Dynamically elevates the live region to role="alert" for critical alerts.
   *
   * @param {CustomEvent<{incidentId: string, severity: string, message: string, timestamp: string}>} event
   * @returns {HTMLElement|null} The rendered card element, or null if widget is destroyed.
   */
  renderAlert(event) {
    if (this._destroyed || !event || !event.detail) {
      return null;
    }

    const { incidentId, severity, message, timestamp } = event.detail;

    // Remove stale card if the same incidentId is re-triggered.
    if (this._cards.has(incidentId)) {
      const existingCard = this._cards.get(incidentId);
      existingCard.remove();
      this._cards.delete(incidentId);
    }

    // Update ARIA live region per WCAG 4.1.3.
    if (severity === 'critical') {
      this._statusRegion.setAttribute('role', 'alert');
      this._statusRegion.setAttribute('aria-live', 'assertive');
    } else {
      this._statusRegion.setAttribute('role', 'status');
      this._statusRegion.setAttribute('aria-live', 'polite');
    }
    this._statusRegion.textContent = `[${severity.toUpperCase()}] ${incidentId}: ${message}`;

    // Build alert card strictly via document.createElement() & textContent (XSS-safe).
    const card = this._doc.createElement('li');
    card.className = `incident-card incident-card--${severity}`;
    card.setAttribute('data-incident-id', incidentId);

    const header = this._doc.createElement('div');
    header.className = 'incident-card__header';

    const badge = this._doc.createElement('span');
    badge.className = `severity-badge severity-badge--${severity}`;
    badge.textContent = severity.toUpperCase();

    const idLabel = this._doc.createElement('strong');
    idLabel.className = 'incident-card__id';
    idLabel.textContent = incidentId;

    const timeEl = this._doc.createElement('time');
    timeEl.className = 'incident-card__time';
    timeEl.setAttribute('datetime', timestamp);
    timeEl.textContent = timestamp;

    header.appendChild(badge);
    header.appendChild(idLabel);
    header.appendChild(timeEl);

    const body = this._doc.createElement('p');
    body.className = 'incident-card__message';
    body.textContent = message;

    // Semantic <button> for WCAG 2.1.1 keyboard operability (Enter / Space).
    const dismissBtn = this._doc.createElement('button');
    dismissBtn.type = 'button';
    dismissBtn.className = 'btn-dismiss';
    dismissBtn.setAttribute('aria-label', `Acknowledge and dismiss alert ${incidentId}`);
    dismissBtn.textContent = 'Acknowledge / Dismiss';

    // Attach one-shot listener with { once: true } so it auto-detaches on first click (Lesson 21).
    const boundDismiss = this.handleDismiss.bind(this, incidentId);
    dismissBtn.addEventListener('click', boundDismiss, { once: true });

    card.appendChild(header);
    card.appendChild(body);
    card.appendChild(dismissBtn);

    this._listEl.appendChild(card);
    this._cards.set(incidentId, card);

    return card;
  }

  /**
   * Handles operator clicks on an alert's "Acknowledge / Dismiss" button.
   * Calls event.preventDefault() and delegates resolution to the domain model.
   *
   * @param {string} incidentId - Incident ID associated with the clicked button.
   * @param {Event} event - Click or synthetic UI event.
   */
  handleDismiss(incidentId, event) {
    if (event && typeof event.preventDefault === 'function') {
      event.preventDefault();
    }

    if (this._destroyed || !this._model) {
      return;
    }

    this._model.resolveAlert(incidentId);
  }

  /**
   * Handles "alert:resolved" events by removing the alert card and announcing
   * resolution in a polite ARIA status region (role="status").
   *
   * @param {CustomEvent<{incidentId: string, resolvedAt?: string}>} event
   */
  renderResolved(event) {
    if (this._destroyed || !event || !event.detail) {
      return;
    }

    const { incidentId } = event.detail;
    const card = this._cards.get(incidentId);
    if (card) {
      card.remove();
      this._cards.delete(incidentId);
    }

    // Set role="status" for resolved notices per WCAG 4.1.3.
    this._statusRegion.setAttribute('role', 'status');
    this._statusRegion.setAttribute('aria-live', 'polite');
    this._statusRegion.textContent = `Incident ${incidentId} acknowledged and resolved.`;
  }

  /**
   * Performs complete memory-safe teardown (Lesson 21):
   * 1. Removes EventTarget listeners using exact cached bound references.
   * 2. Removes the widget DOM subtree.
   * 3. Nullifies internal references to release closures for garbage collection.
   */
  destroy() {
    if (this._destroyed) {
      return;
    }

    if (this._model) {
      this._model.removeEventListener(EVENTS.ALERT_TRIGGERED, this._onAlertTriggered);
      this._model.removeEventListener(EVENTS.ALERT_RESOLVED, this._onAlertResolved);
    }

    if (this._rootEl && typeof this._rootEl.remove === 'function') {
      this._rootEl.remove();
    }

    this._cards.clear();
    this._model = null;
    this._container = null;
    this._doc = null;
    this._rootEl = null;
    this._statusRegion = null;
    this._listEl = null;
    this._onAlertTriggered = null;
    this._onAlertResolved = null;
    this._destroyed = true;
  }

  /**
   * Indicates whether the widget has been destroyed.
   * @returns {boolean}
   */
  get isDestroyed() {
    return this._destroyed;
  }
}
