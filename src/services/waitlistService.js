import { DomainError } from '../domain/errors.js';
import { newId, referenceCode } from '../domain/ids.js';
import { requireQuantity, requireText } from '../domain/validation.js';
import { requireActor } from './eventService.js';

function publicBooking(booking) {
  const { id, userId, chargeId, operation, ...visible } = booking;
  return visible;
}

function publicOffer(offer) {
  const { attendeeId, eventId, waitlistEntryId, ...visible } = offer;
  return visible;
}

export function createWaitlistService({
  repository,
  now = () => new Date(),
  offerDurationMs = 10 * 60 * 1000,
}) {
  if (!Number.isSafeInteger(offerDurationMs) || offerDurationMs <= 0) {
    throw new TypeError('offerDurationMs must be a positive integer');
  }

  async function uniqueReference() {
    let reference;
    do {
      reference = referenceCode();
    } while (await repository.findBookingByReference(reference));
    return reference;
  }

  async function offerAvailable(tierId) {
    const tier = await repository.findTier(tierId);
    if (!tier) throw new DomainError('NOT_FOUND', 'Ticket tier not found');
    const entries = await repository.listWaitingEntries(tierId);
    const entry = entries[0];
    if (!entry || tier.capacity - tier.sold < entry.quantity) return undefined;

    const createdAt = now();
    const offer = await repository.createWaitlistOffer({
      id: newId(),
      waitlistEntryId: entry.id,
      createdAt: createdAt.toISOString(),
      expiresAt: new Date(createdAt.getTime() + offerDurationMs).toISOString(),
    });
    return offer ? publicOffer(offer) : undefined;
  }

  async function expireOffer(offer, currentTime = now()) {
    const expired = await repository.expireWaitlistOffer(offer.id, currentTime.toISOString());
    if (!expired) return undefined;
    await offerAvailable(expired.tierId);
    return publicOffer(expired);
  }

  async function expireDueOffers(currentTime = now()) {
    const dueOffers = await repository.listExpiredWaitlistOffers(currentTime.toISOString());
    let expiredCount = 0;
    for (const offer of dueOffers) {
      if (await expireOffer(offer, currentTime)) expiredCount += 1;
    }
    return expiredCount;
  }

  return {
    async join(actorId, input) {
      const attendeeId = requireActor(actorId);
      if (input === null || typeof input !== 'object' || Array.isArray(input)) {
        throw new DomainError('VALIDATION', 'Request body must be a JSON object');
      }
      const tierId = requireText(input.tierId, 'tierId');
      const quantity = requireQuantity(input.quantity);
      const tier = await repository.findTier(tierId);
      if (!tier) throw new DomainError('NOT_FOUND', 'Ticket tier not found');
      const event = await repository.findEvent(tier.eventId);
      if (!event || event.status !== 'published') {
        throw new DomainError('INVALID_STATE', 'This event is not open for waitlist requests');
      }

      const entry = await repository.addWaitlistEntry({
        id: newId(),
        attendeeId,
        eventId: event.id,
        tierId,
        quantity,
        createdAt: now().toISOString(),
      });
      await offerAvailable(tierId);
      return {
        waitlistEntryId: entry.id,
        tierId,
        quantity,
        position: entry.position,
        status: entry.status,
      };
    },

    offerAvailable,

    async getOffer(actorId, offerId) {
      const attendeeId = requireActor(actorId);
      const offer = await repository.findWaitlistOfferById(requireText(offerId, 'offerId'));
      if (!offer) throw new DomainError('NOT_FOUND', 'Waitlist offer not found');
      if (offer.attendeeId !== attendeeId) {
        throw new DomainError('FORBIDDEN', 'Only the offer recipient can view this offer');
      }
      if (offer.status === 'offered' && Date.parse(offer.expiresAt) <= now().getTime()) {
        await expireOffer(offer);
        return publicOffer(await repository.findWaitlistOfferById(offer.id));
      }
      return publicOffer(offer);
    },

    async listMyOffers(actorId) {
      const attendeeId = requireActor(actorId);
      await expireDueOffers(now());
      const offers = await repository.listWaitlistOffersForAttendee(attendeeId);
      return offers.map(publicOffer);
    },

    async acceptOffer(actorId, offerId) {
      const attendeeId = requireActor(actorId);
      const offer = await repository.findWaitlistOfferById(requireText(offerId, 'offerId'));
      if (!offer) throw new DomainError('NOT_FOUND', 'Waitlist offer not found');
      if (offer.attendeeId !== attendeeId) {
        throw new DomainError('FORBIDDEN', 'Only the offer recipient can accept this offer');
      }
      const currentTime = now();
      if (
        offer.status === 'expired' ||
        (offer.status === 'offered' && Date.parse(offer.expiresAt) <= currentTime.getTime())
      ) {
        if (offer.status === 'offered') await expireOffer(offer, currentTime);
        throw new DomainError('OFFER_EXPIRED', 'This waitlist offer has expired');
      }
      if (offer.status !== 'offered') {
        throw new DomainError('INVALID_TRANSITION', 'This waitlist offer is no longer active');
      }

      const tier = await repository.findTier(offer.tierId);
      const event = tier && await repository.findEvent(tier.eventId);
      if (!tier || !event || event.status !== 'published') {
        throw new DomainError('INVALID_STATE', 'This event is not open for booking');
      }
      const booking = {
        id: newId(),
        reference: await uniqueReference(),
        userId: attendeeId,
        eventId: event.id,
        tierId: tier.id,
        quantity: offer.quantity,
        amountCents: tier.priceCents * offer.quantity,
        status: 'pending',
        createdAt: currentTime.toISOString(),
      };
      const accepted = await repository.acceptWaitlistOffer({
        offerId: offer.id,
        attendeeId,
        booking,
        now: currentTime.toISOString(),
      });
      if (!accepted) {
        const latest = await repository.findWaitlistOfferById(offer.id);
        if (latest?.status === 'offered' && Date.parse(latest.expiresAt) <= now().getTime()) {
          await expireOffer(latest);
          throw new DomainError('OFFER_EXPIRED', 'This waitlist offer has expired');
        }
        throw new DomainError('INVALID_TRANSITION', 'This waitlist offer is no longer active');
      }
      await offerAvailable(offer.tierId);
      return publicBooking(accepted);
    },

    expireDueOffers,
  };
}
