import crypto from "node:crypto";
import { Router } from "express";
import { DateTime } from "luxon";
import { atomic, audit, db, D, fail, money } from "./db.js";
import { admin } from "./auth.js";
import { business, orderInclude } from "./orders.js";
import { priceItem, workflow } from "./pricing.js";
import { priceAddons } from "./addons.js";
import { z, decimal, paymentSchema, addonSchema, text } from "./validation.js";
import { decodePaymentReceipt } from "./payment-receipt.js";
import { resolvePaymentTime } from "./payment-time.js";

export const historicalOrders = Router();

const historicalOrderSchema = z
  .object({
    requestKey: z.string().uuid(),
    historicalDate: z.iso.date(),
    historicalTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Enter a valid receiving time").optional(),
    customerId: text,
    washingMachine: z.string().trim().max(80).optional().transform((v) => v || null),
    status: z.enum(workflow),
    items: z
      .array(
        z
          .object({
            serviceId: text,
            actualQuantity: decimal(3),
            express: z.boolean(),
          })
          .strict(),
      )
      .min(1)
      .max(30),
    addons: addonSchema,
    payment: paymentSchema.optional(),
    paymentArrangement: z.enum(["PAY_ON_PICKUP", "PAY_LATER"]).default("PAY_ON_PICKUP"),
  })
  .strict()
  .refine((v) => !v.payment || v.paymentArrangement !== "PAY_LATER", {
    message: "Pay Later orders cannot be marked paid at creation",
    path: ["paymentArrangement"],
  })
  .refine((v) => v.status !== "CLAIMED" || !!v.payment, {
    message: "A claimed historical transaction must include payment",
    path: ["payment"],
  });

historicalOrders.post("/historical", admin, async (req, res) => {
  const data = historicalOrderSchema.parse(req.body);
  const result = await atomic(async (tx) => {
    const existing = await tx.order.findUnique({
      where: { requestKey: data.requestKey },
      include: orderInclude,
    });
    if (existing) return existing;

    const cfg = await business(tx);
    const today = DateTime.now().setZone(cfg.timezone).startOf("day");
    const selectedDay = DateTime.fromISO(data.historicalDate, {
      zone: cfg.timezone,
    }).startOf("day");
    if (!selectedDay.isValid) fail(400, "Invalid historical transaction date");
    if (selectedDay > today)
      fail(400, "Admin manual entries cannot use a future date");

    const customer = await tx.customer.findUnique({
      where: { id: data.customerId },
    });
    if (!customer) fail(404, "Customer not found");

    const lines = [];
    for (const item of data.items) {
      const service = await tx.service.findUnique({
        where: { id: item.serviceId },
      });
      lines.push(priceItem(service, item));
    }
    const addons = await priceAddons(tx, data.addons, true);
    const total = money([...lines, ...addons].reduce((sum, l) => sum.add(l.total), new D(0)));
    if (total.gt("9999999999.99"))
      fail(400, "Order total exceeds the supported limit");

    // Interpret the selected receiving time in the shop timezone. Retain the
    // legacy fallback for older clients that do not submit a time.
    const isToday = selectedDay.hasSame(today, "day");
    const historicalAt = data.historicalTime
      ? DateTime.fromISO(`${data.historicalDate}T${data.historicalTime}`, { zone: cfg.timezone })
      : isToday
        ? DateTime.now().setZone(cfg.timezone)
        : selectedDay.plus({ hours: 12 });
    if (!historicalAt.isValid || (data.historicalTime &&
        historicalAt.toFormat("yyyy-MM-dd'T'HH:mm") !== `${data.historicalDate}T${data.historicalTime}`))
      fail(400, "Invalid receiving date and time");
    if (historicalAt.toMillis() > Date.now())
      fail(400, "Receiving date and time cannot be in the future");
    const actualPaidAt = data.payment?.paidAtLocal
      ? await resolvePaymentTime(tx, data.payment.paidAtLocal, historicalAt.toJSDate())
      : null;
    const turnaroundHours = lines.every((l) => l.express)
      ? cfg.expressHours
      : cfg.regularHours;
    const estimatedFrom = historicalAt.plus({ hours: turnaroundHours });
    const estimatedTo = estimatedFrom.plus({ hours: cfg.windowHours });
    const stageIndex = workflow.indexOf(data.status);
    const history = workflow.slice(0, stageIndex + 1).map((newStatus, index) => ({
      oldStatus: index ? workflow[index - 1] : null,
      newStatus,
      userId: req.user.id,
      ...(newStatus === "WASHING" && data.washingMachine
        ? { washingMachine: data.washingMachine }
        : {}),
      createdAt: (isToday ? historicalAt : historicalAt.plus({ minutes: index })).toJSDate(),
    }));

    const number =
      await tx.$queryRaw`SELECT nextval(pg_get_serial_sequence('"Order"', 'number'))::int AS n`;
    const orderNumber = `L-${selectedDay.toFormat("yyyyLLdd")}-${String(number[0].n).padStart(5, "0")}`;

    const order = await tx.order.create({
      data: {
        number: number[0].n,
        orderNumber,
        requestKey: data.requestKey,
        trackingToken: crypto.randomBytes(24).toString("hex"),
        customerId: customer.id,
        customerName: customer.name,
        customerPhone: customer.phone,
        customerRoomUnit: customer.roomUnit,
        washingMachine: data.washingMachine,
        userId: req.user.id,
        status: data.status,
        paymentStatus: data.payment ? "PAID" : "UNPAID",
        paymentArrangement: data.paymentArrangement,
        total,
        estimatedFrom: estimatedFrom.toJSDate(),
        estimatedTo: estimatedTo.toJSDate(),
        claimedAt:
          data.status === "CLAIMED"
            ? (isToday ? historicalAt : historicalAt.plus({ minutes: stageIndex })).toJSDate()
            : null,
        createdAt: historicalAt.toJSDate(),
        items: { create: lines },
        addons: { create: addons },
        statusHistory: { create: history },
        ...(data.payment
          ? {
              payment: {
                create: {
                  userId: req.user.id,
                  method: data.payment.method,
                  provider: data.payment.method === "OTHERS" ? data.payment.provider : null,
                  reference:
                    data.payment.method !== "CASH"
                      ? data.payment.reference
                      : null,
                  amount: total,
                  createdAt: actualPaidAt || historicalAt.toJSDate(),
                  ...decodePaymentReceipt(data.payment.receiptDataUrl),
                },
              },
            }
          : {}),
      },
      include: orderInclude,
    });

    await audit(tx, req.user.id, "HISTORICAL_ORDER_CREATED", "Order", order.id, {
      orderNumber,
      historicalDate: data.historicalDate,
      historicalTime: historicalAt.toFormat("HH:mm"),
      receivedAt: historicalAt.toISO(),
      status: data.status,
      paymentMethod: data.payment?.method || "UNPAID",
      paymentProvider: data.payment?.provider || null,
      ...(data.payment ? { actualPaidAt: (actualPaidAt || historicalAt.toJSDate()).toISOString() } : {}),
      total: total.toString(),
      inventoryAdjusted: false,
    });

    return order;
  });
  res.status(201).json(result);
});
