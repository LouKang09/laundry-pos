import React, { useEffect, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, Printer, RotateCcw } from "lucide-react";
import { OFFICIAL_LOGO } from "./brand";
import { cash, date } from "./ui";
import { paymentLabel, paymentArrangementLabel } from "./payment-flow";

function ReceiptCopy({ data: order, copy }) {
  const customerCopy = copy === 1;
  const qr = customerCopy
    ? order.customerQr || order.qr
    : order.staffQr || order.qr;
  return (
    <article className="pos-receipt-copy">
      <div className="pos-receipt-brand">
        <img src={OFFICIAL_LOGO} alt="" />
        <div>
          <h2>{order.business?.name || "Laundry POS"}</h2>
          <p>ORDER / CLAIM RECEIPT</p>
        </div>
      </div>
      <p className="pos-copy-label">
        {customerCopy ? "CUSTOMER COPY" : "STAFF COPY"} · COPY {copy} OF 2
      </p>
      <h3>{order.orderNumber}</h3>
      <p className="pos-receipt-centered">
        <strong>{order.customerName}</strong>
        <br />
        {order.customerPhone}
        {order.customerRoomUnit && <><br />Room / Unit: {order.customerRoomUnit}</>}
        <br />
        {date(order.createdAt)}
      </p>
      <hr />
      {order.items.map((item, index) => (
        <div className="pos-receipt-line" key={item.id}>
          <strong>Load {index + 1} · {item.serviceName} · {item.express ? "Express" : "Regular"}</strong>
          <p>
            Actual: {item.actualQuantity} {item.unit}
            <br />
            {item.pricingLabel ? (
              <>
                Pricing: {item.pricingLabel}
                <br />
                Charged capacity: {item.billableQuantity} {item.unit}
              </>
            ) : (
              <>Billable: {item.billableQuantity} {item.unit} × {cash(item.unitPrice)}</>
            )}
            <b className="pos-receipt-amount">{cash(item.total)}</b>
          </p>
        </div>
      ))}
      {!!order.addons?.length && <>
        <h4>Additional products</h4>
        {order.addons.map(addon=><div className="pos-receipt-line" key={addon.id}>
          <strong>{addon.name}</strong>
          <p>{addon.quantity} {addon.unit} × {cash(addon.unitPrice)}
            <b className="pos-receipt-amount">{cash(addon.total)}</b></p>
        </div>)}
      </>}
      <hr />
      <h3 className="pos-receipt-total">
        <span>Total due</span><span>{cash(order.total)}</span>
      </h3>
      <p>
        Payment: {order.paymentStatus === "PAID"
          ? paymentLabel(order.payment?.method, order.payment?.provider)
          : paymentArrangementLabel(order.paymentArrangement).toUpperCase()}
      </p>
      <p>Washing machine: {order.washingMachine || "To be assigned when washing starts"}</p>
      <p>
        Approximate pickup
        <br />
        {date(order.estimatedFrom)} – {date(order.estimatedTo)}
        <br />
        <small>{customerCopy ? "Timing may change. Scan the QR to check the current status." : "Timing may change. Staff: scan this workflow QR to advance the next phase."}</small>
      </p>
      <img className="pos-receipt-qr" style={{ imageRendering: "pixelated" }} src={qr} alt={customerCopy ? "Customer status tracking QR" : "Staff phase workflow QR"} />
      <p className="pos-receipt-centered">
        {customerCopy
          ? "Customer copy — scan this QR to check laundry status and keep it for pickup."
          : "Staff copy — scan this QR in Laundry POS or with a phone camera while signed in to move the next phase."}
      </p>
    </article>
  );
}

