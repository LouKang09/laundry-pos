import crypto from "node:crypto";
import QRCode from "qrcode";
import { Router } from "express";
import { db, atomic, D, money, audit, fail } from "./db.js";
import {
  z,
  text,
  pageNumber,
  orderSchema,
  paymentSchema,
} from "./validation.js";
import { priceItem, workflow } from "./pricing.js";
import { priceAddons, consumeAddons } from "./addons.js";
import { admin } from "./auth.js";
import { decodePaymentReceipt } from "./payment-receipt.js";
import { DateTime } from "luxon";
import { resolvePaymentTime } from "./payment-time.js";
export const orders = Router();
export const orderInclude = {
  items: { orderBy: { id: "asc" } },
  addons: { orderBy: { id: "asc" } },
  payment: {
    select: {
      id: true,
      method: true,
      provider: true,
      amount: true,
      reference: true,
      receiptMime: true,
      createdAt: true,
    },
  },
  user: { select: { id: true, name: true } },
};
export const business = async (tx = db) =>
  (await tx.setting.findUnique({ where: { key: "business" } }))?.value || {
    name: "Laundry POS",
    timezone: "Asia/Manila",
    regularHours: 24,
    expressHours: 6,
    windowHours: 4,
  };
async function getOrder(tx, id) {
  const o = await tx.order.findUnique({ where: { id }, include: orderInclude });
  if (!o) fail(404, "Order not found");
  return o;
}
async function receive(tx, order, userId, payment, userRole) {
  if (order.status === "CANCELLED")
    fail(409, "Cancelled orders cannot receive payment");
  if (order.paymentStatus === "PAID") fail(409, "This order is already paid");
  if (payment.paidAtLocal && userRole !== "ADMIN")
    fail(403, "Only Admin can enter a historical payment date");
  const paidAt = await resolvePaymentTime(tx, payment.paidAtLocal, order.createdAt);
  const receipt = decodePaymentReceipt(payment.receiptDataUrl);
  await tx.payment.create({
    data: {
      orderId: order.id,
      userId,
      method: payment.method,
      provider: payment.method === "OTHERS" ? payment.provider : null,
      reference: payment.method !== "CASH" ? payment.reference : null,
      amount: order.total,
      ...(paidAt ? { createdAt: paidAt } : {}),
      ...receipt,
    },
  });
  await tx.order.update({
    where: { id: order.id },
    data: { paymentStatus: "PAID" },
  });
  await audit(tx, userId, "PAYMENT_RECEIVED", "Order", order.id, {
    method: payment.method,
    ...(payment.provider ? { provider: payment.provider } : {}),
    amount: order.total.toString(),
    ...(paidAt ? { actualPaidAt: paidAt.toISOString() } : {}),
  });
}
async function consume(tx, order, userId) {
  for (const line of order.items) {
    const usages = await tx.serviceInventoryUsage.findMany({
      where: { serviceId: line.serviceId },
    });
    for (const usage of usages) {
      const qty = new D(usage.quantityPerUnit)
        .mul(line.actualQuantity)
        .toDecimalPlaces(3, D.ROUND_HALF_UP);
      if (qty.isZero()) continue;
      const item = await tx.inventoryItem.findUnique({
        where: { id: usage.inventoryItemId },
      });
      if (!item.active || item.stock.lt(qty))
        fail(
          409,
          `Insufficient ${item.name}. Replenish inventory before washing.`,
        );
      const updated = await tx.inventoryItem.update({
        where: { id: item.id },
        data: { stock: { decrement: qty } },
      });
      await tx.inventoryTransaction.create({
        data: {
          itemId: item.id,
          type: "CONSUMPTION",
          quantity: qty.negated(),
          stockAfter: updated.stock,
          reason: `Service use: ${order.orderNumber}`,
          userId,
          orderId: order.id,
        },
      });
      await audit(tx, userId, "INVENTORY_CHANGED", "InventoryItem", item.id, {
        orderId: order.id,
        quantity: qty.negated().toString(),
      });
    }
  }
}
orders.post("/", async (req, res) => {
  if (req.user.role !== "LAUNDRY_STAFF")
    fail(403, "Only Laundry Staff can create and save new orders");
  const data = orderSchema.parse(req.body);
  const result = await atomic(async (tx) => {
    const existing = await tx.order.findUnique({
      where: { requestKey: data.requestKey },
      include: orderInclude,
    });
    if (existing) {
      if (existing.userId !== req.user.id) fail(409, "Duplicate request key");
      return existing;
    }
    const customer = await tx.customer.findUnique({
      where: { id: data.customerId },
    });
    if (!customer) fail(404, "Customer not found");
    const lines = [];
    for (const item of data.items)
      lines.push(
        priceItem(
          await tx.service.findUnique({ where: { id: item.serviceId } }),
          item,
        ),
      );
    const addons = await priceAddons(tx, data.addons);
    const total = money([...lines, ...addons].reduce((sum, l) => sum.add(l.total), new D(0)));
    if (total.gt("9999999999.99"))
      fail(400, "Order total exceeds the supported limit");
    const config = await business(tx),
      now = new Date();
    const hours = lines.every((l) => l.express)
      ? config.expressHours
      : config.regularHours;
    const from = data.estimatedFrom
      ? new Date(data.estimatedFrom)
      : new Date(now.getTime() + hours * 3600000);
    const to = data.estimatedTo
      ? new Date(data.estimatedTo)
      : new Date(from.getTime() + config.windowHours * 3600000);
    if (from < now) fail(400, "Pickup estimate cannot be in the past");
    const number =
      await tx.$queryRaw`SELECT nextval(pg_get_serial_sequence('"Order"', 'number'))::int AS n`;
    const orderNumber = `L-${DateTime.now().setZone(config.timezone).toFormat("yyyyLLdd")}-${String(number[0].n).padStart(5, "0")}`;
    const o = await tx.order.create({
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
        total,
        paymentArrangement: data.paymentArrangement,
        estimatedFrom: from,
        estimatedTo: to,
        items: { create: lines },
        addons: { create: addons },
        statusHistory: {
          create: { newStatus: "RECEIVED", userId: req.user.id },
        },
      },
      include: orderInclude,
    });
    await consumeAddons(tx, addons, o, req.user.id);
    await audit(tx, req.user.id, "ORDER_CREATED", "Order", o.id, {
      orderNumber,
      total: total.toString(),
    });
    if (data.payment) await receive(tx, o, req.user.id, data.payment, req.user.role);
    return getOrder(tx, o.id);
  });
  res.status(201).json(result);
});
orders.get("/", async (req, res) => {
  const q = z
      .string()
      .max(200)
      .parse(req.query.q || ""),
    page = pageNumber.parse(req.query.page),
    view = z
      .enum(["orders", "pickup", "transactions", "customer"])
      .parse(req.query.view || "orders");
  const deletedView = req.query.deleted === "1" || req.query.deleted === "true";
  if (deletedView && (view !== "transactions" || req.user.role !== "ADMIN"))
    fail(403, "Deleted transactions are available to Admin only");
  const requestedStatus = req.query.status
    ? z.enum([...workflow, "CANCELLED"]).parse(req.query.status)
    : undefined;
  const cfg = await business(),
    from = DateTime.now().setZone(cfg.timezone).startOf("day"),
    to = from.plus({ days: 1 }),
    today = { gte: from.toJSDate(), lt: to.toJSDate() },
    staffToday = req.user.role === "LAUNDRY_STAFF";
  let scope = {};
  if (view === "orders") {
    const active = ["RECEIVED", "WASHING", "DRYING", "FOLDING"];
    if (requestedStatus && !active.includes(requestedStatus))
      fail(400, "That status is not shown in Orders");
    scope = {
      status: requestedStatus || { in: active },
      ...(staffToday ? { createdAt: today } : {}),
    };
  } else if (view === "pickup") {
    if (requestedStatus && requestedStatus !== "READY")
      fail(400, "Pickup only shows Ready orders");
    scope = { status: "READY" };
  } else if (view === "transactions") {
    if (!deletedView && requestedStatus && !workflow.includes(requestedStatus))
      fail(400, "Invalid transaction status");
    // Transactions is the permanent claim ledger for both Admin and Staff.
    // Restricting Staff to claimedAt=today hid past and historical transactions
    // even though those claimed orders still existed in the database.
    scope = deletedView ? {} : req.query.activity ? {} : { status: "CLAIMED" };
  } else {
    scope = {
      ...(requestedStatus ? { status: requestedStatus } : {}),
      ...(staffToday ? { createdAt: today } : {}),
    };
  }
  // Activity filters use actual payment/claim timestamps; order-date filters
  // describe the received cohort. Keep deleted records out of normal results.
  const activity = view === "transactions" && !deletedView
    ? z.enum(["ALL", "CLAIMED", "PAID", "UNPAID", "UNCLAIMED", "READY", "RECEIVED", "WASHING", "DRYING", "FOLDING", "CANCELLED"])
        .parse(req.query.activity || "CLAIMED")
    : null;
  let activityDate = null;
  if (activity && req.query.period) {
    const period = z.enum(["Daily", "Weekly", "Monthly", "Yearly", "Custom"]).parse(req.query.period);
    const zone = cfg.timezone;
    let start, end;
    if (period === "Custom") {
      start = DateTime.fromISO(z.iso.date().parse(req.query.from), {zone}).startOf("day");
      end = DateTime.fromISO(z.iso.date().parse(req.query.to), {zone}).startOf("day").plus({days:1});
      if (end <= start) fail(400, "Invalid custom date range");
    } else {
      const d = DateTime.fromISO(z.iso.date().parse(req.query.date || from.toISODate()), {zone});
      const unit = {Daily:"day",Weekly:"week",Monthly:"month",Yearly:"year"}[period];
      start=d.startOf(unit);
      end=start.plus({[unit+"s"]:1});
    }
    activityDate = {gte:start.toJSDate(),lt:end.toJSDate()};
  }
  if (activity) {
    if (activity === "CLAIMED") scope = {status:"CLAIMED",...(activityDate?{claimedAt:activityDate}:{})};
    else if (activity === "PAID") scope = {paymentStatus:"PAID",...(activityDate?{payment:{is:{createdAt:activityDate}}}:{})};
    else if (activity === "UNPAID") scope = {paymentStatus:"UNPAID",status:{not:"CANCELLED"},...(activityDate?{createdAt:activityDate}:{})};
    else if (activity === "UNCLAIMED") scope = {status:{notIn:["CLAIMED","CANCELLED"]},...(activityDate?{createdAt:activityDate}:{})};
    else scope = {...(activity==="ALL"?{}:{status:activity}),...(activityDate?{createdAt:activityDate}:{})};
  }
  const where = {
    ...scope,
    deletedAt: deletedView ? { not: null } : null,
    ...(req.query.customerId
      ? { customerId: String(req.query.customerId) }
      : {}),
    ...(q
      ? {
          OR: [
            { orderNumber: { contains: q, mode: "insensitive" } },
            { customerName: { contains: q, mode: "insensitive" } },
            { customerPhone: { contains: q.replace(/[ ()-]/g, "") || q } },
            { trackingToken: q.replace(/^.*\/track\//, "").toLowerCase() },
          ],
        }
      : {}),
  };
  const [rows, total] = await Promise.all([
    db.order.findMany({
      where,
      include: orderInclude,
      orderBy:
        view === "transactions"
          ? activity === "PAID" ? [{ createdAt: "desc" }] : [{ claimedAt: "desc" }, { createdAt: "desc" }]
          : { createdAt: "desc" },
      take: 30,
      skip: (page - 1) * 30,
    }),
    db.order.count({ where }),
  ]);
  await audit(
    db,
    req.user.id,
    view === "transactions" ? "TRANSACTION_VIEWED" : "ORDER_LIST_VIEWED",
    "Order",
    undefined,
    { page, filtered: !!q, view },
  );
  res.json({ rows, total, page, view });
});
// Admin-only reconciliation counts; these are real database statuses, not
// inferred from the latest page of Transactions or a date-limited dashboard.
orders.get("/transactions/overview", admin, async (req, res) => {
  const [statusGroups, deletedClaimed, formerlyClaimed, paidNotClaimed, missingClaimedAt] =
    await Promise.all([
      db.order.groupBy({
        by: ["status"],
        where: { deletedAt: null },
        _count: { _all: true },
      }),
      db.order.count({ where: { status: "CLAIMED", deletedAt: { not: null } } }),
      db.order.count({
        where: {
          deletedAt: null,
          status: { not: "CLAIMED" },
          statusHistory: { some: { newStatus: "CLAIMED" } },
        },
      }),
      db.order.count({
        where: { deletedAt: null, status: { not: "CLAIMED" }, paymentStatus: "PAID" },
      }),
      db.order.count({ where: { deletedAt: null, status: "CLAIMED", claimedAt: null } }),
    ]);
  const statuses = Object.fromEntries(statusGroups.map(({status, _count}) => [status, _count._all]));
  res.set("Cache-Control", "private, no-store");
  res.json({
    statuses,
    claimed: statuses.CLAIMED || 0,
    ready: statuses.READY || 0,
    active: ["RECEIVED", "WASHING", "DRYING", "FOLDING"]
      .reduce((sum, stage) => sum + (statuses[stage] || 0), 0),
    deletedClaimed, formerlyClaimed, paidNotClaimed, missingClaimedAt,
    activeOrderTotal: Object.values(statuses).reduce((sum, count) => sum + count, 0),
  });
});

orders.get("/scan/:token", async (req, res) => {
  const token = z
    .string()
    .regex(/^[a-f0-9]{48}$/i)
    .transform((v) => v.toLowerCase())
    .parse(req.params.token);
  const o = await db.order.findUnique({
    where: { trackingToken: token },
    select: {
      id: true,
      deletedAt: true,
      orderNumber: true,
      customerName: true,
      customerRoomUnit: true,
      washingMachine: true,
      status: true,
      paymentStatus: true,
      paymentArrangement: true,
    },
  });
  if (!o || o.deletedAt) fail(404, "Order QR was not found");
  const index = workflow.indexOf(o.status),
    nextStatus = index >= 0 && index < workflow.length - 1 ? workflow[index + 1] : null;
  res.json({
    ...o,
    nextStatus,
    blockedReason:
      nextStatus === "CLAIMED" && o.paymentStatus !== "PAID" && o.paymentArrangement !== "PAY_LATER"
        ? "Receive full payment before claiming this order."
        : null,
  });
});
orders.get("/:id/payment-receipt", async (req, res) => {
  const payment = await db.payment.findUnique({
    where: { orderId: req.params.id },
    select: { receiptMime: true, receiptImage: true },
  });
  if (!payment?.receiptImage || !payment.receiptMime)
    fail(404, "No payment receipt was saved for this order");
  res.set("Cache-Control", "private, no-store");
  res.type(payment.receiptMime);
  res.send(Buffer.from(payment.receiptImage));
});

orders.get("/:id", async (req, res) => {
  const o = await getOrder(db, req.params.id);
  const [statusHistory, notifications, transactionHistory] = await Promise.all([
    db.orderStatusHistory.findMany({
      where: { orderId: o.id },
      include: { user: { select: { name: true, email: true } } },
      orderBy: { createdAt: "asc" },
    }),
    db.notification.findMany({
      where: { orderId: o.id },
      orderBy: { createdAt: "asc" },
    }),
    db.auditLog.findMany({
      where: { entity: "Order", entityId: o.id },
      include: { user: { select: { name: true, email: true } } },
      orderBy: { createdAt: "desc" },
      take: 100,
    }),
  ]);
  await audit(db, req.user.id, "ORDER_VIEWED", "Order", o.id);
  res.json({ ...o, statusHistory, notifications, transactionHistory });
});
// Admin-only correction of when the laundry was physically received.
// The order's received timestamp drives its order-date reports; actual payment,
// status transitions, quantities, inventory, and receipt proof are unaffected.
// Keep the correction itself in the audit trail rather than rewriting history.
orders.put("/:id/received-at", admin, async (req, res) => {
  const { receivedAtLocal, reason } = z.object({
    receivedAtLocal: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/, "Enter the received date and time"),
    reason: z.string().trim().min(5, "Explain why the received date is being corrected").max(500),
  }).strict().parse(req.body);
  const result = await atomic(async (tx) => {
    const order = await getOrder(tx, req.params.id);
    if (order.deletedAt || order.status === "CANCELLED")
      fail(409, "Deleted or cancelled transactions cannot change their received date");
    const cfg = await business(tx);
    const receivedAt = DateTime.fromISO(receivedAtLocal, { zone: cfg.timezone });
    if (!receivedAt.isValid || receivedAt.toFormat("yyyy-MM-dd'T'HH:mm") !== receivedAtLocal)
      fail(400, "Enter a valid received date and time");
    const when = receivedAt.toJSDate();
    if (when.getTime() > Date.now() + 60_000)
      fail(400, "Received date and time cannot be in the future");
    if (when.getTime() > (order.payment?.createdAt?.getTime() ?? Infinity))
      fail(400, "Received time cannot be after payment. Correct the payment date first if needed.");
    if (when.getTime() > (order.claimedAt?.getTime() ?? Infinity))
      fail(400, "Received time cannot be after the recorded claim date");
    // A minute-resolution editor should not create an audit event just because
    // the original database timestamp contained seconds.
    const previousMinute = DateTime.fromJSDate(order.createdAt)
      .setZone(cfg.timezone).toFormat("yyyy-MM-dd'T'HH:mm");
    if (receivedAtLocal === previousMinute)
      fail(400, "Select a different received date and time");

    const updated = await tx.order.update({
      where: { id: order.id },
      data: { createdAt: when },
      include: orderInclude,
    });
    await audit(tx, req.user.id, "RECEIVED_DATE_CORRECTED", "Order", order.id, {
      orderNumber: order.orderNumber,
      previousReceivedAt: order.createdAt.toISOString(),
      actualReceivedAt: when.toISOString(),
      reason,
      paymentDateUnchanged: order.payment?.createdAt?.toISOString() || null,
      statusUnchanged: order.status,
      totalUnchanged: order.total.toString(),
      reportingDateChanged: DateTime.fromJSDate(order.createdAt).setZone(cfg.timezone).toISODate()
        !== receivedAt.toISODate(),
    });
    return updated;
  });
  res.json(result);
});

orders.put("/:id", admin, async (req, res) => {
  const v = z.object({
    customerName: text,
    customerPhone: z.union([z.string().trim().regex(/^\+?[0-9 ()-]{7,20}$/).transform((x) => x.replace(/[ ()-]/g, "")), z.literal("")]),
    customerRoomUnit: z.union([z.string().trim().max(80), z.null()]).optional(),
    washingMachine: z.union([z.string().trim().max(80), z.null()]).optional(),
    estimatedFrom: z.union([z.iso.datetime(), z.null()]).optional(),
    estimatedTo: z.union([z.iso.datetime(), z.null()]).optional(),
    items: z.array(z.object({
      serviceId: text,
      actualQuantity: z.union([z.string(), z.number()]).transform(String).refine((x) => /^\d{1,7}(\.\d{1,3})?$/.test(x) && Number(x) > 0, "Enter a valid quantity"),
      express: z.boolean(),
    }).strict()).min(1).max(30),
  }).strict().parse(req.body);
  if (!!v.estimatedFrom !== !!v.estimatedTo ||
      (v.estimatedFrom && v.estimatedTo && v.estimatedFrom >= v.estimatedTo))
    fail(400, "Set a valid pickup window with both start and end");
  const result = await atomic(async (tx) => {
    const old = await getOrder(tx, req.params.id);
    if (old.deletedAt) fail(409, "Deleted transactions cannot be edited");
    const oldLines = old.items.map((i) => ({
      serviceId: i.serviceId,
      actualQuantity: String(i.actualQuantity),
      express: i.express,
    }));
    const normalizedLines = v.items.map((i) => ({
      serviceId: i.serviceId,
      actualQuantity: String(i.actualQuantity),
      express: i.express,
    }));
    // Service/quantity changes require repricing and are only allowed before
    // processing/payment. A speed-only correction on a locked order updates the
    // flag in place, preserving charged rates, item IDs, stock and paid totals.
    const compositionChanged = normalizedLines.length !== oldLines.length ||
      normalizedLines.some((item, index) =>
        item.serviceId !== oldLines[index]?.serviceId ||
        !new D(item.actualQuantity).eq(oldLines[index].actualQuantity)
      );
    const speedChanged = normalizedLines.some((item, index) =>
      item.express !== oldLines[index]?.express);
    const changedLines = compositionChanged || speedChanged;
    const pricingLocked = old.status !== "RECEIVED" || old.paymentStatus !== "UNPAID";
    if (compositionChanged && pricingLocked)
      fail(409, "Services and quantities can only be changed before processing and payment");
    if (speedChanged && old.status === "CANCELLED")
      fail(409, "Speed cannot be changed on a cancelled order");
    let total = old.total;
    if (changedLines && !pricingLocked) {
      const priced = [];
      for (const item of v.items) {
        priced.push(priceItem(await tx.service.findUnique({ where: { id: item.serviceId } }), item));
      }
      total = money([...priced, ...old.addons].reduce((sum, line) => sum.add(line.total), new D(0)));
      await tx.orderItem.deleteMany({ where: { orderId: old.id } });
      await tx.orderItem.createMany({ data: priced.map((line) => ({ ...line, orderId: old.id })) });
    } else if (speedChanged) {
      for (let index = 0; index < old.items.length; index++) {
        if (old.items[index].express !== normalizedLines[index].express) {
          await tx.orderItem.update({
            where: { id: old.items[index].id },
            data: { express: normalizedLines[index].express },
          });
        }
      }
    }
    const before = {
      customerName: old.customerName,
      customerPhone: old.customerPhone,
      customerRoomUnit: old.customerRoomUnit,
      washingMachine: old.washingMachine,
      estimatedFrom: old.estimatedFrom?.toISOString() || null,
      estimatedTo: old.estimatedTo?.toISOString() || null,
      total: old.total.toString(),
      items: old.items.map((i) => ({
        serviceId: i.serviceId, serviceName: i.serviceName,
        actualQuantity: i.actualQuantity.toString(), express: i.express, total: i.total.toString(),
      })),
    };
    const saved = await tx.order.update({
      where: { id: old.id },
      data: {
        customerName: v.customerName,
        customerPhone: v.customerPhone,
        customerRoomUnit: v.customerRoomUnit ?? null,
        washingMachine: v.washingMachine ?? null,
        estimatedFrom: v.estimatedFrom ? new Date(v.estimatedFrom) : null,
        estimatedTo: v.estimatedTo ? new Date(v.estimatedTo) : null,
        ...(changedLines ? { total } : {}),
      },
      include: orderInclude,
    });
    await audit(tx, req.user.id, "TRANSACTION_EDITED", "Order", old.id, {
      before,
      after: {
        customerName: saved.customerName,
        customerPhone: saved.customerPhone,
        customerRoomUnit: saved.customerRoomUnit,
        washingMachine: saved.washingMachine,
        estimatedFrom: saved.estimatedFrom?.toISOString() || null,
        estimatedTo: saved.estimatedTo?.toISOString() || null,
        total: saved.total.toString(),
        items: saved.items.map((i) => ({
          serviceId: i.serviceId, serviceName: i.serviceName,
          actualQuantity: i.actualQuantity.toString(), express: i.express, total: i.total.toString(),
        })),
      },
    });
    return getOrder(tx, saved.id);
  });
  res.json(result);
});
orders.delete("/:id", admin, async (req, res) => {
  const result = await atomic(async (tx) => {
    const order = await getOrder(tx, req.params.id);
    if (order.deletedAt) fail(409, "Transaction is already in Deleted");
    const deletedAt = new Date();
    await tx.order.update({
      where: { id: order.id },
      data: { deletedAt, deletedById: req.user.id },
    });
    await audit(tx, req.user.id, "TRANSACTION_DELETED", "Order", order.id, {
      orderNumber: order.orderNumber,
      total: order.total.toString(),
      status: order.status,
      deletedAt: deletedAt.toISOString(),
    });
    return { ok: true, id: order.id, deletedAt };
  });
  res.json(result);
});
// An unpaid order's payment terms may be changed until it is claimed.
orders.put("/:id/payment-arrangement", async (req, res) => {
  if (!["ADMIN", "LAUNDRY_STAFF"].includes(req.user.role))
    fail(403, "Only authorized POS users can change payment terms");
  const { paymentArrangement } = z.object({
    paymentArrangement: z.enum(["PAY_ON_PICKUP", "PAY_LATER"]),
  }).strict().parse(req.body);
  const saved = await atomic(async (tx) => {
    const order = await getOrder(tx, req.params.id);
    if (order.deletedAt || ["CANCELLED", "CLAIMED"].includes(order.status))
      fail(409, "Only active unclaimed orders can change payment terms");
    if (order.paymentStatus !== "UNPAID" || order.payment)
      fail(409, "Paid transactions cannot change deferred payment terms");
    if (order.paymentArrangement === paymentArrangement)
      fail(400, "The payment arrangement is already selected");
    const updated = await tx.order.update({
      where: { id: order.id },
      data: { paymentArrangement },
    });
    await audit(tx, req.user.id, "PAYMENT_ARRANGEMENT_CHANGED", "Order", order.id, {
      before: order.paymentArrangement,
      after: paymentArrangement,
      paymentStatusUnchanged: "UNPAID",
      amountUnchanged: order.total.toString(),
    });
    return getOrder(tx, updated.id);
  });
  res.json(saved);
});

// Correct the recorded tender type in place. This is an audited metadata correction,
// not an additional collection, refund or change to the order total.
orders.put("/:id/payment", async (req, res) => {
  const payment = paymentSchema.parse(req.body);
  if (req.user.role !== "ADMIN" && req.user.role !== "LAUNDRY_STAFF")
    fail(403, "Only authorized POS users can correct payment methods");
  const result = await atomic(async (tx) => {
    const order = await getOrder(tx, req.params.id);
    if (order.deletedAt || order.status === "CANCELLED")
      fail(409, "Deleted or cancelled transactions cannot be changed");
    if (order.paymentStatus !== "PAID" || !order.payment)
      fail(409, "This order is unpaid. Use Receive Payment instead.");
    if (order.status === "CLAIMED" && req.user.role !== "ADMIN")
      fail(403, "Only Admin can correct payment methods on completed transactions");

    const before = order.payment;
    const newProvider = payment.method === "OTHERS" ? payment.provider : null;
    const newReference = payment.method === "CASH" ? null : payment.reference;
    if (payment.paidAtLocal && req.user.role !== "ADMIN")
      fail(403, "Only Admin can correct the recorded payment date");
    const paidAt = await resolvePaymentTime(tx, payment.paidAtLocal, order.createdAt);
    const dateChanged = !!paidAt && paidAt.getTime() !== new Date(before.createdAt).getTime();
    const changed = before.method !== payment.method ||
      (before.provider || null) !== newProvider ||
      (before.reference || null) !== newReference;
    const newReceipt = payment.receiptDataUrl
      ? decodePaymentReceipt(payment.receiptDataUrl)
      : null;
    if (!changed && !newReceipt && !dateChanged)
      fail(400, "Change the payment date, method, reference, or receipt proof");

    // When changing payment details, old proof must not be presented as
    // evidence for the replacement method/reference.
    const keepReceipt = !changed && !newReceipt;
    await tx.payment.update({
      where: { orderId: order.id },
      data: {
        method: payment.method,
        provider: newProvider,
        reference: newReference,
        ...(dateChanged ? { createdAt: paidAt } : {}),
        receiptMime: newReceipt?.receiptMime ?? (keepReceipt ? before.receiptMime : null),
        receiptImage: newReceipt?.receiptImage ?? (keepReceipt ? undefined : null),
      },
    });
    await audit(tx, req.user.id, !changed && !newReceipt && dateChanged
      ? "PAYMENT_DATE_CORRECTED" : "PAYMENT_METHOD_CORRECTED", "Order", order.id, {
      orderNumber: order.orderNumber,
      before: {
        method: before.method,
        provider: before.provider || null,
        reference: before.reference || null,
        paidAt: new Date(before.createdAt).toISOString(),
      },
      after: {
        method: payment.method,
        provider: newProvider,
        reference: newReference,
        paidAt: dateChanged ? paidAt.toISOString() : new Date(before.createdAt).toISOString(),
      },
      amount: order.total.toString(),
      paymentDateCorrected: dateChanged,
      receiptProofReplaced: !!newReceipt,
      receiptProofCleared: changed && !newReceipt && !!before.receiptMime,
    });
    return getOrder(tx, order.id);
  });
  res.json(result);
});

orders.post("/:id/payment", async (req, res) => {
  const payment = paymentSchema.parse(req.body);
  res.json(
    await atomic(async (tx) => {
      const o = await getOrder(tx, req.params.id);
      if (o.deletedAt) fail(409, "Deleted transactions cannot receive payment");
      await receive(tx, o, req.user.id, payment, req.user.role);
      return getOrder(tx, o.id);
    }),
  );
});
// Correct the actual pickup/claim time without changing the workflow status,
// payment timestamp, received date, stock, or amount. Keep the original value
// and user-supplied reason in an immutable audit event.
orders.put("/:id/claimed-at", admin, async (req, res) => {
  const { claimedAtLocal, reason } = z.object({
    claimedAtLocal: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/, "Enter the claim date and time"),
    reason: z.string().trim().min(5, "Explain why the claim date is being corrected").max(500),
  }).strict().parse(req.body);
  const result = await atomic(async (tx) => {
    const order = await getOrder(tx, req.params.id);
    if (order.deletedAt || order.status !== "CLAIMED")
      fail(409, "Only active claimed transactions can change their claim date");

    const cfg = await business(tx);
    const corrected = DateTime.fromISO(claimedAtLocal, { zone: cfg.timezone });
    if (!corrected.isValid || corrected.toFormat("yyyy-MM-dd'T'HH:mm") !== claimedAtLocal)
      fail(400, "Enter a valid claim date and time");
    if (corrected.toMillis() > Date.now() + 60_000)
      fail(400, "Claim date and time cannot be in the future");

    // The latest CLAIMED status event represents the current claim (not an
    // older claim which was reopened and subsequently claimed again).
    const claimHistory = await tx.orderStatusHistory.findFirst({
      where: { orderId: order.id, newStatus: "CLAIMED" },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    });
    const precedingReady = await tx.orderStatusHistory.findFirst({
      where: {
        orderId: order.id,
        newStatus: "READY",
        ...(claimHistory ? { createdAt: { lte: claimHistory.createdAt } } : {}),
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    });

    // Form inputs have minute resolution. Compare local wall-clock minutes
    // rather than sub-minute seconds from server-generated status timestamps.
    const localMinute = date => date
      ? DateTime.fromJSDate(date).setZone(cfg.timezone).toFormat("yyyy-MM-dd'T'HH:mm")
      : null;
    if (localMinute(order.createdAt) > claimedAtLocal)
      fail(400, "Claim time cannot be earlier than the received time");
    // A corrected historical pickup may legitimately predate when the payment
    // or Ready status was entered in the POS. The received timestamp remains
    // the earliest physical date; payment/Ready recording times are not limits.

    if (order.claimedAt && localMinute(order.claimedAt) === claimedAtLocal)
      fail(400, "Select a different claim date and time");

    const claimedAt = corrected.toJSDate();
    const updated = await tx.order.update({
      where: { id: order.id },
      data: { claimedAt },
      include: orderInclude,
    });
    // If correcting before a recorded Ready event, do not move the workflow
    // event before Ready: that would misrepresent the event log. The corrected
    // physical pickup time lives in order.claimedAt and the audit trail.
    // Otherwise synchronize the corresponding CLAIMED history event as before.
    const updateClaimEvent = !!claimHistory &&
      (!precedingReady || claimedAt >= precedingReady.createdAt);
    if (updateClaimEvent) {
      await tx.orderStatusHistory.update({
        where: { id: claimHistory.id },
        data: { createdAt: claimedAt },
      });
    }
    await audit(tx, req.user.id, "CLAIM_DATE_CORRECTED", "Order", order.id, {
      orderNumber: order.orderNumber,
      previousClaimedAt: order.claimedAt?.toISOString() || null,
      actualClaimedAt: claimedAt.toISOString(),
      originalClaimStatusEventAt: claimHistory?.createdAt.toISOString() || null,
      claimStatusEventUpdated: updateClaimEvent,
      recordedReadyAfterActualClaim: !!precedingReady && claimedAt < precedingReady.createdAt,
      paymentRecordedAfterActualClaim: !!order.payment &&
        claimedAt < order.payment.createdAt,
      reason,
      paymentDateUnchanged: order.payment?.createdAt.toISOString() || null,
      receivedDateUnchanged: order.createdAt.toISOString(),
      totalUnchanged: order.total.toString(),
      statusUnchanged: order.status,
      reportingDateChanged: localMinute(order.claimedAt)?.slice(0, 10)
        !== claimedAtLocal.slice(0, 10),
    });
    return updated;
  });
  res.json(result);
});

// Explicit Admin correction of an accidental claim. Never reverse payment,
// stock consumption or the original order date. A new claim uses the existing
// READY -> CLAIMED workflow and records a fresh claimedAt timestamp.
orders.post("/:id/reopen", admin, async (req, res) => {
  const { reason } = z.object({
    reason: z.string().trim().min(5, "Explain why this claim is being reversed").max(500),
  }).strict().parse(req.body);
  const result = await atomic(async (tx) => {
    const order = await getOrder(tx, req.params.id);
    if (order.deletedAt || order.status !== "CLAIMED")
      fail(409, "Only active claimed orders can be returned to Ready");
    const beforeClaimedAt = order.claimedAt?.toISOString() || null;
    const updated = await tx.order.updateMany({
      where: { id: order.id, deletedAt: null, status: "CLAIMED" },
      data: { status: "READY", claimedAt: null },
    });
    if (updated.count !== 1) fail(409, "Order status changed. Refresh and try again.");
    await tx.orderStatusHistory.create({
      data: {
        orderId: order.id,
        oldStatus: "CLAIMED",
        newStatus: "READY",
        userId: req.user.id,
      },
    });
    await audit(tx, req.user.id, "CLAIM_REOPENED", "Order", order.id, {
      orderNumber: order.orderNumber,
      previousClaimedAt: beforeClaimedAt,
      previousStatus: "CLAIMED",
      newStatus: "READY",
      reason,
      paymentPreserved: !!order.payment,
      totalUnchanged: order.total.toString(),
    });
    return getOrder(tx, order.id);
  });
  res.json(result);
});

orders.post("/:id/status", async (req, res) => {
  const { status, reason, washingMachine } = z
    .object({
      status: z.enum([...workflow, "CANCELLED"]),
      reason: z.string().trim().min(3).max(500).optional(),
      washingMachine: z.string().trim().min(1).max(80).optional(),
    })
    .strict()
    .parse(req.body);
  res.json(
    await atomic(async (tx) => {
      const o = await getOrder(tx, req.params.id);
      if (o.deletedAt) fail(409, "Deleted transactions cannot change status");
      let selectedMachine;
      if (status === "CANCELLED") {
        if (req.user.role !== "ADMIN")
          fail(403, "Only Admin can cancel orders");
        if (o.status !== "RECEIVED" || o.paymentStatus !== "UNPAID")
          fail(409, "Only unpaid, received orders can be cancelled");
        if (!reason) fail(400, "Cancellation reason is required");
      } else {
        if (
          workflow[workflow.indexOf(o.status) + 1] !== status ||
          o.status === "CANCELLED"
        )
          fail(409, "Follow the next laundry workflow stage");
        if (status === "CLAIMED" && o.paymentStatus !== "PAID" && o.paymentArrangement !== "PAY_LATER")
          fail(409, "Receive full payment before claiming");
        if (status === "WASHING") {
          selectedMachine = washingMachine || o.washingMachine;
          if (!selectedMachine)
            fail(400, "Enter the washing machine before moving this order to Washing");
        }
      }
      if (status === "WASHING") await consume(tx, o, req.user.id);
      await tx.order.update({
        where: { id: o.id },
        data: {
          status,
          claimedAt: status === "CLAIMED" ? new Date() : undefined,
          cancellationReason: status === "CANCELLED" ? reason : undefined,
          ...(status === "WASHING" ? { washingMachine: selectedMachine } : {}),
        },
      });
      await tx.orderStatusHistory.create({
        data: {
          orderId: o.id,
          oldStatus: o.status,
          newStatus: status,
          userId: req.user.id,
          ...(status === "WASHING" ? { washingMachine: selectedMachine } : {}),
        },
      });
      const messages = {
        DRYING: "Your laundry is now in the drying stage.",
        FOLDING: "Your laundry is now being folded and will be ready soon.",
        READY: "Your laundry is ready for pickup.",
      };
      if (messages[status]) {
        const cfg = await business(tx);
        const window =
          o.estimatedFrom && o.estimatedTo && status !== "READY"
            ? ` Approximate pickup: ${DateTime.fromJSDate(o.estimatedFrom).setZone(cfg.timezone).toFormat("LLL d, h:mm a")} – ${DateTime.fromJSDate(o.estimatedTo).setZone(cfg.timezone).toFormat("LLL d, h:mm a")}. Timing may change.`
            : "";
        await tx.notification.create({
          data: {
            orderId: o.id,
            stage: status,
            phone: o.customerPhone,
            message: `${cfg.name} · ${o.orderNumber}: ${messages[status]}${window}`,
          },
        });
      }
      await audit(
        tx,
        req.user.id,
        status === "CANCELLED" ? "CANCELLATION" : "STATUS_UPDATED",
        "Order",
        o.id,
        {
          oldStatus: o.status,
          newStatus: status,
          ...(status === "WASHING" ? { washingMachine: selectedMachine } : {}),
          ...(reason ? { reason } : {}),
        },
      );
      return getOrder(tx, o.id);
    }),
  );
});

orders.post("/:id/receipt", admin, async (req, res) => {
  const result = await atomic(async (tx) => {
    const o = await getOrder(tx, req.params.id);
    await tx.order.update({
      where: { id: o.id },
      data: { printCount: { increment: 1 } },
    });
    await audit(
      tx,
      req.user.id,
      o.printCount ? "TRANSACTION_REPRINTED" : "TRANSACTION_PRINTED",
      "Order",
      o.id,
      { copy: o.printCount + 1 },
    );
    return { ...o, business: await business(tx), copy: o.printCount + 1 };
  });
  const base = (process.env.APP_URL || "http://localhost:5173").replace(/\/+$/, "");
  const trackingUrl = `${base}${req.tenantPath || ""}/track/${result.trackingToken}`;
  const staffWorkflowUrl = `${base}${req.tenantPath || ""}/scan/${result.trackingToken}`;
  const customerQr = await QRCode.toDataURL(trackingUrl, {
    scale: 8,
    margin: 4,
  });
  const staffQr = await QRCode.toDataURL(staffWorkflowUrl, {
    scale: 8,
    margin: 4,
  });
  const qrMatrix = (url) => {
    const m = QRCode.create(url).modules;
    return Array.from({ length: m.size }, (_, y) => Array.from({ length: m.size }, (_, x) => m.get(y, x) ? '1' : '0').join(''));
  };
  res.json({
    ...result,
    qr: customerQr,
    customerQr,
    staffQr,
    trackingUrl,
    staffWorkflowUrl,
    customerQrMatrix: qrMatrix(trackingUrl),
    staffQrMatrix: qrMatrix(staffWorkflowUrl),
  });
});
export async function publicTracking(req, res) {
  const token = z
    .string()
    .regex(/^[a-f0-9]{48}$/)
    .parse(req.params.token);
  const o = await db.order.findUnique({
    where: { trackingToken: token },
    select: {
      deletedAt: true,
      orderNumber: true,
      status: true,
      createdAt: true,
      estimatedFrom: true,
      estimatedTo: true,
    },
  });
  if (!o || o.deletedAt) fail(404, "Tracking record not found");
  const cfg = await business();
  res
    .set("Cache-Control", "no-store")
    .json({ ...o, businessName: cfg.name, timezone: cfg.timezone });
}
