const form = document.querySelector('#checkin-form');
const accessTokenInput = document.querySelector('#access-token');
const eventIdInput = document.querySelector('#event-id');
const ticketCodeInput = document.querySelector('#ticket-code');
const manualButton = document.querySelector('#manual-checkin');
const startCameraButton = document.querySelector('#start-camera');
const stopCameraButton = document.querySelector('#stop-camera');
const video = document.querySelector('#camera-preview');
const canvas = document.querySelector('#qr-frame');
const message = document.querySelector('#checkin-message');
const context = canvas.getContext('2d', { willReadFrequently: true });

let stream;
let animationFrame;
let scanning = false;
let requestInProgress = false;
let cameraGeneration = 0;

function showMessage(text) {
  message.textContent = text;
}

function stopCamera() {
  cameraGeneration += 1;
  scanning = false;
  if (animationFrame !== undefined) {
    window.cancelAnimationFrame(animationFrame);
    animationFrame = undefined;
  }
  if (stream) {
    for (const track of stream.getTracks()) track.stop();
    stream = undefined;
  }
  video.srcObject = null;
  video.hidden = true;
  startCameraButton.disabled = requestInProgress;
  stopCameraButton.disabled = true;
}

function requestFailureMessage(payload, response) {
  const code = payload?.error?.code;
  if (code === 'ALREADY_CHECKED_IN') return payload.error.message;
  if (code === 'FORBIDDEN') {
    return 'Forbidden: use an active Staff account assigned to this event.';
  }
  if (code === 'UNAUTHENTICATED') {
    return 'Unauthorized: provide a valid Staff access token.';
  }
  if (response.status === 429) return 'Too many attempts. Wait before scanning another ticket.';
  return payload?.error?.message || 'The ticket was rejected.';
}

async function submitTicketCode(ticketCode, source) {
  if (requestInProgress) return;
  const code = typeof ticketCode === 'string' ? ticketCode.trim() : '';
  if (!code) {
    showMessage('Enter a ticket code or scan a QR code.');
    return;
  }
  if (!accessTokenInput.value.trim() || !eventIdInput.value.trim()) {
    if (source === 'camera') {
      stopCamera();
      startCameraButton.disabled = false;
    }
    showMessage('Enter the Staff access token and event ID before checking in.');
    return;
  }

  requestInProgress = true;
  startCameraButton.disabled = true;
  stopCameraButton.disabled = true;
  manualButton.disabled = true;
  if (source === 'camera') showMessage('Ticket detected. Checking admission...');
  else showMessage('Checking ticket…');
  stopCamera();
  startCameraButton.disabled = true;
  try {
    const response = await fetch('/api/checkin', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${accessTokenInput.value.trim()}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        eventId: eventIdInput.value.trim(),
        ticketCode: code,
      }),
    });
    const payload = await response.json();
    if (!response.ok) {
      showMessage(requestFailureMessage(payload, response));
      return;
    }
    showMessage(`Admission confirmed for ${payload.reference} at ${payload.checkedInAt}.`);
    ticketCodeInput.value = '';
  } catch {
    showMessage('The check-in request could not be completed. Check the connection and try again.');
  } finally {
    requestInProgress = false;
    manualButton.disabled = false;
    startCameraButton.disabled = false;
  }
}

function scanFrame() {
  if (!scanning || requestInProgress) return;

  try {
    if (video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0) {
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      context.drawImage(video, 0, 0, canvas.width, canvas.height);
      const image = context.getImageData(0, 0, canvas.width, canvas.height);
      const result = window.jsQR(image.data, image.width, image.height, {
        inversionAttempts: 'dontInvert',
      });
      if (result && typeof result.data === 'string' && result.data.trim()) {
        scanning = false;
        animationFrame = undefined;
        void submitTicketCode(result.data, 'camera');
        return;
      }
      showMessage('Camera is active. Point it at a ticket QR code.');
    }
  } catch {
    stopCamera();
    startCameraButton.disabled = false;
    showMessage('QR decoding failed. Enter the ticket code manually or restart the camera.');
    return;
  }
  animationFrame = window.requestAnimationFrame(scanFrame);
}

async function startCamera() {
  if (stream || requestInProgress) return;
  if (!accessTokenInput.value.trim() || !eventIdInput.value.trim()) {
    showMessage('Enter the Staff access token and event ID before starting the camera.');
    return;
  }
  if (!navigator.mediaDevices?.getUserMedia) {
    showMessage('Camera access is unavailable. Use HTTPS or localhost, or enter the ticket code manually.');
    return;
  }

  const generation = ++cameraGeneration;
  startCameraButton.disabled = true;
  showMessage('Requesting camera access…');
  try {
    const cameraStream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: 'environment' } },
    });
    if (generation !== cameraGeneration) {
      for (const track of cameraStream.getTracks()) track.stop();
      return;
    }
    stream = cameraStream;
    video.srcObject = stream;
    video.hidden = false;
    await video.play();
    if (generation !== cameraGeneration) return;
    scanning = true;
    stopCameraButton.disabled = false;
    showMessage('Camera is active. Point it at a ticket QR code.');
    animationFrame = window.requestAnimationFrame(scanFrame);
  } catch (error) {
    if (stream) stopCamera();
    if (error?.name === 'NotAllowedError' || error?.name === 'PermissionDeniedError') {
      showMessage('Camera permission was denied. Allow camera access in browser settings or enter the ticket code manually.');
    } else if (error?.name === 'NotFoundError') {
      showMessage('No camera was found. Enter the ticket code manually.');
    } else {
      showMessage('Could not start the camera. Use HTTPS or localhost, check browser permissions, or enter the ticket code manually.');
    }
    startCameraButton.disabled = false;
  }
}

form.addEventListener('submit', (event) => {
  event.preventDefault();
  void submitTicketCode(ticketCodeInput.value, 'manual');
});

startCameraButton.addEventListener('click', () => {
  void startCamera();
});

stopCameraButton.addEventListener('click', () => {
  stopCamera();
  showMessage('Camera stopped. Start it again to scan another ticket, or enter a code manually.');
});

window.addEventListener('pagehide', stopCamera);
