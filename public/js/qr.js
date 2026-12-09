// This renderer intentionally only receives a QR image from the backend.
// Ticket signing remains on the server and no signing secret is loaded here.
window.renderTicketQr = function renderTicketQr(imageElement, qrDataUrl) {
  if (!(imageElement instanceof HTMLImageElement)) {
    throw new TypeError('Expected an image element');
  }
  if (typeof qrDataUrl !== 'string' || !qrDataUrl.startsWith('data:image/png;base64,')) {
    throw new TypeError('Expected a backend-generated PNG QR data URL');
  }
  imageElement.src = qrDataUrl;
};
