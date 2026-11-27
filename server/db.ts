import { and, asc, count, eq, gte, inArray, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/mysql2";
import { InsertUser, Reservation, restaurants, reservations, paymentEvents, users } from "../drizzle/schema";
import { ENV } from "./_core/env";

let _db: ReturnType<typeof drizzle> | null = null;
let seedPromise: Promise<void> | null = null;

export const DEMO_RESTAURANTS = [
  { slug: "la-forno", name: "La Forno", cuisine: "Italian · wood-fired", description: "A tiny Roman room for blistered dough, bright sauces and long, unhurried dinners.", neighborhood: "East Quarter", hours: "Daily · 18:00–21:00", maxGuests: 8, accent: "coral", sortOrder: 1 },
  { slug: "casa-feugo", name: "Casa Feugo", cuisine: "Mexican · live fire", description: "Charred citrus, smoky peppers and plates meant to be passed around the table.", neighborhood: "Old Market", hours: "Daily · 18:00–21:00", maxGuests: 6, accent: "saffron", sortOrder: 2 },
  { slug: "takumi-chinese", name: "Takumi Chinese", cuisine: "Cantonese · modern", description: "Silken noodles, hand-folded dumplings and a dining room tuned for conversation.", neighborhood: "Lantern Row", hours: "Daily · 18:00–21:00", maxGuests: 4, accent: "jade", sortOrder: 3 },
  { slug: "takumi-teppanyaki", name: "Takumi Teppanyaki", cuisine: "Japanese · teppan", description: "A front-row seat to the flame, with seasonal produce and precise knife work.", neighborhood: "Harbor Side", hours: "Daily · 18:00–21:00", maxGuests: 4, accent: "ink", sortOrder: 4 },
] as const;

const MAX_GUESTS_BY_SLUG = { "la-forno": 8, "casa-feugo": 6, "takumi-chinese": 4, "takumi-teppanyaki": 4 } as const;

const DEMO_NAMES = [
  ["Maya Haddad", "maya.haddad@example.com", "+1 202 555 0148"],
  ["Omar Rahman", "omar.rahman@example.com", "+1 202 555 0191"],
  ["Nora Bennett", "nora.bennett@example.com", "+1 202 555 0114"],
  ["Sami Kato", "sami.kato@example.com", "+1 202 555 0176"],
];

export async function getDb() {
  if (!_db && ENV.databaseUrl) {
    try {
      _db = drizzle(ENV.databaseUrl);
    } catch (error) {
      console.warn("[Database] Failed to connect:", error);
      _db = null;
    }
  }
  return _db;
}

export async function upsertUser(user: InsertUser): Promise<void> {
  if (!user.openId) throw new Error("User openId is required for upsert");
  const db = await getDb();
  if (!db) throw new Error("Database is not available");
  const values: InsertUser = { openId: user.openId };
  const updateSet: Record<string, unknown> = {};
  const textFields = ["name", "email", "loginMethod"] as const;
  for (const field of textFields) {
    if (user[field] !== undefined) {
      values[field] = user[field] ?? null;
      updateSet[field] = user[field] ?? null;
    }
  }
  if (user.lastSignedIn !== undefined) {
    values.lastSignedIn = user.lastSignedIn;
    updateSet.lastSignedIn = user.lastSignedIn;
  }
  if (user.role !== undefined) {
    values.role = user.role;
    updateSet.role = user.role;
  } else if (user.openId === ENV.ownerOpenId) {
    values.role = "admin";
    updateSet.role = "admin";
  }
  values.lastSignedIn ??= new Date();
  if (Object.keys(updateSet).length === 0) updateSet.lastSignedIn = new Date();
  await db.insert(users).values(values).onDuplicateKeyUpdate({ set: updateSet });
}

export async function getUserByOpenId(openId: string) {
  const db = await getDb();
  if (!db) return undefined;
  const result = await db.select().from(users).where(eq(users.openId, openId)).limit(1);
  return result[0];
}

export async function seedDatabase() {
  if (seedPromise) return seedPromise;
  seedPromise = (async () => {
    const db = await getDb();
    if (!db) return;
    const existing = await db.select({ total: count() }).from(restaurants);
    if (Number(existing[0]?.total ?? 0) === 0) {
      await db.insert(restaurants).values(DEMO_RESTAURANTS.map(({ maxGuests: _maxGuests, ...item }) => item));
    }
    for (const restaurant of DEMO_RESTAURANTS) {
      await db.update(restaurants).set({ cuisine: restaurant.cuisine, hours: restaurant.hours }).where(eq(restaurants.slug, restaurant.slug));
    }
    const restaurantRows = await db.select().from(restaurants).orderBy(asc(restaurants.sortOrder));
    const reservationCount = await db.select({ total: count() }).from(reservations);
    if (Number(reservationCount[0]?.total ?? 0) > 0) return;
    const today = new Date();
    const isoDate = (offset: number) => {
      const date = new Date(today);
      date.setDate(today.getDate() + offset);
      return date.toISOString().slice(0, 10);
    };
    const demo = restaurantRows.flatMap((restaurant, index) => {
      const person = DEMO_NAMES[index];
      return [
        { confirmationCode: `SW${String(2400 + index).padStart(4, "0")}`, restaurantId: restaurant.id, date: isoDate(index + 1), time: ["19:00", "20:30", "18:30", "21:00"][index], guests: [2, 4, 3, 2][index], seating: (["dining", "counter", "outdoor", "private"] as const)[index], roomNumber: index === 3 ? "Harbor 2" : null, guestName: person[0], email: person[1], phone: person[2], notes: ["Window seat if possible", "Birthday dinner", "No peanuts, please", "Celebrating an anniversary"][index], status: "confirmed" as const, paymentStatus: "not_required" as const },
      ];
    });
    await db.insert(reservations).values(demo);
  })().catch(error => {
    console.warn("[Database] Demo seed skipped:", error instanceof Error ? error.message : error);
  });
  return seedPromise;
}

export async function listRestaurants() {
  const db = await getDb();
  if (!db) return DEMO_RESTAURANTS.map((restaurant, index) => ({ ...restaurant, id: index + 1, createdAt: new Date() }));
  const rows = await db.select().from(restaurants).orderBy(asc(restaurants.sortOrder));
  return rows.map(restaurant => ({ ...restaurant, maxGuests: MAX_GUESTS_BY_SLUG[restaurant.slug as keyof typeof MAX_GUESTS_BY_SLUG] ?? 4 }));
}

export async function getRestaurantBySlug(slug: string) {
  const rows = await listRestaurants();
  return rows.find(row => row.slug === slug);
}

export async function getAvailability(restaurantId: number, date: string, time: string, seating: string) {
  const db = await getDb();
  if (!db) return { capacity: 45, booked: 0, available: 45 };
  const rows = await db.select({ booked: sql<number>`coalesce(sum(${reservations.guests}), 0)` }).from(reservations).where(and(eq(reservations.restaurantId, restaurantId), eq(reservations.date, date), eq(reservations.time, time), eq(reservations.seating, seating as "dining" | "counter" | "outdoor" | "private"), inArray(reservations.status, ["confirmed", "pending_payment"])));
  const booked = Number(rows[0]?.booked ?? 0);
  return { capacity: 45, booked, available: Math.max(0, 45 - booked) };
}

export async function createReservation(input: Omit<typeof reservations.$inferInsert, "id" | "createdAt">) {
  const db = await getDb();
  if (!db) throw new Error("Database is not available");
  const availability = await getAvailability(input.restaurantId, input.date, input.time, input.seating);
  if (input.guests > availability.available) {
    const error = new Error(`Only ${availability.available} seats remain for this seating.`);
    error.name = "CAPACITY_REACHED";
    throw error;
  }
  const confirmationCode = input.confirmationCode || `SW${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
  await db.insert(reservations).values({ ...input, confirmationCode });
  const rows = await db.select().from(reservations).where(eq(reservations.confirmationCode, confirmationCode)).limit(1);
  return rows[0];
}

export async function listReservations(filters?: { date?: string; restaurantId?: number; status?: string }) {
  const db = await getDb();
  if (!db) return [];
  const clauses = [];
  if (filters?.date) clauses.push(eq(reservations.date, filters.date));
  if (filters?.restaurantId) clauses.push(eq(reservations.restaurantId, filters.restaurantId));
  if (filters?.status && ["confirmed", "cancelled", "pending_payment"].includes(filters.status)) clauses.push(eq(reservations.status, filters.status as "confirmed" | "cancelled" | "pending_payment"));
  const query = db.select({ reservation: reservations, restaurant: restaurants }).from(reservations).innerJoin(restaurants, eq(reservations.restaurantId, restaurants.id)).orderBy(asc(reservations.date), asc(reservations.time));
  const rows = clauses.length ? await query.where(and(...clauses)) : await query;
  return rows.map(row => ({ ...row.reservation, restaurantName: row.restaurant.name, restaurantSlug: row.restaurant.slug }));
}

export async function getReservationByCode(confirmationCode: string) {
  const db = await getDb();
  if (!db) return undefined;
  const rows = await db.select({ reservation: reservations, restaurant: restaurants }).from(reservations).innerJoin(restaurants, eq(reservations.restaurantId, restaurants.id)).where(eq(reservations.confirmationCode, confirmationCode)).limit(1);
  const row = rows[0];
  return row ? { ...row.reservation, restaurantName: row.restaurant.name } : undefined;
}

export async function cancelReservation(id: number) {
  const db = await getDb();
  if (!db) return undefined;
  await db.update(reservations).set({ status: "cancelled", cancelledAt: new Date() }).where(and(eq(reservations.id, id), eq(reservations.status, "confirmed")));
  const rows = await db.select().from(reservations).where(eq(reservations.id, id)).limit(1);
  return rows[0];
}

export async function savePaymentEvent(event: { stripeEventId: string; eventType: string; reservationId?: number }) {
  const db = await getDb();
  if (!db) return;
  await db.insert(paymentEvents).values(event).onDuplicateKeyUpdate({ set: { eventType: event.eventType } });
}

export async function updatePaymentBySession(sessionId: string, status: "paid" | "failed") {
  const db = await getDb();
  if (!db) return undefined;
  await db.update(reservations).set({ paymentStatus: status, status: status === "paid" ? "confirmed" : "pending_payment" }).where(eq(reservations.stripeSessionId, sessionId));
  const rows = await db.select().from(reservations).where(eq(reservations.stripeSessionId, sessionId)).limit(1);
  return rows[0];
}
