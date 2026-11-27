import { int, mysqlEnum, mysqlTable, text, timestamp, varchar } from "drizzle-orm/mysql-core";

export const users = mysqlTable("users", {
  id: int("id").autoincrement().primaryKey(),
  openId: varchar("openId", { length: 64 }).notNull().unique(),
  name: text("name"),
  email: varchar("email", { length: 320 }),
  loginMethod: varchar("loginMethod", { length: 64 }),
  role: mysqlEnum("role", ["user", "admin"]).default("user").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  lastSignedIn: timestamp("lastSignedIn").defaultNow().notNull(),
});

export const restaurants = mysqlTable("restaurants", {
  id: int("id").autoincrement().primaryKey(),
  slug: varchar("slug", { length: 48 }).notNull().unique(),
  name: varchar("name", { length: 120 }).notNull(),
  cuisine: varchar("cuisine", { length: 120 }).notNull(),
  description: text("description").notNull(),
  neighborhood: varchar("neighborhood", { length: 120 }).notNull(),
  hours: varchar("hours", { length: 120 }).notNull(),
  accent: varchar("accent", { length: 24 }).notNull(),
  sortOrder: int("sortOrder").notNull().default(0),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
});

export const reservations = mysqlTable("reservations", {
  id: int("id").autoincrement().primaryKey(),
  confirmationCode: varchar("confirmationCode", { length: 16 }).notNull().unique(),
  restaurantId: int("restaurantId").notNull(),
  date: varchar("date", { length: 10 }).notNull(),
  time: varchar("time", { length: 5 }).notNull(),
  guests: int("guests").notNull(),
  seating: mysqlEnum("seating", ["dining", "counter", "outdoor", "private"]).notNull(),
  roomNumber: varchar("roomNumber", { length: 24 }),
  guestName: varchar("guestName", { length: 120 }).notNull(),
  email: varchar("email", { length: 320 }),
  phone: varchar("phone", { length: 40 }).notNull(),
  notes: text("notes"),
  status: mysqlEnum("status", ["confirmed", "cancelled", "pending_payment"]).notNull().default("confirmed"),
  paymentStatus: mysqlEnum("paymentStatus", ["not_required", "unavailable", "pending", "paid", "failed"]).notNull().default("not_required"),
  stripeSessionId: varchar("stripeSessionId", { length: 128 }),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  cancelledAt: timestamp("cancelledAt"),
});

export const paymentEvents = mysqlTable("payment_events", {
  id: int("id").autoincrement().primaryKey(),
  stripeEventId: varchar("stripeEventId", { length: 128 }).notNull().unique(),
  eventType: varchar("eventType", { length: 80 }).notNull(),
  reservationId: int("reservationId"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
});

export type User = typeof users.$inferSelect;
export type InsertUser = typeof users.$inferInsert;
export type Restaurant = typeof restaurants.$inferSelect;
export type Reservation = typeof reservations.$inferSelect;
