import React, { useEffect, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, Printer } from "lucide-react";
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
    if (saved === "serial" || saved === "browser" || saved === "rawbt-manual") return saved;
    if (saved === "rawbt") return navigator.serial ? "serial" : "rawbt-manual";
  } catch {}
  return /Android/i.test(navigator.userAgent) ? (navigator.serial ? "serial" : "rawbt-manual") : "browser";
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
function receiptBytes(order, width = 384, compensation = 1, copies = [1, 2]) {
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
  return Uint8Array.from(bytes);
}
function rawBtIntent(order, width = 384, compensation = 1, copies = [1, 2]) {
  const bytes = receiptBytes(order, width, compensation, copies);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 4096) binary += String.fromCharCode(...bytes.slice(i, i + 4096));
  return "intent:base64," + btoa(binary) + "#Intent;scheme=rawbt;package=ru.a402d.rawbtprinter;end;";
}
function testRawBtIntent() {
  const bytes = [27, 64, 27, 97, 1, ...Array.from("Laundry POS\nRawBT test print\n\n\n", c => c.charCodeAt(0))];
  return "intent:base64," + btoa(String.fromCharCode(...bytes)) + "#Intent;scheme=rawbt;package=ru.a402d.rawbtprinter;end;";
}

// Direct SPP uses the exact same ESC/POS payload as the working Android bridge.
const SPP_UUID = "00001101-0000-1000-8000-00805f9b34fb";
const SERIAL_KEY = "laundry.receipt.bluetoothGranted";
let chosenPort = null;
let serialBusy = false;
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
function isBluetoothPort(port) {
  const info = port.getInfo();
  return String(info.bluetoothServiceClassId || "").toLowerCase() === SPP_UUID ||
    info.bluetoothServiceClassId === 0x1101 || String(info.bluetoothServiceClassId || "") === "4353";
}
async function rememberedPort() {
  if (!navigator.serial) return null;
  if (chosenPort) return chosenPort;
  try {
    if (localStorage.getItem(SERIAL_KEY) !== "yes") return null;
  } catch { return null; }
  const granted = await navigator.serial.getPorts();
  const bluetooth = granted.filter(isBluetoothPort);
  // Android implementations may omit Bluetooth metadata on granted ports.
  // Reuse only an explicitly authorized, unique port.
  const ports = bluetooth.length ? bluetooth : (/Android/i.test(navigator.userAgent) ? granted : []);
  // Never guess if multiple paired printers are authorized.
  return ports.length === 1 ? (chosenPort = ports[0]) : null;
}
function paperDuration(bytes) {
  // Estimate mechanical drain from line feeds and raster rows, not payload
  // transfer alone. This printer does not expose a verified completion signal.
  let dots = 0;
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] === 29 && bytes[i+1] === 118 && bytes[i+2] === 48 && i+7 < bytes.length) {
      const stride = bytes[i+4] + 256*bytes[i+5];
      const rows = bytes[i+6] + 256*bytes[i+7];
      dots += rows;
      i += 7 + stride*rows;
    } else if (bytes[i] === 10) dots += 32;
    else if (bytes[i] === 27 && [97,69].includes(bytes[i+1])) i += 2;
    else if (bytes[i] === 27 && bytes[i+1] === 64) i++;
  }
  // Conservative assumption: 35 mm/s, 8 dots/mm on a 58 mm head.
  return Math.ceil(dots / 280 * 1000) + 500;
}
async function writeReceipt(writer, bytes) {
  const started = Date.now();
  for (let i = 0; i < bytes.length; i += 256) {
    await writer.write(bytes.slice(i, i+256));
    if (i+256 < bytes.length) await delay(25);
  }
  await delay(Math.max(0, paperDuration(bytes) - (Date.now()-started)));
}

