/**
 * @fileoverview Native node:test suite for AlertStateModel and IncidentWidget.
 * Verifies synthetic CustomEvent pipelines, mock event spies (preventDefault),
 * XSS-safe textContent rendering, WCAG 2.2 ARIA live regions, { once: true }
 * button cleanup, and destroy() lapsed-listener prevention (Lessons 19, 21, 22, 23).
 */

import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import { AlertStateModel, EVENTS } from '../src/client/AlertStateModel.js';
import { IncidentWidget } from '../src/client/IncidentWidget.js';

/**
 * Lightweight, zero-dependency DOM element stub for testing IncidentWidget
 * purely in Node.js while strictly enforcing zero innerHTML usage.
 */
class MockElement {
  constructor(tagName) {
    this.tagName = tagName.toUpperCase();
    this.className = '';
    this.type = '';
    this.textContent = '';
    this.attributes = new Map();
    this.children = [];
    this.parentNode = null;
    this._listeners = new Map();

    // Hard XSS guardrail: any attempt to assign innerHTML throws immediately.
    Object.defineProperty(this, 'innerHTML', {
      get() {
        return '';
      },
      set() {
        throw new Error('XSS Guardrail Violation: innerHTML must never be assigned!');
      },
      enumerable: true,
    });
  }

  setAttribute(name, value) {
    this.attributes.set(name, String(value));
  }

  getAttribute(name) {
    return this.attributes.get(name) ?? null;
  }

