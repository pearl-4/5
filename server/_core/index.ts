import "dotenv/config";
import crypto from "node:crypto";
import express, { type Request, type Response } from "express";
import { createServer } from "http";
import { createExpressMiddleware } from "@trpc/server/adapters/express";
import { registerOAuthRoutes } from "./oauth";
import { publicPlatformScript } from "./publicConfig";
import { appRouter } from "../routers";
import { createContext } from "./context";
import { serveStatic, setupVite } from "./vite";
import { ENV } from "./env";
import { cancelReservation, createReservation, getAvailability, getReservationByCode, getRestaurantBySlug, listRestaurants, listReservations, savePaymentEvent, seedDatabase, updatePaymentBySession } from "../db";

const staffSessions = new Set<string>();
const staffStreams = new Set<Response>();
const allowedTimes = new Set(["10:00", "10:30", "11:00", "11:30", "12:00", "12:30", "13:00", "13:30", "14:00", "14:30", "15:00"]);

function isSecureRequest(req: Request) { return req.headers["x-forwarded-proto"] === "https" || req.secure; }
function cookieOptions(req: Request) { return `Path=/; HttpOnly; Max-Age=28800; SameSite=${isSecureRequest(req) ? "None" : "Lax"}${isSecureRequest(req) ? "; Secure" : ""}`; }
function getStaffToken(req: Request) { return req.headers.cookie?.match(/(?:^|;\s*)slotwise_staff=([^;]+)/)?.[1]; }
function isStaff(req: Request) { const token = getStaffToken(req); return Boolean(token && staffSessions.has(token)); }
function requireStaff(req: Request, res: Response) { if (!isStaff(req)) { res.status(401).json({ error: "Staff authentication required." }); return false; } return true; }
function sendEvent(payload: unknown) { const message = `data: ${JSON.stringify(payload)}\n\n`; for (const stream of staffStreams) stream.write(message); }
function clean(value: unknown) { return typeof value === "string" ? value.trim() : ""; }
function bookingDate() { const now = new Date(); if (now.getHours() > 15 || (now.getHours() === 15 && now.getMinutes() > 0)) now.setDate(now.getDate() + 1); return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`; }
function validDate(value: string) { return /^\d{4}-\d{2}-\d{2}$/.test(value) && value === bookingDate(); }
function makeConfirmationCode() { return `SW${Date.now().toString(36).slice(-7).toUpperCase()}`; }

function stripeSignatureValid(rawBody: Buffer, signature: string | undefined) {
  if (!ENV.stripeWebhookSecret || !signature) return false;
  const timestamp = signature.match(/(?:^|,)t=(\d+)/)?.[1];
  const signatureValue = signature.match(/(?:^|,)v1=([^,]+)/)?.[1];
  if (!timestamp || !signatureValue) return false;
  const expected = crypto.createHmac("sha256", ENV.stripeWebhookSecret).update(`${timestamp}.${rawBody.toString("utf8")}`).digest("hex");
  try { return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(signatureValue)); } catch { return false; }
}

async function createStripeSession(reservation: Awaited<ReturnType<typeof getReservationByCode>>, origin: string) {
  if (!ENV.stripeSecretKey || !reservation) return null;
  const params = new URLSearchParams();
  params.set("mode", "payment");
  params.set("line_items[0][price_data][currency]", "usd");
  params.set("line_items[0][price_data][product_data][name]", `four pearl reservation · ${reservation.restaurantName}`);
  params.set("line_items[0][price_data][product_data][description]", `Table for ${reservation.guests} on ${reservation.date} at ${reservation.time}`);
  params.set("line_items[0][price_data][unit_amount]", "500");
  params.set("line_items[0][quantity]", "1");
  if (reservation.email) params.set("customer_email", reservation.email);
  params.set("client_reference_id", reservation.confirmationCode);
  params.set("metadata[reservation_id]", String(reservation.id));
  params.set("metadata[confirmation_code]", reservation.confirmationCode);
  params.set("success_url", `${origin}/?payment=success&reservation=${reservation.confirmationCode}`);
  params.set("cancel_url", `${origin}/?payment=cancelled&reservation=${reservation.confirmationCode}`);
  const response = await fetch("https://api.stripe.com/v1/checkout/sessions", { method: "POST", headers: { Authorization: `Bearer ${ENV.stripeSecretKey}`, "Content-Type": "application/x-www-form-urlencoded" }, body: params });
  if (!response.ok) throw new Error("Stripe could not create the test checkout session.");
  return await response.json() as { id: string; url: string };
}

async function startServer() {
  const app = express();
  const server = createServer(app);

  app.get("/api/health", (_req, res) => res.json({ status: "ok", service: "slotwise" }));
  app.get("/api/platform/config.js", (_req, res) => { res.set("Cache-Control", "no-store").type("application/javascript").send(publicPlatformScript()); });

  // Stripe requires the exact raw bytes for signature verification; keep this route ahead of JSON parsing.
  app.post("/api/stripe/webhook", express.raw({ type: "application/json" }), async (req, res) => {
    const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.from("");
    if (!stripeSignatureValid(rawBody, req.headers["stripe-signature"] as string | undefined)) return res.status(400).json({ error: "Invalid Stripe signature." });
    try {
      const event = JSON.parse(rawBody.toString("utf8")) as { id: string; type: string; data: { object: { id?: string; metadata?: { reservation_id?: string }; payment_status?: string } } };
      const object = event.data?.object;
      await savePaymentEvent({ stripeEventId: event.id, eventType: event.type, reservationId: object?.metadata?.reservation_id ? Number(object.metadata.reservation_id) : undefined });
      if (event.type === "checkout.session.completed" && object?.id) await updatePaymentBySession(object.id, "paid");
      if (event.type === "payment_intent.payment_failed" && object?.id) await updatePaymentBySession(object.id, "failed");
      sendEvent({ type: "payment.updated" });
      return res.json({ received: true });
    } catch { return res.status(400).json({ error: "Invalid webhook payload." }); }
  });

  app.use(express.json({ limit: "1mb" }));
  app.use(express.urlencoded({ limit: "1mb", extended: true }));

  app.get("/api/restaurants", async (_req, res) => res.json(await listRestaurants()));
  app.get("/api/availability", async (req, res) => {
    const restaurantId = Number(req.query.restaurantId);
    const date = clean(req.query.date); const time = clean(req.query.time);
    if (!Number.isInteger(restaurantId) || !validDate(date) || !allowedTimes.has(time)) return res.status(400).json({ error: "Reservations are available from 10:00 to 15:00. After 15:00, the next booking day opens automatically." });
    return res.json(await getAvailability(restaurantId, date, time, "dining"));
  });
  app.post("/api/reservations", async (req, res) => {
    try {
      const body = req.body as Record<string, unknown>;
      const restaurantSlug = clean(body.restaurantSlug); const date = clean(body.date); const time = clean(body.time); const seating = "dining" as const;
      const guests = Number(body.guests); const name = clean(body.name); const phone = clean(body.phone);
      const roomNumber = clean(body.roomNumber); const notes = clean(body.notes);
      if (!restaurantSlug || !validDate(date) || !allowedTimes.has(time) || !Number.isInteger(guests) || guests < 1 || guests > 8) return res.status(400).json({ error: "Bookings are available for the current booking day only, from 10:00 to 15:00. After 15:00, the next day opens automatically." });
      if (name.length < 2 || name.length > 120 || phone.length < 7 || phone.length > 40 || roomNumber.length < 1 || roomNumber.length > 24 || notes.length > 500) return res.status(400).json({ error: "Room number is required. Please check the contact details and optional notes." });
      const restaurant = await getRestaurantBySlug(restaurantSlug);
      if (!restaurant) return res.status(404).json({ error: "That restaurant could not be found." });
      if (guests > restaurant.maxGuests) return res.status(400).json({ error: `${restaurant.name} accepts a maximum of ${restaurant.maxGuests} guests per reservation.` });
      const availability = await getAvailability(restaurant.id, date, time, seating);
      if (guests > availability.available) return res.status(409).json({ error: `Only ${availability.available} seats remain for this time.` });
      const wantsDeposit = body.depositRequested === true;
      const paymentStatus = wantsDeposit ? (ENV.stripeSecretKey ? "pending" : "unavailable") : "not_required";
      const status = wantsDeposit && ENV.stripeSecretKey ? "pending_payment" : "confirmed";
      const created = await createReservation({ confirmationCode: makeConfirmationCode(), restaurantId: restaurant.id, date, time, guests, seating, roomNumber: roomNumber || null, guestName: name, email: null, phone, notes: notes || null, status, paymentStatus, stripeSessionId: null, cancelledAt: null });
      if (!created) return res.status(500).json({ error: "The reservation could not be saved." });
      let checkoutUrl: string | undefined;
      if (wantsDeposit && ENV.stripeSecretKey) {
        const origin = `${req.protocol}://${req.get("host")}`;
        const session = await createStripeSession({ ...created, restaurantName: restaurant.name }, origin);
        checkoutUrl = session?.url;
        if (session?.id) {
          const db = await import("../db");
          // Store the minimal Stripe identifier needed for webhook fulfillment.
          const connection = await db.getDb();
          if (connection) { const { reservations } = await import("../../drizzle/schema"); const { eq } = await import("drizzle-orm"); await connection.update(reservations).set({ stripeSessionId: session.id }).where(eq(reservations.id, created.id)); }
        }
      }
      sendEvent({ type: "reservation.created", reservationId: created.id });
      return res.status(201).json({ confirmationCode: created.confirmationCode, restaurantName: restaurant.name, date, time, guests, checkoutUrl, paymentUnavailable: wantsDeposit && !ENV.stripeSecretKey });
    } catch (error) {
      if (error instanceof Error && error.name === "CAPACITY_REACHED") return res.status(409).json({ error: error.message });
      console.error("[Reservations] create failed", error);
      return res.status(500).json({ error: "We could not save that reservation. Please try again." });
    }
  });

  app.get("/api/staff/session", (req, res) => res.json({ authenticated: isStaff(req) }));
  app.post("/api/staff/login", (req, res) => {
    if (clean(req.body?.passcode) !== ENV.staffPasscode) return res.status(401).json({ error: "Invalid staff passcode." });
    const token = crypto.randomBytes(24).toString("hex"); staffSessions.add(token); res.setHeader("Set-Cookie", `slotwise_staff=${token}; ${cookieOptions(req)}`); return res.json({ authenticated: true });
  });
  app.post("/api/staff/logout", (req, res) => { const token = getStaffToken(req); if (token) staffSessions.delete(token); res.setHeader("Set-Cookie", `slotwise_staff=; ${cookieOptions(req)}; Max-Age=0`); return res.json({ authenticated: false }); });
  app.get("/api/staff/reservations", async (req, res) => { if (!requireStaff(req, res)) return; const restaurantId = req.query.restaurantId ? Number(req.query.restaurantId) : undefined; return res.json(await listReservations({ date: clean(req.query.date) || undefined, restaurantId: Number.isInteger(restaurantId) ? restaurantId : undefined, status: clean(req.query.status) || undefined })); });
  app.post("/api/staff/reservations/:id/cancel", async (req, res) => { if (!requireStaff(req, res)) return; const reservation = await cancelReservation(Number(req.params.id)); if (!reservation) return res.status(404).json({ error: "Reservation not found." }); sendEvent({ type: "reservation.cancelled", reservationId: reservation.id }); return res.json(reservation); });
  app.get("/api/staff/events", (req, res) => { if (!requireStaff(req, res)) return; res.setHeader("Content-Type", "text/event-stream"); res.setHeader("Cache-Control", "no-cache"); res.setHeader("Connection", "keep-alive"); res.flushHeaders(); res.write(`data: ${JSON.stringify({ type: "connected" })}\n\n`); staffStreams.add(res); const heartbeat = setInterval(() => res.write(": heartbeat\n\n"), 25000); req.on("close", () => { clearInterval(heartbeat); staffStreams.delete(res); }); });

  registerOAuthRoutes(app);
  app.use("/api/trpc", createExpressMiddleware({ router: appRouter, createContext }));

  await seedDatabase();
  if (process.env.NODE_ENV === "development") await setupVite(app, server); else serveStatic(app);
  const port = Number(process.env.PORT || "3000");
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid PORT");
  server.on("error", error => { console.error("Server failed:", error.message); process.exit(1); });
  server.listen(port, "0.0.0.0", () => console.log(`Server listening on port ${port}`));
}

startServer().catch(error => { console.error(error); process.exit(1); });