// Direct Android printing: individual receipt jobs for a manual tear-off pause, or a combined job.
const PRINT_METHOD_KEY = "laundry.receipt.printMethod";
function preferredMethod() {
  try {
    const saved = localStorage.getItem(PRINT_METHOD_KEY);
    if (saved === "rawbt" || saved === "browser") return saved;
  } catch {}
  return /Android/i.test(navigator.userAgent) ? "rawbt" : "browser";
}
function rememberMethod(method) {
  try { localStorage.setItem(PRINT_METHOD_KEY, method); } catch {}
}
function thermalText(value) {
  return String(value ?? "").replace(/₱/g, "PHP ").replace(/[×]/g, "x")
    .replace(/[–—−]/g, "-").replace(/[‘’]/g, "'").replace(/[“”]/g, '"')
    .replace(/…/g, "...").normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\x20-\x7e\n]/g, "?");
}
function thermalLines(value, columns) {
  return thermalText(value).split("\n").flatMap((line) => {
    const lines = [];
    let remaining = line;
    while (remaining.length > columns) {
      let split = remaining.lastIndexOf(" ", columns);
      if (split < 1) split = columns;
      lines.push(remaining.slice(0, split));
      remaining = remaining.slice(split).trimStart();
    }
    lines.push(remaining);
    return lines;
  });
}
function thermalQr(matrix, width = 384, compensation = 1) {
  // Use whole printer dots per QR module, not antialiased browser pixels.
  const n = matrix?.length;
  if (!n || n < 21 || n > 177 || (n - 21) % 4 !== 0 ||
      matrix.some(row => typeof row !== "string" || row.length !== n || /[^01]/.test(row))) {
    throw new Error("The receipt QR is not ready. Reopen the receipt or use standard printing.");
  }
  const scale = Math.min(8, Math.floor((width - 16) / (n + 8)));
  if (scale < 4) throw new Error("The QR is too dense for this paper size. Use standard printing.");
  const height = (n + 8) * scale;
  const stride = width / 8;
  const pixels = new Uint8Array(stride * height);
  const left = Math.floor((width - n * scale) / 2);
  const top = 4 * scale;
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      if (matrix[y][x] !== "1") continue;
      for (let dy = 0; dy < scale; dy++) {
        for (let dx = 0; dx < scale; dx++) {
          const px = left + x * scale + dx;
          const py = top + y * scale + dy;
          pixels[py * stride + (px >> 3)] |= 128 >> (px & 7);
        }
      }
    }
  }
  // Thermal dot gain: heat spreads into white modules on inexpensive printers.
  // Erode only the black/white boundary, not every individual module. Connected
  // black modules remain connected, and the four-module quiet zone stays white.
  // Keep at least three dots across an isolated black module.
  const radius = Math.min(Math.max(0, compensation), Math.floor((scale - 3) / 2));
  let raster = pixels;
  if (radius > 0) {
    raster = new Uint8Array(pixels.length);
    const isBlack = (x, y) => x >= 0 && x < width && y >= 0 && y < height &&
      Boolean(pixels[y * stride + (x >> 3)] & (128 >> (x & 7)));
    for (let y = top; y < top + n * scale; y++) {
      for (let x = left; x < left + n * scale; x++) {
        if (!isBlack(x, y)) continue;
        let keep = true;
        for (let dy = -radius; dy <= radius && keep; dy++) {
          for (let dx = -radius; dx <= radius; dx++) {
            if (!isBlack(x + dx, y + dy)) { keep = false; break; }
          }
        }
        if (keep) raster[y * stride + (x >> 3)] |= 128 >> (x & 7);
      }
    }
  }
  // GS v 0: normal-size, 1-bit monochrome raster (no grayscale/dithering).
  return [29, 118, 48, 0, stride & 255, stride >> 8, height & 255, height >> 8, ...raster];
}
function rawBtIntent(order, width = 384, compensation = 1, copies = [1, 2]) {
  const cols = width === 576 ? 48 : 32;
  const bytes = [27, 64, 27, 97, 0];
  const line = (value = "") => {
    for (const part of thermalLines(value, cols)) {
      for (let i = 0; i < part.length; i++) bytes.push(part.charCodeAt(i));
      bytes.push(10);
    }
  };
  const bold = (on) => bytes.push(27, 69, on ? 1 : 0);
  const align = (n) => bytes.push(27, 97, n);
  const rule = () => line("-".repeat(cols));
  for (const copy of copies) {
    const customer = copy === 1;
    align(1); bold(true);
    line(order.business?.name || "Laundry POS");
    line("ORDER / CLAIM RECEIPT");
    line(customer ? "CUSTOMER COPY - 1 OF 2" : "STAFF COPY - 2 OF 2");
    line(order.orderNumber);
    bold(false);
    line(order.customerName);
    if (order.customerPhone) line(order.customerPhone);
    if (order.customerRoomUnit) line("Room / Unit: " + order.customerRoomUnit);
    line(date(order.createdAt));
    align(0); rule();
    for (const [i, item] of (order.items || []).entries()) {
      bold(true); line("Load " + (i + 1) + " - " + item.serviceName + " - " + (item.express ? "Express" : "Regular")); bold(false);
      line("Actual: " + item.actualQuantity + " " + item.unit);
      if (item.pricingLabel) {
        line("Pricing: " + item.pricingLabel);
        line("Charged capacity: " + item.billableQuantity + " " + item.unit);
      } else {
        line("Billable: " + item.billableQuantity + " " + item.unit + " x " + cash(item.unitPrice));
      }
      align(2); line(cash(item.total)); align(0);
    }
    if (order.addons?.length) {
      bold(true); line("Additional products"); bold(false);
      for (const addon of order.addons) {
        line(addon.name);
        line(addon.quantity + " " + addon.unit + " x " + cash(addon.unitPrice));
        align(2); line(cash(addon.total)); align(0);
      }
    }
    rule(); bold(true); line("Total due: " + cash(order.total)); bold(false);
    line("Payment: " + (order.paymentStatus === "PAID"
      ? paymentLabel(order.payment?.method, order.payment?.provider)
      : paymentArrangementLabel(order.paymentArrangement).toUpperCase()));
    line("Washing machine: " + (order.washingMachine || "To be assigned"));
    line("Approximate pickup");
    line(date(order.estimatedFrom) + " - " + date(order.estimatedTo));
    line("Timing may change.");
    align(0);
    bytes.push(...thermalQr(customer ? order.customerQrMatrix : order.staffQrMatrix, width, compensation));
    line(); align(1);
    line(customer ? "Scan QR to check laundry status. Keep this copy for pickup." : "Staff: scan workflow QR while signed in to advance the next phase.");
    align(0); line(); line(); line();
    if (customer && copies.length > 1) { rule(); line(); }
  }
  let binary = "";
  for (let i = 0; i < bytes.length; i += 4096) binary += String.fromCharCode(...bytes.slice(i, i + 4096));
  return "intent:base64," + btoa(binary) + "#Intent;scheme=rawbt;package=ru.a402d.rawbtprinter;end;";
}
function testRawBtIntent() {
  const bytes = [27, 64, 27, 97, 1, ...Array.from("Laundry POS\nRawBT test print\n\n\n", c => c.charCodeAt(0))];
  return "intent:base64," + btoa(String.fromCharCode(...bytes)) + "#Intent;scheme=rawbt;package=ru.a402d.rawbtprinter;end;";
}