  appendChild(child) {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  remove() {
    if (this.parentNode) {
      const idx = this.parentNode.children.indexOf(this);
      if (idx !== -1) {
        this.parentNode.children.splice(idx, 1);
      }
      this.parentNode = null;
    }
  }

  addEventListener(type, listener, options = {}) {
    if (!this._listeners.has(type)) {
      this._listeners.set(type, []);
    }
    const once = typeof options === 'object' ? Boolean(options.once) : false;
    this._listeners.get(type).push({ listener, once });
  }

  removeEventListener(type, listener) {
    const entries = this._listeners.get(type);
    if (!entries) return;
    this._listeners.set(
      type,
      entries.filter((entry) => entry.listener !== listener)
    );
  }

  dispatchEvent(event) {
    const entries = [...(this._listeners.get(event.type) ?? [])];
    for (const entry of entries) {
      if (entry.once) {
        this.removeEventListener(event.type, entry.listener);
      }
      entry.listener(event);
    }
    return true;
  }

  findByTag(tagName) {
    const target = tagName.toUpperCase();
    const results = [];
    const walk = (node) => {
      if (node.tagName === target) results.push(node);
      for (const child of node.children) walk(child);
    };
    walk(this);
    return results;
  }
}

/**
 * Minimal Document factory returning MockElement instances.
 */
function createMockDocument() {
  return {
    createElement(tag) {
      return new MockElement(tag);
    },
  };
}

describe('AlertStateModel — Synthetic CustomEvent Pipeline (Lesson 19)', () => {
  let model;

  beforeEach(() => {
    model = new AlertStateModel();
  });

  it('exports frozen standardized event constants', () => {
    assert.equal(EVENTS.ALERT_TRIGGERED, 'alert:triggered');
    assert.equal(EVENTS.ALERT_RESOLVED, 'alert:resolved');
    assert.equal(Object.isFrozen(EVENTS), true);
  });

  it('synchronously dispatches a bubbling CustomEvent with structured detail on triggerAlert()', () => {
    let capturedEvent = null;

    model.addEventListener(EVENTS.ALERT_TRIGGERED, (event) => {
      capturedEvent = event;
    });

    const record = model.triggerAlert('INC-401', 'critical', 'Grid voltage drop detected');

    // Synchronous verification: capturedEvent must already be populated immediately
    assert.ok(capturedEvent instanceof CustomEvent);
    assert.equal(capturedEvent.type, EVENTS.ALERT_TRIGGERED);
    assert.equal(capturedEvent.bubbles, true);
    assert.equal(capturedEvent.detail.incidentId, 'INC-401');
    assert.equal(capturedEvent.detail.severity, 'critical');
    assert.equal(capturedEvent.detail.message, 'Grid voltage drop detected');
    assert.ok(typeof capturedEvent.detail.timestamp === 'string');
    assert.equal(model.activeCount, 1);
    assert.deepEqual(model.getAlert('INC-401'), record);
  });

  it('updates internal state and dispatches alert:resolved on resolveAlert()', () => {
    model.triggerAlert('INC-402', 'warning', 'Cooling pump latency elevated');

    let resolvedDetail = null;
    model.addEventListener(EVENTS.ALERT_RESOLVED, (event) => {
      resolvedDetail = event.detail;
    });

    const existed = model.resolveAlert('INC-402');

    assert.equal(existed, true);
    assert.equal(model.activeCount, 0);
    assert.equal(resolvedDetail.incidentId, 'INC-402');
    assert.ok(typeof resolvedDetail.resolvedAt === 'string');
  });

  it('throws TypeError for invalid triggerAlert() inputs', () => {
    assert.throws(() => model.triggerAlert('', 'critical', 'msg'), TypeError);
    assert.throws(() => model.triggerAlert('INC-1', 'unknown', 'msg'), TypeError);
    assert.throws(() => model.triggerAlert('INC-1', 'info', ''), TypeError);
  });
});

describe('IncidentWidget — Spies, WCAG 2.2, XSS Safety & Lifecycle (Lessons 21, 22, 23)', () => {
  let model;
  let mockDoc;
  let container;
  let widget;

  beforeEach(() => {
    model = new AlertStateModel();
    mockDoc = createMockDocument();
    container = mockDoc.createElement('div');
    widget = new IncidentWidget(model, container, mockDoc);
  });

  it('invokes preventDefault() on a mock event spy when dismissing an alert', () => {
    model.triggerAlert('INC-501', 'critical', 'Transformer oil pressure critical');

    let preventDefaultCalled = false;
    const mockEventSpy = {
      type: 'click',
      preventDefault() {
        preventDefaultCalled = true;
      },
    };

    const buttons = container.findByTag('button');
    assert.equal(buttons.length, 1);

    // Trigger dismiss via semantic <button>
    buttons[0].dispatchEvent(mockEventSpy);

    assert.equal(preventDefaultCalled, true, 'Expected preventDefault() to be invoked on mock event spy');
    assert.equal(model.activeCount, 0, 'Expected alert to be resolved in model after dismiss');
  });

  it('auto-detaches dismiss listener via { once: true } after first click', () => {
    model.triggerAlert('INC-502', 'warning', 'Backup generator fuel low');

    let resolveCount = 0;
    model.addEventListener(EVENTS.ALERT_RESOLVED, () => {
      resolveCount += 1;
    });

    const [dismissBtn] = container.findByTag('button');

    dismissBtn.dispatchEvent({ type: 'click', preventDefault() {} });
    dismissBtn.dispatchEvent({ type: 'click', preventDefault() {} });

    assert.equal(resolveCount, 1, 'Dismiss handler with { once: true } must fire only once');
  });

  it('prevents XSS by assigning untrusted payloads strictly via textContent (never innerHTML)', () => {
    const xssPayload = '<img src=x onerror=alert("XSS")>';

    // MockElement throws if innerHTML is ever set
    assert.doesNotThrow(() => {
      model.triggerAlert('INC-XSS', 'critical', xssPayload);
    });

    const paragraphs = container.findByTag('p');
    assert.equal(paragraphs.length, 1);
    assert.equal(paragraphs[0].textContent, xssPayload);
  });

  it('sets role="alert" for critical alerts and role="status" for resolved notices (WCAG 4.1.3)', () => {
    const statusRegion = container.findByTag('div')[0];

    model.triggerAlert('INC-WCAG', 'critical', 'Emergency spillway gate jammed');
    assert.equal(statusRegion.getAttribute('role'), 'alert');
    assert.equal(statusRegion.getAttribute('aria-live'), 'assertive');

    model.resolveAlert('INC-WCAG');
    assert.equal(statusRegion.getAttribute('role'), 'status');
    assert.equal(statusRegion.getAttribute('aria-live'), 'polite');
  });

  it('prevents subsequent handler execution and cleans up DOM/references after destroy()', () => {
    let renderCalls = 0;
    const originalRender = widget.renderAlert.bind(widget);

    // Wrap via spy on model listener execution check: verify DOM stays empty and handler is detached
    model.triggerAlert('INC-601', 'info', 'Initial telemetry heartbeat');
    assert.equal(container.findByTag('li').length, 1);

    // Spy on removeEventListener to confirm exact cached handler detachment
    const removedCalls = [];
    const origRemove = model.removeEventListener.bind(model);
    model.removeEventListener = (type, fn) => {
      removedCalls.push({ type, fn });
      return origRemove(type, fn);
    };

    // Keep reference to cached handler before destroy() nulls it
    const cachedTriggerHandler = widget._onAlertTriggered;
    const cachedResolveHandler = widget._onAlertResolved;

    widget.destroy();

    assert.equal(widget.isDestroyed, true);
    assert.equal(container.children.length, 0, 'Widget root node must be removed from container');
    assert.equal(widget._model, null, 'Model reference must be nulled');
    assert.equal(widget._onAlertTriggered, null, 'Cached handler reference must be nulled');

    assert.ok(
      removedCalls.some((c) => c.type === EVENTS.ALERT_TRIGGERED && c.fn === cachedTriggerHandler),
      'removeEventListener must be called with exact cached trigger handler reference'
    );
    assert.ok(
      removedCalls.some((c) => c.type === EVENTS.ALERT_RESOLVED && c.fn === cachedResolveHandler),
      'removeEventListener must be called with exact cached resolve handler reference'
    );

    // Dispatching after destroy() must NOT execute any widget handler or throw
    widget.renderAlert = (...args) => {
      renderCalls += 1;
      return originalRender(...args);
    };

    model.triggerAlert('INC-602', 'critical', 'Post-destroy event should be ignored');
    assert.equal(renderCalls, 0, 'Destroyed widget must never execute handlers on subsequent events');
    assert.equal(container.children.length, 0);
  });
});
