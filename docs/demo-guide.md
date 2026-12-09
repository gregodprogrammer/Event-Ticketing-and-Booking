# Build 9 demo guide

## Run

```bash
nvm use 22
npm ci
TICKET_TOKEN_SECRET="$(openssl rand -base64 48)" npm start
```

Open `http://localhost:3000`, `http://localhost:3000/tickets`, and
`http://localhost:3000/checkin`. Camera access is restricted by browsers to
secure contexts: use `localhost` for local demos or HTTPS for a deployed site.

## Manual browser journey

1. Register or activate the organizer and staff accounts.
2. Create and publish an event with a ticket tier.
3. Assign the staff account to the event using the existing staff assignment API.
4. Register an attendee, create a booking, and pay it.
5. Open `/tickets`, enter the booking reference and attendee access token.
6. Show the backend-generated signed QR and ticket code.
7. Open `/checkin`, enter the staff access token and event ID, then start the
   camera and scan the attendee QR code. Allow camera access when prompted.
8. The first scan is admitted. Start the camera again and scan the same ticket
   to show the duplicate result and first-use time.
9. Also paste the displayed ticket code into Manual entry fallback and submit.
10. Try an attendee token or an unassigned staff token to show forbidden access.

The camera is requested with an environment-facing preference on mobile.
Permission denial, missing cameras, or insecure non-local HTTP deployments show
a manual-entry fallback. Stopping scanning or leaving the page stops the media
tracks.

## Verify

```bash
nvm use 22
npm test
git diff --check
git status --short
```
