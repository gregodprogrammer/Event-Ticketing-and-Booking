const form = document.querySelector('#ticket-form');
const message = document.querySelector('#ticket-message');

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  message.textContent = '';
  const reference = document.querySelector('#reference').value.trim();
  const token = document.querySelector('#token').value.trim();
  try {
    const response = await fetch(`/api/bookings/${encodeURIComponent(reference)}/ticket`, {
      headers: { authorization: `Bearer ${token}` },
    });
    const payload = await response.json();
    if (!response.ok) {
      throw new Error(payload.error?.message || 'Ticket unavailable');
    }
    document.querySelector('#event-title').textContent = payload.eventTitle || 'Event';
    document.querySelector('#reference-output').textContent = payload.reference;
    document.querySelector('#quantity-output').textContent = String(payload.quantity);
    document.querySelector('#ticket-code').textContent = payload.ticketCode;
    window.renderTicketQr(document.querySelector('#qr-image'), payload.qrDataUrl);
    document.querySelector('#ticket').hidden = false;
  } catch (error) {
    document.querySelector('#ticket').hidden = true;
    message.textContent = error.message;
  }
});