export function PosReceiptPrint({ data, onClose }) {
  const [method, setMethod] = useState(preferredMethod);
  const [phase, setPhase] = useState(() => preferredMethod() === "browser" ? "printing" : "ready");
  const [printError, setPrintError] = useState("");
  const [status, setStatus] = useState("");
  const [width, setWidth] = useState(() => {
    try { return localStorage.getItem("laundry.receipt.paper") === "80" ? 576 : 384; } catch { return 384; }
  });
  const [compensation, setCompensation] = useState(() => {
    try {
      const saved = localStorage.getItem("laundry.receipt.qrCompensation");
      return saved === "0" ? 0 : saved === "2" ? 2 : 1;
    } catch { return 1; }
  });
  const [browserCopy, setBrowserCopy] = useState(0);
  const [showSettings, setShowSettings] = useState(false);
  const autoAttempt = useRef(false);
  const active = useRef(false);
  const busy = phase === "sending";
  async function directPrint(copy = 0, choose = false) {
    if (active.current || serialBusy) return;
    if (!navigator.serial) {
      setPrintError("Direct Bluetooth is unavailable in this browser. Update Chrome or use the compatibility printer.");
      return;
    }
    active.current = true;
    serialBusy = true;
    setPhase("sending");
    setPrintError("");
    setStatus("Connecting to printer…");
    let port, writer, opened = false;
    let startedCopy = 0;
    let failed = false;
    try {
      // requestPort must be invoked from the user's tap, before any await.
      if (choose) {
        port = await navigator.serial.requestPort();
        chosenPort = port;
        try { localStorage.setItem(SERIAL_KEY, "yes"); } catch {}
      } else {
        port = await rememberedPort();
      }
      if (!port) {
        setStatus("Choose your paired printer once to enable automatic printing. If the list is empty, open Printer settings for help.");
        setShowSettings(true);
        setPhase("ready");
        return;
      }
      const jobs = (copy ? [copy] : [1, 2]).map(n => ({ n, bytes: receiptBytes(data, width, compensation, [n]) }));
      await port.open({ baudRate: 9600, bufferSize: 4096 });
      opened = true;
      writer = port.writable.getWriter();
      for (let index = 0; index < jobs.length; index++) {
        const job = jobs[index];
        if (index) {
          for (let seconds = 3; seconds > 0; seconds--) {
            setStatus("Tear off customer copy — " + seconds + "s");
            await delay(1000);
          }
        }
        startedCopy = job.n;
        setStatus(job.n === 1 ? "Printing customer copy…" : "Printing staff copy…");
        await writeReceipt(writer, job.bytes);
      }
      setStatus(copy ? "Selected copy sent. Check your receipt." : "Both copies sent. Check your receipts.");
    } catch (error) {
      failed = true;
      if (!opened && error.name !== "NotFoundError") {
        chosenPort = null;
        try { localStorage.removeItem(SERIAL_KEY); } catch {}
      }
      setPrintError(startedCopy
        ? "Print interrupted on the " + (startedCopy === 1 ? "customer" : "staff") + " copy. Check the paper before reprinting; a partial copy may exist."
        : error.name === "NotFoundError" ? "No printer selected. If BT-58D is missing from the list, check Chrome Nearby devices permission and restart Chrome with Bluetooth already on."
        : error.name === "SecurityError" || error.name === "NotAllowedError" ? "Chrome could not access Bluetooth. Allow Nearby devices in Android settings and allow serial-port access for this site."
        : "Could not connect: " + (error.message || "Check Bluetooth and close other printer apps."));
      setStatus("");
    } finally {
      if (writer) writer.releaseLock();
      if (opened) { try { await port.close(); } catch {} }
      active.current = false;
      serialBusy = false;
      setPhase(startedCopy ? "sent" : "ready");
      if (failed && !startedCopy) setShowSettings(true);
    }
  }
  function compatibilityPrint(copy = 0) {
    try {
      const intent = rawBtIntent(data, width, compensation, copy ? [copy] : [1, 2]);
      setPrintError("");
      setStatus(copy ? "Selected copy handed to printer app." : "Both copies handed to printer app. This mode prints continuously.");
      setPhase("sent");
      window.location.href = intent;
    } catch (error) { setPrintError(error.message || "Could not open printer app."); }
  }
  useEffect(() => {
    if (autoAttempt.current || phase !== "ready") return;
    autoAttempt.current = true;
    if (method === "serial") {
      // Reuse a granted printer without another picker or external intent.
      directPrint();
    } else if (method === "rawbt-manual" && navigator.userActivation?.isActive) {
      compatibilityPrint();
    }
  }, [method, phase]);
  useEffect(() => {
    if (method !== "browser" || phase !== "printing") return undefined;
    const afterPrint = () => setPhase("confirm");
    window.addEventListener("afterprint", afterPrint);
    const timer = window.setTimeout(() => {
      try { window.print(); }
      catch { setPrintError("Could not open the print dialog."); setPhase("error"); }
    }, 350);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("afterprint", afterPrint);
    };
  }, [method, phase]);
  function changeMethod(next) {
    if (busy) return;
    autoAttempt.current = true;
    rememberMethod(next);
    setMethod(next);
    setPrintError("");
    setStatus("");
    setPhase("ready");
  }
  function printCopy(copy) {
    if (method === "serial") directPrint(copy);
    else if (method === "rawbt-manual") compatibilityPrint(copy);
    else { setBrowserCopy(copy); setPhase("printing"); }
  }
  return (
    <div className="pos-print-overlay">
      <div className="pos-print-controls">
        <div className="pos-print-instructions">
          <Printer size={20} />
          <div><strong>Print receipt</strong><small>{data.orderNumber} · Customer and staff copies</small></div>
          <button className="secondary" disabled={busy} onClick={() => setShowSettings(v => !v)}>Printer settings</button>
        </div>
        {showSettings && (
          <div className="pos-print-feedback">
            <label>Printer method{" "}
              <select value={method} disabled={busy} onChange={e => changeMethod(e.target.value)}>
                <option value="serial" disabled={!navigator.serial}>Direct Bluetooth</option>
                <option value="rawbt-manual">Compatibility printer (RawBT)</option>
                <option value="browser">Standard printing</option>
              </select>
            </label>
            <label>Paper size{" "}
              <select value={width} disabled={busy} onChange={e => {
                const next = Number(e.target.value); setWidth(next);
                try { localStorage.setItem("laundry.receipt.paper", next === 576 ? "80" : "58"); } catch {}
              }}><option value={384}>58 mm</option><option value={576}>80 mm</option></select>
            </label>
            <label>QR print clarity{" "}
              <select value={compensation} disabled={busy} onChange={e => {
                const next = Number(e.target.value); setCompensation(next);
                try { localStorage.setItem("laundry.receipt.qrCompensation", String(next)); } catch {}
              }}>
                <option value={1}>Enhanced (recommended)</option><option value={2}>Extra light</option><option value={0}>Original</option>
              </select>
            </label>
            {method === "serial" && <>
              <p className="muted">Choose BT-58D in Chrome's device list, not the printer-method menu. If it is missing: turn on Bluetooth, allow Nearby devices for Chrome in Android Settings, close RawBT, then force-stop and reopen Chrome. Pair the printer again if needed.</p>
              <button className="secondary" disabled={busy} onClick={() => directPrint(0, true)}>Choose printer &amp; print</button>
              <a href="https://support.google.com/chrome/answer/12576972" target="_blank" rel="noreferrer">Bluetooth and serial permission help</a>
            </>}
            {method === "rawbt-manual" && <p className="muted">Compatibility mode opens RawBT, which controls its own printer selection. It prints both copies continuously. For automatic separation without RawBT, use Direct Bluetooth when Chrome detects the printer.</p>}
          </div>
        )}
        {printError && <p role="alert"><AlertTriangle size={18} /> {printError}</p>}
        {status && <p role="status" aria-live="polite"><strong>{status}</strong></p>}
        {busy ? <p className="muted">Keep this page open until printing finishes.</p> :
          phase === "printing" ? <button className="secondary" onClick={() => setPhase("confirm")}>I closed the print dialog</button> :
          <div className="actions" style={{ flexWrap: "wrap" }}>
            {phase === "ready" || phase === "error" ? <>
              {method === "serial" && <button className="secondary" onClick={() => directPrint(0, true)}>Connect printer &amp; print</button>}
              <button className="primary" onClick={() => printCopy(0)}><Printer size={17} /> Print</button>
            </> : <button className="primary" onClick={() => onClose(true)}><CheckCircle2 size={17} /> Confirm printed</button>}
            <button className="secondary" onClick={() => printCopy(1)}><Printer size={17} /> Reprint customer copy</button>
            <button className="secondary" onClick={() => printCopy(2)}><Printer size={17} /> Reprint staff copy</button>
            <button className="secondary" onClick={() => onClose(false)}>Close</button>
          </div>
        }
      </div>
      {method === "browser" && <div className="pos-print-pages">
        {browserCopy !== 2 && <ReceiptCopy data={data} copy={1} />}
        {browserCopy !== 1 && <ReceiptCopy data={data} copy={2} />}
      </div>}
    </div>
  );
}
