# Build 9 security checklist

- [x] Ticket tokens use HMAC-SHA256 with a dedicated `TICKET_TOKEN_SECRET`.
- [x] Access-token and ticket-token secrets are separate.
- [x] Startup rejects identical configured access-token and ticket-token secrets.
- [x] Production startup rejects missing or short ticket secrets.
- [x] QR payloads contain only the booking reference and issued-at timestamp.
- [x] QR codes are generated only for paid, owned bookings by the backend.
- [x] Ticket verification requires strict encoding and a constant-time signature check.
- [x] Database booking status, event ID and paid state remain the authority for validity.
- [x] Staff-only check-in uses the existing access-token role guard.
- [x] Staff assignment to the actual booking event is checked.
- [x] SQLite check-in is a conditional `UPDATE`; the affected-row count decides the winner.
- [x] Memory and SQLite repositories use equivalent single-winner check-in behavior.
- [x] Cancelled, refunded and already checked-in bookings are rejected.
- [x] Security headers are applied to API and static responses.
- [x] CSP allows only same-origin scripts, styles and connections.
- [x] Login and check-in rate limits use socket IP addresses, not spoofable forwarded headers.
- [x] Rate-limit state is process-local and bounded.
- [x] CI runs `npm test` on pushes and pull requests.

## Secret generation and rotation

Generate a separate secret with `openssl rand -base64 48`. Set it as
`TICKET_TOKEN_SECRET` outside Git. Rotate it during a maintenance window: old
ticket codes become invalid as soon as the application verifies against the new
secret, so operators should drain or reissue tickets during rotation.

## Deployment considerations

The in-memory limiter is process-local and cannot coordinate multiple instances;
use a shared limiter at the load balancer or application layer in a scaled
deployment. Terminate TLS at the reverse proxy and do not trust proxy forwarding
headers unless trusted-proxy settings are implemented explicitly.

`public/checkin.html` uses the browser camera only to capture pixels and decode
the QR token with jsQR. The backend remains the authority for ticket validity.
Manual paste entry remains available. Camera permission requires HTTPS or
localhost. The QR generation package is server-side and no signing secret is
delivered to the browser.
