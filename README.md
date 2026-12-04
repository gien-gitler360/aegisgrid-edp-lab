# AegisGrid — Decoupled Incident Telemetry & Alert System

![AegisGrid CI](https://github.com/gien-gitler360/aegisgrid-edp-lab/actions/workflows/ci.yml/badge.svg)

Core event-driven telemetry ingestion and operator alert subsystem for **AegisGrid**, a municipal infrastructure monitoring platform. Built for **IT 307/307L Event-Driven Programming (Module IV Capstone Lab)** using zero third-party runtime or testing dependencies.

---

## System Architecture

```text
+-------------------+        Raw Sensor Packet        +-------------------------------+
|   Field Sensors   | ------------------------------> |       TelemetryBroker         |
|  (Grid / Water)   |   { sensorId, reading, unit }   |    (Node.js EventEmitter)     |
+-------------------+                                 +---------------+---------------+
                                                                      |
                           +------------------------------------------+--------------------+
                           |                                          |                    |
                  [validation fails]                         [reading < 85]        [reading >= 85]
                           |                                          |                    |
                           v                                          v                    v
                 'error' (TypeError)                        'telemetry:normal'   'telemetry:critical'
                 [Fallback Handler]                                                        |
                                                                                           | forwardAlert()
                                                                                           | (HTTP POST / fetch)
                                                                                           v
+-----------------------------------+   CustomEvent    +-----------------------------------+
|         IncidentWidget            | <--------------- |         AlertStateModel           |
|  - Cached bound handlers          |  alert:triggered |  - Extends native EventTarget     |
|  - { once: true } dismiss button  |  alert:resolved  |  - Zero DOM / View references     |
|  - textContent-only (XSS-safe)    | ---------------> |  - Synchronous dispatchEvent()    |
|  - WCAG 2.2 ARIA live regions     |  resolveAlert()  +-----------------------------------+
|  - destroy() memory teardown      |
+-----------------------------------+
```

---

## Event Topic Contract

| Layer | Event Constant / Topic | Emitter | Payload Schema (`detail` / argument) | Notes |
| :--- | :--- | :--- | :--- | :--- |
| **Client** | `EVENTS.ALERT_TRIGGERED` (`"alert:triggered"`) | `AlertStateModel` | `{ incidentId: string, severity: 'critical'\|'warning'\|'info', message: string, timestamp: string }` | Synchronous `CustomEvent` with `bubbles: true, cancelable: true`. |
| **Client** | `EVENTS.ALERT_RESOLVED` (`"alert:resolved"`) | `AlertStateModel` | `{ incidentId: string, resolvedAt: string }` | Updates ARIA live region to `role="status"` and removes alert card. |
| **Server** | `TELEMETRY_EVENTS.CRITICAL` (`"telemetry:critical"`) | `TelemetryBroker` | `{ sensorId: string, reading: number, unit: string, receivedAt: string }` | Emitted when `reading >= criticalThreshold` (default `85`) or `severity === 'critical'`. |
| **Server** | `TELEMETRY_EVENTS.NORMAL` (`"telemetry:normal"`) | `TelemetryBroker` | `{ sensorId: string, reading: number, unit: string, receivedAt: string }` | Emitted for valid packets below the critical threshold. |
| **Server** | `TELEMETRY_EVENTS.FORWARDED` (`"telemetry:forwarded"`) | `TelemetryBroker` | `{ payload: object, status: number, data: unknown }` | Emitted after successful HTTP 2xx webhook delivery via `forwardAlert()`. |
| **Server** | `TELEMETRY_EVENTS.ERROR` (`"error"`) | `TelemetryBroker` | `TypeError` (validation) or `Error` (HTTP/network) | Caught by safe fallback error handler in `createSafeTelemetryBroker()`. |

---

## Project Structure

```text
aegisgrid-edp-lab/
├── .github/
│   └── workflows/
│       └── ci.yml                  # Automated node:test CI pipeline on push/PR to main
├── src/
│   ├── client/
│   │   ├── AlertStateModel.js      # Zero-DOM EventTarget domain model (Lesson 19)
│   │   ├── IncidentWidget.js       # Memory-safe, WCAG 2.2 & XSS-safe UI widget (Lessons 21 & 23)
│   │   └── index.html              # Accessible operator dashboard shell (Lesson 23)
│   └── server/
│       └── TelemetryBroker.js      # Node.js EventEmitter ingestion worker (Lessons 20 & 21)
├── tests/
│   ├── client-events.test.js       # Synthetic CustomEvent, spy, XSS, WCAG & teardown tests
│   └── telemetry.test.js           # Async EventEmitter & global.fetch HTTP 200/500 stub tests
├── .gitignore
├── package.json                    # ESM ("type": "module") + native node:test script
└── README.md
```

---

## Local Setup & Verification

### Prerequisites
- **Node.js 20.x or 22.x** (native `EventTarget`, `CustomEvent`, `fetch`, and `node:test` require zero npm installs).

### 1. Run the Automated Test Suite
```bash
npm test
```
For detailed spec-style output:
```bash
npm run test:verbose
```

### 2. Launch the Operator Dashboard
Because `src/client/index.html` uses native ES Modules (`<script type="module">`), serve the project over a local HTTP server:
```bash
npx serve .
# or using Python:
python3 -m http.server 8080
```
Then open `http://localhost:8080/src/client/index.html` in your browser. Use `Tab`, `Enter`, and `Space` to test full keyboard operability (WCAG 2.1.1) and click **Test XSS Payload** to verify safe `textContent` rendering.

---

## Key Engineering Controls

- **Zero-View-Reference Domain Model:** `AlertStateModel` extends native `EventTarget` with no `window` or `document` dependencies.
- **Lapsed-Listener Prevention:** `IncidentWidget` caches bound references (`this._onAlertTriggered`, `this._onAlertResolved`), uses `{ once: true }` for dismiss buttons, and cleans up via `destroy()`. `TelemetryBroker.shutdown()` detaches tracked listeners with `.off()` and clears all remaining listeners with `.removeAllListeners()`.
- **XSS Prevention:** Zero `innerHTML` usage across the entire repository; all DOM nodes are created via `document.createElement()` and populated strictly via `.textContent`.
- **WCAG 2.2 Compliance:** Dynamic `role="alert"` (`aria-live="assertive"`) for critical incidents, `role="status"` (`aria-live="polite"`) for resolved notices, semantic `<button type="button">` controls, skip-to-content link, and high-contrast `:focus-visible` outlines.
- **Automated CI/CD:** `.github/workflows/ci.yml` runs `node --test` on Node 20.x and 22.x for every push and pull request targeting `main`.
