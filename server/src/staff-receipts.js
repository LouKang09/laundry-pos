import QRCode from "qrcode";
import { Router } from "express";
import { atomic, audit, fail } from "./db.js";
import { business, orderInclude } from "./orders.js";

export const staffReceipts = Router();

staffReceipts.post("/:id/staff-receipt", async (req, res) => {
  if (req.user.role !== "LAUNDRY_STAFF")
    fail(403, "This receipt route is for Laundry Staff");

  const result = await atomic(async (tx) => {
    const order = await tx.order.findUnique({
      where: { id: req.params.id },
      include: orderInclude,
    });
    if (!order) fail(404, "Order not found");

    await tx.order.update({
      where: { id: order.id },
      data: { printCount: { increment: 1 } },
    });
    await audit(
      tx,
      req.user.id,
      order.printCount ? "TRANSACTION_REPRINTED" : "TRANSACTION_PRINTED",
      "Order",
      order.id,
      { copy: order.printCount + 1 },
    );

    return {
      ...order,
      business: await business(tx),
      copy: order.printCount + 1,
    };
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