export function PosReceiptPrint({ data, onClose, initialCopy = 0 }) {
  const [method, setMethod] = useState(preferredMethod);
  const [phase, setPhase] = useState(() => preferredMethod() === "rawbt" ? "ready" : "printing");
  const [printError, setPrintError] = useState("");
  const [width, setWidth] = useState(() => {
    try { return localStorage.getItem("laundry.receipt.paper") === "80" ? 576 : 384; } catch { return 384; }
  });
  const [compensation, setCompensation] = useState(() => {
    try {
      const saved = localStorage.getItem("laundry.receipt.qrCompensation");
      return saved === "0" ? 0 : saved === "2" ? 2 : 1;
    } catch { return 1; }
  });
  const [tearOff, setTearOff] = useState(() => {
    try { return localStorage.getItem("laundry.receipt.tearOff") !== "off"; } catch { return true; }
  });
  const [secondsLeft, setSecondsLeft] = useState(3);
  const autoAttempt = useRef(false);
  const autoStaffAttempt = useRef(false);
  const [lastCopy, setLastCopy] = useState(initialCopy);
  const [browserCopy, setBrowserCopy] = useState(initialCopy);
  function launchRawBt(copy = initialCopy, sequence = !initialCopy) {
    try {
      const firstOfSequence = sequence && !copy && tearOff;
      const copies = firstOfSequence ? [1] : copy ? [copy] : [1, 2];
      const intent = rawBtIntent(data, width, compensation, copies);
      setPrintError("");
      setLastCopy(firstOfSequence ? 0 : copy);
      if (firstOfSequence) {
        autoStaffAttempt.current = false;
        setSecondsLeft(3);
        setPhase("tear-wait");
      } else {
        setPhase("sent");
      }
      window.location.href = intent;
    } catch (error) {
      setPrintError(error.message || "Could not open RawBT.");
      setPhase(copy === 2 ? "staff-ready" : "ready");
    }
  }
  useEffect(() => {
    if (phase !== "tear-wait") return undefined;
    // RawBT provides no physical completion callback. When it takes focus,
    // restart the three-second window on return to the POS. Otherwise count
    // from the initial dispatch. Never send a second job from a hidden tab.
    let deadline = Date.now() + 3000;
    let hidden = document.visibilityState === "hidden";
    const visibility = () => {
      hidden = document.visibilityState === "hidden";
      deadline = Date.now() + 3000;
      setSecondsLeft(3);
    };
    const tick = () => {
      if (hidden || document.visibilityState === "hidden" || autoStaffAttempt.current) return;
      const remaining = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
      setSecondsLeft(remaining);
      if (remaining) return;
      autoStaffAttempt.current = true;
      // A timer-driven Android intent may be rejected by Chrome. Attempt once
      // only, then expose manual individual reprint buttons (no silent retries).
      try {
        const intent = rawBtIntent(data, width, compensation, [2]);
        setLastCopy(0);
        setPhase("sent");
        window.location.href = intent;
      } catch (error) {
        setPrintError(error.message || "Automatic staff print could not start.");
        setPhase("staff-ready");
      }
    };
    document.addEventListener("visibilitychange", visibility);
    const timer = window.setInterval(tick, 100);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [phase, data, width, compensation]);
  useEffect(() => {
    if (method !== "rawbt" || phase !== "ready" || autoAttempt.current) return;
    autoAttempt.current = true;
    // Chrome can require a fresh tap after an asynchronous receipt request.
    // Never try again automatically: that could duplicate physical receipts.
    if (navigator.userActivation?.isActive) launchRawBt();
  }, [method, phase]);
  useEffect(() => {
    if (method !== "browser" || phase !== "printing") return undefined;
    const afterPrint = () => setPhase("confirm");
    window.addEventListener("afterprint", afterPrint);
    const timer = window.setTimeout(() => {
      try {
        if (typeof window.print !== "function") throw new Error("Printing not supported");
        window.print();
      } catch {
        setPrintError("The browser print dialog could not be opened.");
        setPhase("error");
      }
    }, 350);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("afterprint", afterPrint);
    };
  }, [method, phase]);
  function changeMethod(next) {
    if (phase === "tear-wait") return;
    autoAttempt.current = true;
    rememberMethod(next);
    setMethod(next);
    setPrintError("");
    setBrowserCopy(initialCopy);
    setPhase(next === "rawbt" ? "ready" : "browser-ready");
  }
  return (
    <div className="pos-print-overlay">
      <div className="pos-print-controls">
        <div className="pos-print-instructions">
          <Printer size={20} />
          <div>
            <strong>{initialCopy === 1 ? "Reprint customer copy" : initialCopy === 2 ? "Reprint staff copy" : "Print 2 receipt copies"}</strong>
            <small>{data.orderNumber} · one Customer Copy and one Staff Copy</small>
          </div>
        </div>
        <div className="actions" style={{ flexWrap: "wrap" }}>
          <button className={method === "rawbt" ? "primary" : "secondary"} disabled={phase === "tear-wait"} onClick={() => changeMethod("rawbt")}>RawBT direct</button>
          <button className={method === "browser" ? "primary" : "secondary"} disabled={phase === "tear-wait"} onClick={() => changeMethod("browser")}>Standard printing</button>
        </div>
        {method === "rawbt" && (
          <div className="pos-print-feedback">
            <p>Direct Bluetooth printing through RawBT. No Android print preview is requested.</p>
            <label>Paper size{" "}
              <select value={width} disabled={phase === "tear-wait"} onChange={e => {
                const next = Number(e.target.value);
                setWidth(next);
                try { localStorage.setItem("laundry.receipt.paper", next === 576 ? "80" : "58"); } catch {}
              }}>
                <option value={384}>58 mm</option>
                <option value={576}>80 mm</option>
              </select>
            </label>
            <label>QR print clarity{" "}
              <select value={compensation} disabled={phase === "tear-wait"} onChange={e => {
                const next = Number(e.target.value);
                setCompensation(next);
                try { localStorage.setItem("laundry.receipt.qrCompensation", String(next)); } catch {}
              }}>
                <option value={1}>Enhanced (recommended)</option>
                <option value={2}>Extra light (for merging dots)</option>
                <option value={0}>Original (no compensation)</option>
              </select>
            </label>
            <label>Copy separation{" "}
              <select value={tearOff ? "on" : "off"} disabled={phase !== "ready"} onChange={e => {
                const next = e.target.value === "on";
                setTearOff(next);
                try { localStorage.setItem("laundry.receipt.tearOff", next ? "on" : "off"); } catch {}
              }}>
                <option value="on">Automatic 3-second tear-off pause</option>
                <option value="off">Print both continuously</option>
              </select>
            </label>
            {printError && <p role="alert"><AlertTriangle size={18} /> {printError}</p>}
            {phase === "tear-wait" ? (
              <>
                <p role="status" aria-live="polite"><strong>Customer copy sent. Staff copy in {secondsLeft} second{secondsLeft === 1 ? "" : "s"}</strong></p>
                <p className="muted">Tear off the first copy when it finishes. Keep Laundry POS open; RawBT does not report physical completion.</p>
                <div className="actions">
                  <button className="secondary" onClick={() => setPhase("staff-ready")}>Cancel automatic staff print</button>
                </div>
              </>
            ) : phase === "staff-ready" || phase === "sent" ? (
              <>
                <p>{phase === "staff-ready"
                  ? "Automatic staff print was not completed or was cancelled. Print it below when ready."
                  : lastCopy
                    ? (lastCopy === 1 ? "Customer copy sent. " : "Staff copy sent. ") + "Check that it printed successfully."
                    : "Both print launches requested. If Android blocked the staff copy, use Reprint staff copy below. Check both receipts before confirming."}</p>
                <div className="actions" style={{ flexWrap: "wrap" }}>
                  <button className="secondary" onClick={() => launchRawBt(1, false)}><Printer size={17} /> Reprint customer copy</button>
                  <button className="secondary" onClick={() => launchRawBt(2, false)}><Printer size={17} /> Reprint staff copy</button>
                  <button className="secondary" onClick={() => onClose(false)}>Close for now</button>
                  <button className="primary" onClick={() => onClose(true)}><CheckCircle2 size={17} /> {initialCopy ? "Confirm printed" : "Yes, both printed"}</button>
                </div>
              </>
            ) : (
              <div className="actions" style={{ flexWrap: "wrap" }}>
                <button className="secondary" onClick={() => onClose(false)}>Close for now</button>
                <button className="secondary" onClick={() => { window.location.href = testRawBtIntent(); }}>Test print</button>
                <button className="primary" onClick={() => launchRawBt()}><Printer size={17} /> {initialCopy === 1 ? "Print customer copy" : initialCopy === 2 ? "Print staff copy" : "Print"}</button>
                {!initialCopy && <>
                  <button className="secondary" onClick={() => launchRawBt(1, false)}>Customer copy only</button>
                  <button className="secondary" onClick={() => launchRawBt(2, false)}>Staff copy only</button>
                </>}
              </div>
            )}
          </div>
        )}
        {method === "browser" && phase === "browser-ready" && (
          <div className="actions">
            <button className="secondary" onClick={() => onClose(false)}>Close for now</button>
            <button className="primary" onClick={() => setPhase("printing")}><Printer size={17} /> Open print dialog</button>
          </div>
        )}
        {method === "browser" && phase === "printing" && (
          <div className="pos-print-feedback">
            <p>The print dialog should open automatically. Select your receipt printer and print both pages.</p>
            <button className="secondary" onClick={() => setPhase("confirm")}>I closed the print dialog</button>
          </div>
        )}
        {method === "browser" && phase === "confirm" && (
          <div className="pos-print-feedback">
            <p>{browserCopy ? "Did the selected receipt print successfully?" : "Did both receipt copies print successfully?"}</p>
            <div className="actions">
              <button className="secondary" onClick={() => {
                setPrintError("Printing was not completed. Check that the printer is powered on, has paper and is selected.");
                setPhase("error");
              }}>No — printer failed</button>
              <button className="primary" onClick={() => onClose(true)}><CheckCircle2 size={17} /> {browserCopy ? "Confirm printed" : "Yes, both printed"}</button>
            </div>
          </div>
        )}
        {method === "browser" && phase === "error" && (
          <div className="pos-print-feedback pos-print-error" role="alert">
            <p><AlertTriangle size={18} /> {printError}</p>
            <div className="actions">
              <button className="secondary" onClick={() => onClose(false)}>Close for now</button>
              <button className="primary" onClick={() => { setPrintError(""); setPhase("printing"); }}><RotateCcw size={17} /> Try again</button>
            </div>
          </div>
        )}
      </div>
      {method === "browser" && <div className="pos-print-pages">
        {browserCopy !== 2 && <ReceiptCopy data={data} copy={1} />}
        {browserCopy !== 1 && <ReceiptCopy data={data} copy={2} />}
      </div>}
    </div>
  );
}
