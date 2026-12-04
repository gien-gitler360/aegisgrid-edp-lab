/**
 * @fileoverview Native node:test suite for TelemetryBroker.
 * Validates EventEmitter ingestion channels, TypeError emission on malformed payloads,
 * safe fallback error handling, shutdown() listener teardown, and async global.fetch
 * stubs for HTTP 200 and HTTP 500 responses (Lessons 20, 21 & 22).
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import {
  TelemetryBroker,
  TELEMETRY_EVENTS,
  createSafeTelemetryBroker,
} from '../src/server/TelemetryBroker.js';

describe('TelemetryBroker — EventEmitter Ingestion & Validation (Lesson 20)', () => {
  let broker;

  beforeEach(() => {
    broker = new TelemetryBroker({ criticalThreshold: 85 });
  });

  afterEach(() => {
    broker.shutdown();
  });

  it('emits telemetry:normal for valid readings below the critical threshold', () => {
    let received = null;
    broker.on(TELEMETRY_EVENTS.NORMAL, (payload) => {
      received = payload;
    });

    const accepted = broker.ingestPacket({
      sensorId: 'SENS-01',
      reading: 42.5,
      unit: 'C',
    });

    assert.equal(accepted, true);
    assert.equal(received.sensorId, 'SENS-01');
    assert.equal(received.reading, 42.5);
    assert.equal(received.unit, 'C');
    assert.ok(typeof received.receivedAt === 'string');
  });

  it('emits telemetry:critical for valid readings at or above the critical threshold', () => {
    let received = null;
    broker.on(TELEMETRY_EVENTS.CRITICAL, (payload) => {
      received = payload;
    });

    const accepted = broker.ingestPacket({
      sensorId: 'SENS-99',
      reading: 98.4,
      unit: 'C',
    });

    assert.equal(accepted, true);
    assert.equal(received.sensorId, 'SENS-99');
    assert.equal(received.reading, 98.4);
  });

  it('emits an explicit error event with a TypeError instance for malformed payloads', () => {
    const errors = [];
    broker.on(TELEMETRY_EVENTS.ERROR, (err) => {
      errors.push(err);
    });

    const invalidPackets = [
      null,
      { sensorId: '', reading: 50, unit: 'C' },
      { sensorId: 'SENS-02', reading: Number.NaN, unit: 'C' },
      { sensorId: 'SENS-03', reading: '75', unit: 'C' },
      { sensorId: 'SENS-04', reading: 75, unit: '' },
    ];

    for (const badPacket of invalidPackets) {
      const accepted = broker.ingestPacket(badPacket);
      assert.equal(accepted, false);
    }

    assert.equal(errors.length, invalidPackets.length);
    for (const err of errors) {
      assert.ok(err instanceof TypeError, 'Malformed payload must emit a TypeError instance');
    }
  });

  it('prevents unhandled error crashes when initialized via createSafeTelemetryBroker()', () => {
    const loggedMessages = [];
    const safeBroker = createSafeTelemetryBroker({
      errorLogger: (msg) => loggedMessages.push(msg),
    });

    assert.doesNotThrow(() => {
      safeBroker.ingestPacket({ sensorId: 'SENS-BAD', reading: Infinity, unit: 'PSI' });
    });

    assert.equal(loggedMessages.length, 1);
    assert.match(loggedMessages[0], /TypeError/);
    safeBroker.shutdown();
  });

  it('clears all listeners on shutdown() to prevent lapsed listeners and MaxListenersExceededWarning', () => {
    broker.attachFallbackErrorHandler();
    broker.on(TELEMETRY_EVENTS.CRITICAL, () => {});
    broker.on(TELEMETRY_EVENTS.NORMAL, () => {});

    assert.ok(broker.listenerCount(TELEMETRY_EVENTS.ERROR) >= 1);
    assert.equal(broker.listenerCount(TELEMETRY_EVENTS.CRITICAL), 1);
    assert.equal(broker.listenerCount(TELEMETRY_EVENTS.NORMAL), 1);

    broker.shutdown();

    assert.equal(broker.isShutdown, true);
    assert.equal(broker.listenerCount(TELEMETRY_EVENTS.ERROR), 0);
    assert.equal(broker.listenerCount(TELEMETRY_EVENTS.CRITICAL), 0);
    assert.equal(broker.listenerCount(TELEMETRY_EVENTS.NORMAL), 0);
    assert.equal(broker.eventNames().length, 0);
  });
});

describe('TelemetryBroker — Async Boundary & global.fetch Network Stubs (Lesson 22)', () => {
  let broker;
  let originalFetch;

  beforeEach(() => {
    originalFetch = global.fetch;
    broker = new TelemetryBroker({
      webhookUrl: 'https://aegisgrid.internal/api/alerts',
    });
  });

  afterEach(() => {
    global.fetch = originalFetch;
    broker.shutdown();
  });

  it('forwards telemetry payload successfully on HTTP 200 using stubbed global.fetch', async () => {
    const fetchCalls = [];
    global.fetch = async (url, init) => {
      fetchCalls.push({ url, init });
      return {
        ok: true,
        status: 200,
        statusText: 'OK',
        async json() {
          return { acknowledged: true, ticketId: 'ACK-200' };
        },
      };
    };

    let forwardedEvent = null;
    broker.on(TELEMETRY_EVENTS.FORWARDED, (eventData) => {
      forwardedEvent = eventData;
    });

    const payload = { sensorId: 'SENS-200', reading: 92, unit: 'C' };
    const result = await broker.forwardAlert(payload);

    assert.equal(fetchCalls.length, 1);
    assert.equal(fetchCalls[0].url, 'https://aegisgrid.internal/api/alerts');
    assert.equal(fetchCalls[0].init.method, 'POST');
    assert.deepEqual(JSON.parse(fetchCalls[0].init.body), payload);

    assert.equal(result.status, 200);
    assert.deepEqual(result.data, { acknowledged: true, ticketId: 'ACK-200' });
    assert.equal(forwardedEvent.status, 200);
  });

  it('rejects and emits an error event on HTTP 500 server failure using stubbed global.fetch', async () => {
    global.fetch = async () => ({
      ok: false,
      status: 500,
      statusText: 'Internal Server Error',
      async json() {
        return { error: 'Upstream database unavailable' };
      },
    });

    let emittedError = null;
    broker.on(TELEMETRY_EVENTS.ERROR, (err) => {
      emittedError = err;
    });

    const payload = { sensorId: 'SENS-500', reading: 101, unit: 'C' };

    await assert.rejects(
      async () => {
        await broker.forwardAlert(payload);
      },
      (err) => {
        assert.ok(err instanceof Error);
        assert.equal(err.status, 500);
        assert.match(err.message, /HTTP 500/);
        return true;
      }
    );

    assert.ok(emittedError instanceof Error);
    assert.equal(emittedError.status, 500);
  });

  it('rejects and emits an error event when global.fetch fails due to network outage', async () => {
    global.fetch = async () => {
      throw new Error('ECONNREFUSED: telemetry gateway unreachable');
    };

    let emittedError = null;
    broker.on(TELEMETRY_EVENTS.ERROR, (err) => {
      emittedError = err;
    });

    await assert.rejects(
      async () => {
        await broker.forwardAlert({ sensorId: 'SENS-NET', reading: 90, unit: 'PSI' });
      },
      /ECONNREFUSED/
    );

    assert.ok(emittedError instanceof Error);
    assert.match(emittedError.message, /ECONNREFUSED/);
  });
});
