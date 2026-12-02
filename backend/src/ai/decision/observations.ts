import { selectPeriodSessions } from "../../efficiency.js";
import type { DeliveryDocument, MerchantDocument } from "../../model.js";
import type { DeliverySessionDocument } from "../../sessionModel.js";
import type { Interval } from "./scope.js";

export type DeliveryObservation = Pick<DeliveryDocument, "merchantId" | "pickedUpAt" | "sessionId" | "payout" | "distanceMiles" | "platform">;
export type MerchantObservation = Pick<MerchantDocument, "_id" | "location">;

export function selectSessions(sessions: DeliverySessionDocument[], deliveries: DeliveryObservation[], interval: Interval) {
  const start = new Date(interval.start);
  const end = new Date(interval.endExclusive);
  const { included, excludedBoundaryCrossingCount } = selectPeriodSessions(sessions, start, end);
  const invalidSessions = sessions.filter((row) => row.startedAt >= start && row.startedAt < end && !(row.endedAt > row.startedAt));
  const links = new Map<string, DeliveryObservation[]>();
  for (const delivery of deliveries) {
    if (!delivery.sessionId) continue;
    const key = delivery.sessionId.toHexString();
    const group = links.get(key) ?? [];
    group.push(delivery);
    links.set(key, group);
  }
  const records = included.map((session) => {
    const linked = links.get(session._id.toHexString()) ?? [];
    const inSession = linked.filter(({ pickedUpAt }) => pickedUpAt >= session.startedAt && pickedUpAt < session.endedAt);
    return { session, linked, inSession, pending: Boolean(session.associationIntegrity) };
  });
  return { records, excludedBoundaryCrossingCount, invalidSessions, invalidSessionCount: invalidSessions.length };
}
export type SessionSelection = ReturnType<typeof selectSessions>;
