import React, { useState, useEffect } from "react";
import { Link, useParams } from "react-router-dom";
import {
  Plus,
  Edit3,
  ArrowUpRight,
  ArrowRight,
  Shirt,
  Scale,
  Wind,
  Clock,
  Check,
  Trash2,
  Printer,
  Waves,
  PackageCheck,
  RefreshCw,
} from "lucide-react";
import Decimal from "decimal.js";
import { api, post, put } from "./api";
import { useApp } from "./context";
import { PaymentDialog, paymentPayload, paymentLabel, paymentArrangementLabel } from "./payment-flow";
import { shopPaymentDateTime } from "./payment-date";
import { customerDisplayName } from "./customer-display";
import { PosReceiptPrint } from "./pos-receipt-print";
import { OFFICIAL_LOGO } from "./brand";
import {
  useData,
  PageHead,
  Loading,
  ErrorBox,
  Empty,
  Field,
  SaveButton,
  Modal,
  Table,
  SearchBox,
  Pager,
  Badge,
  cash,
  date,
  label,
  stages,
} from "./ui";
export function SalesChart({ rows = [] }) {
  const max = Math.max(...rows.map((r) => Number(r.sales)), 1);
  return (
    <div className="sales-chart">
      {rows.length ? (
        rows.map((r) => (
          <div className="chart-col" key={r.date}>
            <span>{cash(r.sales)}</span>
            <div className="bar-track">
              <div
                style={{
                  height: Math.max(2, (Number(r.sales) / max) * 100) + "%",
                }}
              />
            </div>
            <small>{r.date.slice(5)}</small>
          </div>
        ))
      ) : (
        <Empty>Sales will appear as orders are received.</Empty>
      )}
    </div>
  );
}
export function Dashboard() {
  const [rev, setRev] = useState(0);
  const { data: d, error, loading } = useData("/dashboard", rev);
  useEffect(() => {
    const id = setInterval(() => setRev((v) => v + 1), 30000);
    return () => clearInterval(id);
  }, []);
  const { user } = useApp();
  return (
    <>
      <PageHead
        title={`Good ${new Date().getHours() < 12 ? "morning" : "day"}, ${user.name.split(" ")[0]}`}
      >
        <button className="secondary" onClick={() => setRev((v) => v + 1)}>
          <RefreshCw size={17} /> Refresh
        </button>
        <Link className="primary" to="/new">
          <Plus size={19} /> New order
        </Link>
      </PageHead>
      <ErrorBox message={error} />
      {loading && !d ? (
        <Loading />
      ) : (
        d && (
          <>
            <div className="summary-grid">
              <div className="stat hero-stat">
                <span>Today's sales</span>
                <h2>{cash(d.todaySales)}</h2>
                <small>Orders received today · excludes cancellations</small>
                <ArrowUpRight className="stat-icon" />
              </div>
              <Stat title="Today's orders" value={d.todayOrders} />
              <Stat title="Active orders" value={d.activeOrders} />
              <Stat
                title="Ready for pickup"
                value={d.statuses.READY || 0}
                accent
              />
            </div>
            <div className="section-title">
              <h2>On the floor</h2>
              <Link to="/orders">
                View orders <ArrowRight size={16} />
              </Link>
            </div>
            <div className="stage-cards">
              {["RECEIVED", "WASHING", "DRYING", "FOLDING"].map((s) => (
                <Link
                  to={"/orders?status=" + s}
                  className={"stage-card " + s.toLowerCase()}
                  key={s}
                >
                  <Badge value={s} />
                  <strong>{d.statuses[s] || 0}</strong>
                  <span>orders</span>
                </Link>
              ))}
            </div>
            <div className="dashboard-panels">
              <section className="panel">
                <div className="section-title">
                  <h2>Sales this week</h2>
                  <span className="muted">Last 7 days</span>
                </div>
                <SalesChart rows={d.trend} />
              </section>
              <section className="panel">
                <h2>Order status</h2>
                <div className="status-bars">
                  {stages.map((s) => (
                    <div key={s}>
                      <span>{label(s)}</span>
                      <div>
                        <i
                          className={s.toLowerCase()}
                          style={{
                            width:
                              Math.max(
                                2,
                                (100 * (d.statuses[s] || 0)) /
                                  Math.max(...Object.values(d.statuses), 1),
                              ) + "%",
                          }}
                        />
                      </div>
                      <strong>{d.statuses[s] || 0}</strong>
                    </div>
                  ))}
                </div>
              </section>
            </div>
            <div className="quick-stats">
              <Stat title="Claimed today" value={d.claimedToday} />
              <Stat title="Unpaid orders" value={d.unpaidOrders} />
              <Stat title="Low inventory" value={d.lowInventory} />
            </div>
          </>
        )
      )}
    </>
  );
}
function Stat({ title, value, accent }) {
  return (
    <div className={"stat " + (accent ? "accent-stat" : "")}>
      <span>{title}</span>
      <h2>{value}</h2>
    </div>
  );
}
export function CustomerForm({ onSaved, onClose, customer = null }) {
  const [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const editing = !!customer;
  return (
    <Modal title={editing ? "Edit customer" : "New customer"} onClose={onClose}>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError("");
          try {
            const values = Object.fromEntries(new FormData(e.currentTarget));
            const saved = editing
              ? await put("/customers/" + customer.id, values)
              : await post("/customers", values);
            onSaved(saved);
          } catch (e) {
            setError(e.message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <ErrorBox message={error} />
        <Field label="Customer name" name="name" required maxLength={160} autoFocus defaultValue={customer?.name || ""} />
        <Field label="Phone number" name="phone" type="tel" placeholder="09XX XXX XXXX (optional)" maxLength={20} defaultValue={customer?.phone || ""} />
        <Field label="Room / Unit (optional)" name="roomUnit" maxLength={80} placeholder="e.g. Room 204, Unit 5B, Dorm 3" defaultValue={customer?.roomUnit || ""} />
        <SaveButton busy={busy}>
          {editing ? "Save customer" : "Register customer"}
        </SaveButton>
      </form>
    </Modal>
  );
}
export function NewOrder() {
  const { notify } = useApp();
  const { data: services, error: sError } = useData("/services");
  const [q, setQ] = useState(""),
    [customer, setCustomer] = useState(null),
    [newCustomer, setNewCustomer] = useState(false),
    [lines, setLines] = useState([]),
    [express, setExpress] = useState(false),
    [payment, setPayment] = useState("UNPAID"),
    [reference, setReference] = useState(""),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [saved, setSaved] = useState(null),
    [key, setKey] = useState(crypto.randomUUID()),
    [from, setFrom] = useState(""),
    [to, setTo] = useState("");
  const { data: customers, error: cError } = useData(
    "/customers?q=" + encodeURIComponent(q),
  );
  const priced = lines.map((l) => {
    const s = services?.find((s) => s.id === l.serviceId);
    const actual = new Decimal(l.actualQuantity || 0),
      billable = Decimal.max(actual, s?.minimumQuantity || 0),
      price = new Decimal(l.express ? s.expressPrice : s.regularPrice);
    return {
      ...l,
      s,
      billable,
      price,
      total: billable.mul(price).toDecimalPlaces(2, Decimal.ROUND_HALF_UP),
    };
  });
  const total = priced.reduce((a, l) => a.add(l.total), new Decimal(0));
  const update = (i, field, value) => {
    const changed = lines.map((l, n) =>
      n === i ? { ...l, [field]: value } : l,
    );
    if (field !== "express") {
      setLines(changed);
      return;
    }
    const merged = [];
    for (const line of changed) {
      const existing = merged.find(
        (l) => l.serviceId === line.serviceId && l.express === line.express,
      );
      if (existing)
        existing.actualQuantity = new Decimal(existing.actualQuantity || 0)
          .add(line.actualQuantity || 0)
          .toString();
      else merged.push({ ...line });
    }
    setLines(merged);
  };
  return (
    <>
      <PageHead title="New order" eyebrow="POINT OF SALE">
        <span className="muted">Start with a customer, then add services.</span>
      </PageHead>
      <ErrorBox message={error || sError || cError} />
      <div className="pos-grid">
        <div className="pos-left">
          <section className="panel">
            <div className="section-title">
              <h2>
                <span className="step">1</span> Customer
              </h2>
              <button
                className="text-button"
                onClick={() => setNewCustomer(true)}
              >
                <Plus size={16} /> New customer
              </button>
            </div>
            {customer ? (
              <div className="selected-customer">
                <span className="avatar">{customer.name[0]}</span>
                <div>
                  <strong>{customerDisplayName(customer)}</strong>
                  <small>{customer.phone}</small>
                </div>
                <button className="secondary" onClick={() => setCustomer(null)}>
                  Change
                </button>
              </div>
            ) : (
              <>
                <SearchBox
                  value={q}
                  onChange={setQ}
                  placeholder="Search name, phone, room or unit"
                />
                <div className="customer-results">
                  {customers?.rows.slice(0, 5).map((c) => (
                    <button key={c.id} onClick={() => setCustomer(c)}>
                      <span>
                        <strong>{customerDisplayName(c)}</strong>
                        <small>{c.phone || "No phone number"}</small>
                      </span>
                      <Plus size={17} />
                    </button>
                  ))}
                  {customers && !customers.rows.length && (
                    <Empty>No customers found. Register a new customer.</Empty>
                  )}
                </div>
              </>
            )}
          </section>
          <section className="panel">
            <div className="section-title">
              <h2>
                <span className="step">2</span> Services
              </h2>
              <div className="segmented">
                <button
                  className={!express ? "selected" : ""}
                  onClick={() => setExpress(false)}
                >
                  Regular
                </button>
                <button
                  className={express ? "selected" : ""}
                  onClick={() => setExpress(true)}
                >
                  <Wind size={15} /> Express
                </button>
              </div>
            </div>
            <div className="service-grid">
              {services?.map((s) => (
                <button
                  className="service-card"
                  key={s.id}
                  onClick={() =>
                    setLines((current) => {
                      const index = current.findIndex(
                        (l) => l.serviceId === s.id && l.express === express,
                      );
                      return index < 0
                        ? [
                            ...current,
                            { serviceId: s.id, actualQuantity: "1", express },
                          ]
                        : current.map((l, i) =>
                            i === index
                              ? {
                                  ...l,
                                  actualQuantity: new Decimal(
                                    l.actualQuantity || 0,
                                  )
                                    .add(1)
                                    .toString(),
                                }
                              : l,
                          );
                    })
                  }
                >
                  <span
                    className={
                      "service-icon " + (s.unit === "KG" ? "blue" : "amber")
                    }
                  >
                    {s.unit === "KG" ? <Waves /> : <Shirt />}
                  </span>
                  <strong>{s.name}</strong>
                  <span className="service-price">
                    {cash(express ? s.expressPrice : s.regularPrice)}{" "}
                    <small>/ {s.unit === "KG" ? "kg" : "piece"}</small>
                  </span>
                  <small className="muted">
                    Minimum {s.minimumQuantity} {s.unit === "KG" ? "kg" : "pc"}
                  </small>
                  <span className="card-plus">
                    <Plus size={17} />
                  </span>
                </button>
              ))}
            </div>
            {!services ? (
              <Loading />
            ) : (
              !services.length && (
                <Empty>Ask Admin to activate a service.</Empty>
              )
            )}
          </section>
        </div>
        <section className="panel order-summary">
          <div className="section-title">
            <h2>Order summary</h2>
            <span className="count">{lines.length} services</span>
          </div>
          <div className="order-lines">
            {priced.length ? (
              priced.map((l, i) => (
                <div className="order-line" key={i}>
                  <div className="line-top">
                    <strong>{l.s.name}</strong>
                    <button
                      className="icon"
                      aria-label={"Remove " + l.s.name}
                      onClick={() => setLines(lines.filter((_, n) => n !== i))}
                    >
                      <Trash2 size={17} />
                    </button>
                  </div>
                  <div className="line-inputs">
                    <Field
                      label={"Actual " + (l.s.unit === "KG" ? "kg" : "pieces")}
                      type="number"
                      min={l.s.unit === "KG" ? "0.001" : "1"}
                      step={l.s.unit === "KG" ? "0.001" : "1"}
                      value={l.actualQuantity}
                      onChange={(e) =>
                        update(i, "actualQuantity", e.target.value)
                      }
                    />
                    <Field label="Speed">
                      <select
                        value={l.express ? "EXPRESS" : "REGULAR"}
                        onChange={(e) =>
                          update(i, "express", e.target.value === "EXPRESS")
                        }
                      >
                        <option value="REGULAR">Regular</option>
                        <option value="EXPRESS">Express</option>
                      </select>
                    </Field>
                  </div>
                  <div className="line-bottom">
                    <small>
                      Billable {l.billable.toString()} {l.s.unit.toLowerCase()}{" "}
                      × {cash(l.price)}
                    </small>
                    <strong>{cash(l.total)}</strong>
                  </div>
                </div>
              ))
            ) : (
              <Empty>Select a service to start the order.</Empty>
            )}
          </div>
          <details>
            <summary>Approximate pickup window (optional)</summary>
            <Field
              label="From"
              type="datetime-local"
              value={from}
              onChange={(e) => setFrom(e.target.value)}
            />
            <Field
              label="To"
              type="datetime-local"
              value={to}
              onChange={(e) => setTo(e.target.value)}
            />
            <small className="muted">
              Leave blank to use the shop's turnaround estimate. Times use this
              device's timezone.
            </small>
          </details>
          <div className="total">
            <span>Total due</span>
            <strong>{cash(total)}</strong>
          </div>
          <Field label="Payment">
            <select
              value={payment}
              onChange={(e) => setPayment(e.target.value)}
            >
              <option value="UNPAID">Unpaid · Pay upon pickup</option>
              <option value="PAY_LATER">Unpaid · Pay later</option>
              <option value="CASH">Paid · Cash</option>
              <option value="GCASH">Paid · GCash</option>
            </select>
          </Field>
          {payment === "GCASH" && (
            <Field
              label="GCash reference"
              value={reference}
              onChange={(e) => setReference(e.target.value)}
              required
            />
          )}
          <button
            className="primary full"
            disabled={busy || !customer || !lines.length}
            onClick={async () => {
              setBusy(true);
              setError("");
              try {
                const o = await post("/orders", {
                  requestKey: key,
                  customerId: customer.id,
                  items: lines,
                  paymentArrangement: payment === "PAY_LATER" ? "PAY_LATER" : "PAY_ON_PICKUP",
                  ...(!["UNPAID", "PAY_LATER"].includes(payment)
                    ? {
                        payment: {
                          method: payment,
                          ...(payment === "GCASH" ? { reference } : {}),
                        },
                      }
                    : {}),
                  ...(from
                    ? { estimatedFrom: new Date(from).toISOString() }
                    : {}),
                  ...(to ? { estimatedTo: new Date(to).toISOString() } : {}),
                });
                setSaved(o.id);
                setLines([]);
                setCustomer(null);
                setPayment("UNPAID");
                setReference("");
                setFrom("");
                setTo("");
                setKey(crypto.randomUUID());
                notify("Order " + o.orderNumber + " received");
              } catch (e) {
                setError(e.message);
              } finally {
                setBusy(false);
              }
            }}
          >
            {busy ? "Saving order…" : "Save order"}
            <ArrowRight size={18} />
          </button>
          <p className="small muted center">New orders begin at Received.</p>
        </section>
      </div>
      {newCustomer && (
        <CustomerForm
          onClose={() => setNewCustomer(false)}
          onSaved={(c) => {
            setCustomer(c);
            setNewCustomer(false);
          }}
        />
      )}
      {saved && <OrderDetail id={saved} onClose={() => setSaved(null)} />}
    </>
  );
}
export function OrderList({ mode = "orders", customerId, deletedOnly = false }) {
  const { admin } = useApp();
  const [q, setQ] = useState(""),
    [status, setStatus] = useState(
      new URLSearchParams(location.search).get("status") || "",
    ),
    [page, setPage] = useState(1),
    [rev, setRev] = useState(0),
    [selected, setSelected] = useState(null),
    [deletedView, setDeletedView] = useState(deletedOnly);
  const path =
    "/orders?q=" +
    encodeURIComponent(q) +
    "&page=" +
    page +
    "&view=" +
    mode +
    (status ? "&status=" + status : "") +
    (customerId ? "&customerId=" + customerId : "") +
    (deletedView ? "&deleted=1" : "");
  const { data, error, loading } = useData(path, rev);
  useEffect(() => {
    setPage(1);
  }, [q, status]);
  const title =
    mode === "pickup"
      ? "Pickup & claim"
      : mode === "transactions"
        ? deletedView ? "Deleted transactions" : "Transactions"
        : "Orders";
  return (
    <>
      {!customerId && (
        <PageHead title={title}>
          {mode === "transactions" && admin && !deletedOnly && (
            <button className="secondary" onClick={() => { setDeletedView((v) => !v); setPage(1); setStatus(""); }}>
              <Trash2 size={17} /> {deletedView ? "Back to transactions" : "Deleted transactions"}
            </button>
          )}
          {!deletedView && !deletedOnly && <Link to="/new" className="primary">
            <Plus size={18} /> New order
          </Link>}
        </PageHead>
      )}
      <section className="panel">
        <div className="filters">
          <SearchBox
            value={q}
            onChange={setQ}
            placeholder={
              mode === "pickup"
                ? "Order #, customer, phone, or scan / paste QR link"
                : "Search order #, customer name, or phone"
            }
          />
          {!deletedView && !deletedOnly && <select
            aria-label="Laundry status"
            value={status}
            onChange={(e) => setStatus(e.target.value)}
          >
            <option value="">All statuses</option>
            {[...stages, "CANCELLED"].map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>}
          <button
            className="secondary"
            onClick={() => setRev((v) => v + 1)}
            aria-label="Refresh orders"
          >
            <RefreshCw size={18} />
          </button>
        </div>
        {mode === "pickup" && (
          <p className="muted">
            Ready orders can be claimed once paid, or under Pay Later terms. A USB/Bluetooth QR scanner
            can enter the tracking link in search.
          </p>
        )}
        <ErrorBox message={error} />
        {loading ? (
          <Loading />
        ) : data?.rows.length ? (
          <>
            <Table
              headers={[
                "Order / received",
                "Customer",
                "Services · actual → billable",
                "Total",
                "Payment",
                "Status",
                "Staff / claimed",
                "",
              ]}
            >
              {data.rows.map((o) => (
                <tr key={o.id}>
                  <td>
                    <button
                      className="text-button"
                      onClick={() => setSelected(o.id)}
                    >
                      {o.orderNumber}
                    </button>
                    <small>{date(o.createdAt)}</small>
                  </td>
                  <td>
                    <strong>{o.customerName}</strong>
                    <small>{o.customerPhone}{o.customerRoomUnit ? " · " + o.customerRoomUnit : ""}</small>
                    {o.washingMachine && <small>Machine: {o.washingMachine}</small>}
                  </td>
                  <td>
                    {o.items.map((i) => (
                      <div key={i.id}>
                        {i.serviceName}
                        <small>
                          {i.actualQuantity} → {i.billableQuantity} {i.unit} ·{" "}
                          {i.express ? "Express" : "Regular"}
                        </small>
                      </div>
                    ))}
                  </td>
                  <td className="money">{cash(o.total)}</td>
                  <td>
                    <Badge value={o.paymentStatus} />
                    <small>{o.payment?.method || paymentArrangementLabel(o.paymentArrangement)}</small>
                  </td>
                  <td>
                    <Badge value={o.status} />
                  </td>
                  <td>
                    {o.user.name}
                    <small>
                      {deletedView ? "Deleted " + date(o.deletedAt) : o.claimedAt ? date(o.claimedAt) : "Not claimed"}
                    </small>
                  </td>
                  <td>
                    <button
                      className="secondary"
                      onClick={() => setSelected(o.id)}
                    >
                      {mode === "pickup" ? "Process" : "Open"}
                      <ArrowRight size={16} />
                    </button>
                  </td>
                </tr>
              ))}
            </Table>
            <Pager page={page} total={data.total} onChange={setPage} />
          </>
        ) : (
          <Empty>No matching orders.</Empty>
        )}
      </section>
      {selected && (
        <OrderDetail
          id={selected}
          onClose={() => {
            setSelected(null);
            setRev((v) => v + 1);
          }}
          onChanged={() => setRev((v) => v + 1)}
        />
      )}
    </>
  );
}
export function OrderDetail({ id, onClose, onChanged = () => {} }) {
  const { admin, notify } = useApp(),
    [rev, setRev] = useState(0),
    { data: o, error, loading } = useData("/orders/" + id, rev);
  const [busy, setBusy] = useState(false),
    [err, setErr] = useState(""),
    [method, setMethod] = useState("CASH"),
    [reference, setReference] = useState(""),
    [provider, setProvider] = useState("MAYA"),
    [paidAtLocal, setPaidAtLocal] = useState(""),
    [paymentReceiptDataUrl, setPaymentReceiptDataUrl] = useState(""),
    [paymentOpen, setPaymentOpen] = useState(false),
    [paymentEditing, setPaymentEditing] = useState(false),
    [arrangementDraft, setArrangementDraft] = useState("PAY_ON_PICKUP"),
    [receipt, setReceipt] = useState(null),
    [reason, setReason] = useState(""),
    [washingMachine, setWashingMachine] = useState(""),
    [cancel, setCancel] = useState(false),
    [editing, setEditing] = useState(false),
    [confirmDelete, setConfirmDelete] = useState(false),
    [reopenClaim, setReopenClaim] = useState(false),
    [reopenReason, setReopenReason] = useState(""),
    [receivedEditing, setReceivedEditing] = useState(false),
    [receivedAtLocal, setReceivedAtLocal] = useState(""),
    [receivedReason, setReceivedReason] = useState(""),
    [claimEditing, setClaimEditing] = useState(false),
    [claimedAtLocal, setClaimedAtLocal] = useState(""),
    [claimedReason, setClaimedReason] = useState("");
  async function action(fn) {
    setBusy(true);
    setErr("");
    try {
      await fn();
      setRev((v) => v + 1);
      onChanged();
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  }
  const next = o && stages[stages.indexOf(o.status) + 1];
  const latestReceivedTime = o ? shopPaymentDateTime(new Date(Math.min(
    Date.now(),
    o.payment?.createdAt ? new Date(o.payment.createdAt).getTime() : Infinity,
    o.claimedAt ? new Date(o.claimedAt).getTime() : Infinity,
  ))) : "";
  // Backdated pickups can be before payment and status-entry timestamps.
  // Received remains the earliest valid physical event.
  const earliestClaimTime = o ? shopPaymentDateTime(o.createdAt) : "";
  useEffect(() => setWashingMachine(o?.washingMachine || ""), [o?.washingMachine]);
  useEffect(() => setArrangementDraft(o?.paymentArrangement || "PAY_ON_PICKUP"), [o?.id, o?.paymentArrangement]);
  return (
    <Modal title={o?.orderNumber || "Order details"} onClose={onClose} wide>
      <ErrorBox message={error || err} />
      {loading && !o ? (
        <Loading />
      ) : (
        o && (
          <>
            <div className="detail-heading">
              <div>
                <h2>{o.customerName}</h2>
                <p>{o.customerPhone}{o.customerRoomUnit ? " · Room / Unit: " + o.customerRoomUnit : ""}</p>
              </div>
              <div className="actions">
                <Badge value={o.status} />
                <Badge value={o.paymentStatus} />
                {o.deletedAt && <Badge value="DELETED" />}
              </div>
            </div>
            <div className="workflow">
              {stages.map((s, i) => (
                <div
                  className={stages.indexOf(o.status) >= i ? "done" : ""}
                  key={s}
                >
                  <span>
                    {stages.indexOf(o.status) > i ? <Check size={14} /> : i + 1}
                  </span>
                  <small>{label(s)}</small>
                </div>
              ))}
            </div>
            <Table headers={["Service", "Actual", "Billable", "Rate", "Total"]}>
              {o.items.map((i, index) => (
                <tr key={i.id}>
                  <td>
                    Load {index + 1} · {i.serviceName}
                    <small>{i.express ? "Express" : "Regular"} · Individual load</small>
                  </td>
                  <td>
                    {i.actualQuantity} {i.unit}
                  </td>
                  <td>
                    {i.billableQuantity} {i.unit}
                  </td>
                  <td>{cash(i.unitPrice)}</td>
                  <td>{cash(i.total)}</td>
                </tr>
              ))}
            </Table>
            <div className="detail-meta">
              <p className="received-date-display">
                Received <strong>{date(o.createdAt)}</strong>
                {admin && !o.deletedAt && o.status !== "CANCELLED" && (
                  <button
                    type="button"
                    className="secondary received-date-edit-button"
                    disabled={busy}
                    onClick={() => {
                      setReceivedAtLocal(shopPaymentDateTime(o.createdAt));
                      setReceivedReason("");
                      setClaimEditing(false);
                      setReceivedEditing(true);
                    }}
                  >
                    <Edit3 size={15} /> Edit received date/time
                  </button>
                )}
              </p>
              {o.status === "CLAIMED" && (
                <p className="received-date-display claim-date-display">
                  Claimed <strong>{o.claimedAt ? date(o.claimedAt) : "Not recorded"}</strong>
                  {admin && !o.deletedAt && (
                    <button
                      type="button"
                      className="secondary received-date-edit-button"
                      disabled={busy}
                      onClick={() => {
                        setClaimedAtLocal(o.claimedAt
                          ? shopPaymentDateTime(o.claimedAt)
                          : shopPaymentDateTime());
                        setClaimedReason("");
                        setReceivedEditing(false);
                        setClaimEditing(true);
                      }}
                    >
                      <Edit3 size={15} /> Edit claim date/time
                    </button>
                  )}
                </p>
              )}
              <p>
                Approximate pickup{" "}
                <strong>
                  {date(o.estimatedFrom)} – {date(o.estimatedTo)}
                </strong>
              </p>
              <p>
                Washing machine <strong>{o.washingMachine || "Not assigned yet"}</strong>
              </p>
              <p>
                Payment{" "}
                <strong>
                  {o.payment
                    ? `${paymentLabel(o.payment.method, o.payment.provider)} · ${cash(o.payment.amount)} · ${date(o.payment.createdAt)}`
                    : paymentArrangementLabel(o.paymentArrangement) + " · Unpaid"}
                </strong>
                {o.payment?.receiptMime && (
                  <button
                    type="button"
                    className="text-button"
                    onClick={() =>
                      window.open(
                        (window.location.pathname.match(/^\/w\/[a-z0-9][a-z0-9-]{2,39}(?=\/|$)/)?.[0] || "") + "/api/orders/" + id + "/payment-receipt",
                        "_blank",
                        "noopener,noreferrer",
                      )
                    }
                  >
                    View payment receipt
                  </button>
                )}
              </p>
              <p>
                Total <strong>{cash(o.total)}</strong>
              </p>
            </div>
            {admin && receivedEditing && !o.deletedAt && o.status !== "CANCELLED" && (
              <div className="action-panel received-date-editor">
                <div>
                  <h3>Correct when the laundry was received</h3>
                  <p className="muted">
                    This updates the order's received date and the date used for order-based
                    reporting. The payment date, claim status, charges, and inventory remain unchanged.
                    The original value and your reason are saved in transaction history.
                  </p>
                </div>
                <div className="received-date-editor-grid">
                  <Field label="Actual received date and time">
                    <input
                      aria-label="Actual received date and time"
                      type="datetime-local"
                      max={latestReceivedTime}
                      step="60"
                      required
                      value={receivedAtLocal}
                      onChange={(e) => setReceivedAtLocal(e.target.value)}
                    />
                  </Field>
                  <Field label="Reason for the correction">
                    <textarea
                      aria-label="Reason for received date correction"
                      rows={3}
                      maxLength={500}
                      placeholder="e.g. Laundry was dropped off the previous afternoon"
                      value={receivedReason}
                      onChange={(e) => setReceivedReason(e.target.value)}
                    />
                  </Field>
                </div>
                <p className="small muted">
                  Received time cannot be in the future, after payment, or after pickup.
                  To correct a payment that predates receipt, edit the payment date first.
                </p>
                <div className="actions">
                  <button type="button" className="secondary" disabled={busy}
                    onClick={() => { setReceivedEditing(false); setReceivedReason(""); }}>
                    Cancel
                  </button>
                  <button type="button" className="primary"
                    disabled={busy || !receivedAtLocal ||
                      receivedAtLocal > latestReceivedTime ||
                      receivedAtLocal === shopPaymentDateTime(o.createdAt) ||
                      receivedReason.trim().length < 5}
                    onClick={() => action(async () => {
                      await put("/orders/" + id + "/received-at", {
                        receivedAtLocal, reason: receivedReason.trim(),
                      });
                      setReceivedEditing(false);
                      setReceivedReason("");
                      notify("Received date updated; the original is saved in transaction history.");
                    })}>
                    Save received date
                  </button>
                </div>
              </div>
            )}
            {!o.deletedAt && o.status !== "CANCELLED" && o.status !== "CLAIMED" &&
              o.paymentStatus === "UNPAID" && (
              <div className="action-panel">
                <h3>Payment arrangement</h3>
                <p className="muted small">Change the arrangement while this order is unclaimed. No payment is collected by this change.</p>
                <div className="actions">
                  <label className="field">
                    <span>Payment terms</span>
                    <select aria-label="Payment arrangement" disabled={busy}
                      value={arrangementDraft} onChange={(e) => setArrangementDraft(e.target.value)}>
                      <option value="PAY_ON_PICKUP">Pay Upon Pickup</option>
                      <option value="PAY_LATER">Pay Later</option>
                    </select>
                  </label>
                  <button type="button" className="primary"
                    disabled={busy || arrangementDraft === (o.paymentArrangement || "PAY_ON_PICKUP")}
                    onClick={() => action(async () => {
                      await put("/orders/" + id + "/payment-arrangement", {
                        paymentArrangement: arrangementDraft,
                      });
                      notify("Payment arrangement updated");
                    })}>
                    Save arrangement
                  </button>
                </div>
              </div>
            )}
            {admin && claimEditing && !o.deletedAt && o.status === "CLAIMED" && (
              <div className="action-panel received-date-editor claim-date-editor">
                <div>
                  <h3>Correct when the laundry was claimed</h3>
                  <p className="muted">
                    This changes the recorded pickup/claim time and claim-date dashboard totals.
                    The received date, payment date, amount, and status stay unchanged.
                    The previous claim date and your reason are preserved in transaction history.
                  </p>
                </div>
                <div className="received-date-editor-grid">
                  <Field label="Actual claim date and time">
                    <input
                      aria-label="Actual claim date and time"
                      type="datetime-local"
                      max={shopPaymentDateTime()}
                      step="60"
                      required
                      value={claimedAtLocal}
                      onChange={(event) => setClaimedAtLocal(event.target.value)}
                    />
                  </Field>
                  <Field label="Reason for the correction">
                    <textarea
                      aria-label="Reason for claim date correction"
                      rows={3}
                      maxLength={500}
                      placeholder="e.g. Laundry was actually picked up yesterday afternoon"
                      value={claimedReason}
                      onChange={(event) => setClaimedReason(event.target.value)}
                    />
                  </Field>
                </div>
                <p className="small muted">
                  You may select any earlier date after the laundry was received, even if
                  payment or the Ready status was recorded later. Future dates are not allowed.
                  {claimedAtLocal && claimedAtLocal < earliestClaimTime && (
                    <strong> This date is before Received. Edit the received date first.</strong>
                  )}
                </p>
                <div className="actions">
                  <button type="button" className="secondary" disabled={busy}
                    onClick={() => { setClaimEditing(false); setClaimedReason(""); }}>
                    Cancel
                  </button>
                  <button type="button" className="primary"
                    disabled={busy || !claimedAtLocal ||
                      claimedAtLocal < earliestClaimTime ||
                      claimedAtLocal > shopPaymentDateTime() ||
                      claimedAtLocal === (o.claimedAt ? shopPaymentDateTime(o.claimedAt) : "") ||
                      claimedReason.trim().length < 5}
                    onClick={() => action(async () => {
                      await put("/orders/" + id + "/claimed-at", {
                        claimedAtLocal, reason: claimedReason.trim(),
                      });
                      setClaimEditing(false);
                      setClaimedReason("");
                      notify("Claim date updated; the original is saved in transaction history.");
                    })}>
                    Save claim date
                  </button>
                </div>
              </div>
            )}
            {!o.deletedAt && o.status !== "CANCELLED" && o.paymentStatus === "PAID" && (admin || o.status !== "CLAIMED") && (
              <div className="action-panel">
                <h3>Recorded payment</h3>
                <p className="muted">
                  {paymentLabel(o.payment?.method, o.payment?.provider)}
                  {o.payment?.reference ? " · Ref: " + o.payment.reference : ""}.
                  {admin ? " Correct the payment method, reference, or actual payment date without charging twice or changing the total." : " Correct the payment method without charging twice."}
                </p>
                <button
                  type="button"
                  className="secondary"
                  disabled={busy}
                  onClick={() => {
                    setPaymentEditing(true);
                    setMethod(o.payment.method);
                    setProvider(o.payment.provider || "MAYA");
                    setReference(o.payment.reference || "");
                    setPaidAtLocal(shopPaymentDateTime(o.payment.createdAt));
                    setPaymentReceiptDataUrl("");
                    setPaymentOpen(true);
                  }}
                >
                  <Edit3 size={17} /> {admin ? "Edit payment details and date" : "Change payment method"}
                </button>
                {o.status === "CLAIMED" && (
                  <p className="muted small">
                    Recorded paid: <strong>{date(o.payment.createdAt)}</strong>. Admin can correct
                    when payment actually arrived. The original order date remains unchanged.
                    Earlier values are retained in the audit trail.
                  </p>
                )}
              </div>
            )}
            {admin && !o.deletedAt && o.status === "CLAIMED" && (
              <div className="action-panel claim-reopen-panel">
                <h3>Claimed transaction correction</h3>
                <p className="muted">
                  If this laundry was marked Claimed by mistake, return it to Ready
                  so it appears in Pickup and can be claimed correctly later.
                  Existing payment, receipt, price, and supply deductions stay unchanged.
                </p>
                {!reopenClaim ? (
                  <button type="button" className="secondary" disabled={busy}
                    onClick={() => { setReopenClaim(true); setReopenReason(""); }}>
                    <Edit3 size={17} /> Return claimed order to Ready
                  </button>
                ) : (
                  <div className="claim-reopen-confirmation">
                    <Field label="Reason for reversing this claim">
                      <textarea
                        rows={3}
                        maxLength={500}
                        aria-label="Reason for reversing this claim"
                        placeholder="e.g. Claimed by mistake; customer has not collected the laundry"
                        value={reopenReason}
                        onChange={(event) => setReopenReason(event.target.value)}
                      />
                    </Field>
                    <div className="actions">
                      <button type="button" className="secondary" disabled={busy}
                        onClick={() => { setReopenClaim(false); setReopenReason(""); }}>
                        Keep claimed
                      </button>
                      <button type="button" className="primary"
                        disabled={busy || reopenReason.trim().length < 5}
                        onClick={() => action(async () => {
                          await post("/orders/" + id + "/reopen", { reason: reopenReason.trim() });
                          setReopenClaim(false);
                          setReopenReason("");
                          notify("Transaction moved back to Ready. Payment is preserved.");
                        })}>
                        Confirm return to Ready
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
            {!o.deletedAt && o.status !== "CANCELLED" &&
              (o.status !== "CLAIMED" || (o.paymentStatus === "UNPAID" && o.paymentArrangement === "PAY_LATER")) && (
              <div className="action-panel">
                {o.paymentStatus === "UNPAID" && (
                  <div>
                    <h3>Receive full payment</h3>
                    <p className="muted">
                      Use the same payment flow as Water POS. Amount: {cash(o.total)}
                    </p>
                    <button
                      className="primary"
                      disabled={busy}
                      onClick={() => {
                        setPaymentEditing(false);
                        setMethod("CASH");
                        setReference("");
                        setProvider("MAYA");
                        setPaidAtLocal(shopPaymentDateTime());
                        setPaymentReceiptDataUrl("");
                        setPaymentOpen(true);
                      }}
                    >
                      Payment · {cash(o.total)}
                    </button>
                  </div>
                )}
                {next === "WASHING" && (
                  <Field label="Washing machine / machine number">
                    <input
                      value={washingMachine}
                      onChange={(event) => setWashingMachine(event.target.value)}
                      placeholder="e.g. Washer 1 · 12 kg"
                      maxLength={80}
                      required
                    />
                  </Field>
                )}
                {next && (
                  <div className="section-title">
                    <div>
                      <h3>
                        {next === "CLAIMED"
                          ? "Complete pickup"
                          : "Move laundry forward"}
                      </h3>
                      {next === "CLAIMED" && o.paymentStatus === "UNPAID" && (
                        <p className="muted">
                          {o.paymentArrangement === "PAY_LATER"
                            ? "Pay Later: this order can be claimed now; the outstanding balance remains due."
                            : "Payment is required before claiming."}
                        </p>
                      )}
                    </div>
                    <button
                      className="primary"
                      disabled={
                        busy ||
                        (next === "CLAIMED" && o.paymentStatus !== "PAID" && o.paymentArrangement !== "PAY_LATER") ||
                        (next === "WASHING" && !washingMachine.trim())
                      }
                      onClick={() =>
                        action(() =>
                          post("/orders/" + id + "/status", {
                            status: next,
                            ...(next === "WASHING"
                              ? { washingMachine: washingMachine.trim() }
                              : {}),
                          }),
                        )
                      }
                    >
                      Mark {label(next)}
                      <ArrowRight size={18} />
                    </button>
                  </div>
                )}
              </div>
            )}
            <div className="actions detail-actions">
              {admin && !o.deletedAt && (
                <button
                  className="secondary"
                  disabled={busy}
                  onClick={() =>
                    action(async () =>
                      setReceipt(await post("/orders/" + id + "/receipt")),
                    )
                  }
                >
                  <Printer size={18} />{" "}
                  {o.printCount ? "Reprint receipt" : "Print receipt"}
                </button>
              )}
              {!o.deletedAt && <Link
                className="secondary"
                target="_blank"
                to={"/track/" + o.trackingToken}
              >
                Public tracking
                <ArrowUpRight size={16} />
              </Link>}
              {admin && !o.deletedAt && <button className="secondary" disabled={busy} onClick={() => setEditing(true)}><Edit3 size={17} /> Edit transaction</button>}
              {admin && !o.deletedAt && <button className="danger" disabled={busy} onClick={() => setConfirmDelete((v) => !v)}><Trash2 size={17} /> Delete transaction</button>}
              {admin &&
                o.status === "RECEIVED" &&
                o.paymentStatus === "UNPAID" && (
                  <button className="danger" onClick={() => setCancel(!cancel)}>
                    Cancel order
                  </button>
                )}
            </div>
            {confirmDelete && (
              <div className="action-panel">
                <h3>Move transaction to Deleted?</h3>
                <p className="muted">This hides it from active transactions and reports. Its history is retained.</p>
                <div className="actions">
                  <button className="secondary" onClick={() => setConfirmDelete(false)}>Keep transaction</button>
                  <button className="danger" disabled={busy} onClick={() => action(async () => { await api("/orders/" + id, { method: "DELETE" }); notify("Transaction moved to Deleted"); }).then(onClose)}>Confirm delete</button>
                </div>
              </div>
            )}
            {cancel && (
              <div className="action-panel">
                <Field
                  label="Cancellation reason"
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                />
                <button
                  className="danger"
                  disabled={busy || reason.trim().length < 3}
                  onClick={() =>
                    action(async () => {
                      await post("/orders/" + id + "/status", {
                        status: "CANCELLED",
                        reason,
                      });
                      setCancel(false);
                    })
                  }
                >
                  Confirm cancellation
                </button>
              </div>
            )}
            {o.cancellationReason && (
              <p>Cancellation: {o.cancellationReason}</p>
            )}
            <div className="detail-bottom">
              <section>
                <h3>Status history</h3>
                {o.statusHistory?.map((h) => (
                  <div className="history-item" key={h.id}>
                    <Badge value={h.newStatus} />
                    <span>
                      {h.user.name}
                      <small>{h.user.email}</small>
                      <small>{date(h.createdAt)}</small>
                      {h.washingMachine && <small>Machine: {h.washingMachine}</small>}
                    </span>
                  </div>
                ))}
              </section>
              <section>
                <h3>Transaction history</h3>
                {o.transactionHistory?.length ? o.transactionHistory.filter((h) => h.action !== "ORDER_VIEWED").map((h) => (
                  <div className="history-item" key={h.id}>
                    <span>
                      <strong>{label(h.action)}</strong>
                      <small>{h.user?.name || "System"} · {date(h.createdAt)}</small>
                      {h.metadata && <details><summary>View details</summary><pre className="history-json">{JSON.stringify(h.metadata, null, 2)}</pre></details>}
                    </span>
                  </div>
                )) : <p className="muted">No edits or transaction actions recorded yet.</p>}
              </section>
              <section>
                <h3>Customer notifications</h3>
                {o.notifications?.length ? (
                  o.notifications.map((n) => (
                    <div className="notification" key={n.id}>
                      <span className="small muted">
                        {n.state} · {date(n.createdAt)}
                      </span>
                      <p>{n.message}</p>
                      {n.state === "PENDING" && (
                        <small className="muted">
                          Stored, awaiting SMS delivery.
                        </small>
                      )}
                    </div>
                  ))
                ) : (
                  <p className="muted">
                    Messages are generated at Drying, Folding, and Ready.
                  </p>
                )}
              </section>
            </div>
          </>
        )
      )}
      {editing && o && <TransactionEditor order={o} onClose={() => setEditing(false)} onSaved={() => { setEditing(false); setRev((v) => v + 1); onChanged(); notify("Transaction updated"); }} />}
      <PaymentDialog
        open={paymentOpen}
        onClose={() => { if (!busy) { setPaymentOpen(false); setPaymentEditing(false); } }}
        total={o?.total || 0}
        method={method}
        setMethod={setMethod}
        reference={reference}
        setReference={setReference}
        provider={provider}
        setProvider={setProvider}
        receiptDataUrl={paymentReceiptDataUrl}
        setReceiptDataUrl={setPaymentReceiptDataUrl}
        allowUnpaid={false}
        isCorrection={paymentEditing}
        showPaymentDateEditor={admin}
        paidAtLocal={paidAtLocal}
        setPaidAtLocal={setPaidAtLocal}
        earliestPaymentDate={o?.createdAt ? shopPaymentDateTime(o.createdAt).slice(0,10) : undefined}
        busy={busy}
        title={paymentEditing ? "Correct payment details" : "Settle unpaid order"}
        onConfirm={() =>
          action(async () => {
            const payload = paymentPayload(method, reference, paymentReceiptDataUrl, provider);
            if (admin && paidAtLocal && (!paymentEditing ||
              paidAtLocal !== shopPaymentDateTime(o.payment?.createdAt))) {
              payload.paidAtLocal = paidAtLocal;
            }
            if (paymentEditing) {
              await put("/orders/" + id + "/payment", payload);
              notify("Payment details updated; the correction is in transaction history.");
            } else {
              await post("/orders/" + id + "/payment", payload);
              notify("Payment received");
            }
            setPaymentOpen(false);
            setPaymentEditing(false);
            setReference("");
            setProvider("MAYA");
            setPaymentReceiptDataUrl("");
            setPaidAtLocal("");
            setMethod("CASH");
          })
        }
      />
      {receipt && <PosReceiptPrint data={receipt} onClose={() => setReceipt(null)} />}
    </Modal>
  );
}
function localDateTime(value) {
  if (!value) return "";
  const dateValue = new Date(value);
  return new Date(dateValue.getTime() - dateValue.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}
function TransactionEditor({ order, onClose, onSaved }) {
  const { data: services, error: servicesError } = useData("/services");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const canEditLines = order.status === "RECEIVED" && order.paymentStatus === "UNPAID";
  const canEditSpeed = order.status !== "CANCELLED";
  const [form, setForm] = useState(() => ({
    customerName: order.customerName || "",
    customerPhone: order.customerPhone || "",
    customerRoomUnit: order.customerRoomUnit || "",
    washingMachine: order.washingMachine || "",
    estimatedFrom: localDateTime(order.estimatedFrom),
    estimatedTo: localDateTime(order.estimatedTo),
    items: order.items.map((i) => ({
      serviceId: i.serviceId,
      actualQuantity: String(i.actualQuantity),
      express: i.express,
    })),
  }));
  const setField = (name, value) => setForm((old) => ({ ...old, [name]: value }));
  const setLine = (index, name, value) => setForm((old) => ({
    ...old,
    items: old.items.map((item, i) => i === index ? { ...item, [name]: value } : item),
  }));
  async function save(event) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await put("/orders/" + order.id, {
        ...form,
        customerRoomUnit: form.customerRoomUnit.trim() || null,
        washingMachine: form.washingMachine.trim() || null,
        estimatedFrom: form.estimatedFrom ? new Date(form.estimatedFrom).toISOString() : null,
        estimatedTo: form.estimatedTo ? new Date(form.estimatedTo).toISOString() : null,
        items: form.items.map((i) => ({ ...i, actualQuantity: String(i.actualQuantity) })),
      });
      onSaved();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal title={"Edit transaction · " + order.orderNumber} onClose={onClose} wide>
      <form onSubmit={save}>
        <ErrorBox message={error || servicesError} />
        <div className="form-grid">
          <Field label="Customer name" value={form.customerName} onChange={(e) => setField("customerName", e.target.value)} required maxLength={160} />
          <Field label="Phone number" value={form.customerPhone} onChange={(e) => setField("customerPhone", e.target.value)} maxLength={20} />
          <Field label="Room / Unit" value={form.customerRoomUnit} onChange={(e) => setField("customerRoomUnit", e.target.value)} maxLength={80} />
          <Field label="Washing machine" value={form.washingMachine} onChange={(e) => setField("washingMachine", e.target.value)} maxLength={80} />
          <Field label="Estimated pickup from" type="datetime-local" value={form.estimatedFrom} onChange={(e) => setField("estimatedFrom", e.target.value)} />
          <Field label="Estimated pickup to" type="datetime-local" value={form.estimatedTo} onChange={(e) => setField("estimatedTo", e.target.value)} />
        </div>
        <div className="section-title"><h3>Services, quantities and speed</h3><span className="muted small">{canEditLines ? "Editable before processing/payment" : "Speed corrections are available after processing/payment"}</span></div>
        {canEditLines
          ? <p className="muted small">Changing a load's speed recalculates its service price when you save.</p>
          : <p className="muted small">Service and quantity changes are locked. You can correct the speed of each active load without changing its recorded price, paid total, or inventory history.</p>}
        {form.items.map((item, index) => (
          <div className="edit-line" key={index}>
            <label className="field"><span>Load {index + 1} · Service</span><select disabled={!canEditLines} value={item.serviceId} onChange={(e) => setLine(index, "serviceId", e.target.value)}>{(services || []).map((service) => <option key={service.id} value={service.id}>{service.name}</option>)}</select></label>
            <Field label="Quantity" type="number" min="0.001" step="0.001" value={item.actualQuantity} disabled={!canEditLines} onChange={(e) => setLine(index, "actualQuantity", e.target.value)} required />
            <label className="field"><span>Speed</span><select disabled={!canEditSpeed} value={item.express ? "EXPRESS" : "REGULAR"} onChange={(e) => setLine(index, "express", e.target.value === "EXPRESS")}><option value="REGULAR">Regular</option><option value="EXPRESS">Express</option></select></label>
            {canEditLines && <button type="button" className="icon" aria-label={"Remove load " + (index + 1)} disabled={form.items.length <= 1} onClick={() => setForm((old) => ({ ...old, items: old.items.filter((_, i) => i !== index) }))}><Trash2 size={17} /></button>}
            {canEditLines && <button type="button" className="secondary" disabled={form.items.length >= 30} onClick={() => setForm((old) => ({ ...old, items: [...old.items, { serviceId: item.serviceId, actualQuantity: "1", express: item.express }] }))}><Plus size={16} /> Another load</button>}
          </div>
        ))}
        {canEditLines && <button type="button" className="secondary" disabled={!services?.length || form.items.length >= 30} onClick={() => setForm((old) => ({ ...old, items: [...old.items, { serviceId: services[0].id, actualQuantity: "1", express: false }] }))}><Plus size={16} /> Add load</button>}
        <div className="actions"><button type="button" className="secondary" onClick={onClose}>Cancel</button><SaveButton busy={busy}>Save transaction</SaveButton></div>
      </form>
    </Modal>
  );
}

export function Customers() {
  const [q, setQ] = useState(""),
    [page, setPage] = useState(1),
    [rev, setRev] = useState(0),
    [create, setCreate] = useState(false),
    [editing, setEditing] = useState(null),
    [selected, setSelected] = useState(null);
  const { data, error, loading } = useData(
    "/customers?q=" + encodeURIComponent(q) + "&page=" + page,
    rev,
  );
  useEffect(() => setPage(1), [q]);
  const refreshCustomers = () => setRev((v) => v + 1);
  return (
    <>
      <PageHead title="Customers">
        <button className="primary" onClick={() => setCreate(true)}>
          <Plus size={18} /> New customer
        </button>
      </PageHead>
      <section className="panel">
        <SearchBox value={q} onChange={setQ} placeholder="Search name, phone, room, or unit" />
        <ErrorBox message={error} />
        {loading ? (
          <Loading />
        ) : data?.rows.length ? (
          <>
            <Table headers={["Customer", "Phone", "Room / Unit", "Orders", "Registered", ""]}>
              {data.rows.map((c) => (
                <tr key={c.id}>
                  <td><strong>{customerDisplayName(c)}</strong></td>
                  <td>{c.phone}</td>
                  <td>{c.roomUnit || "—"}</td>
                  <td>{c._count.orders}</td>
                  <td>{date(c.createdAt)}</td>
                  <td className="actions">
                    <button className="secondary" onClick={() => setEditing(c)}>Edit</button>
                    <button className="secondary" onClick={() => setSelected(c)}>
                      Order history <ArrowRight size={16} />
                    </button>
                  </td>
                </tr>
              ))}
            </Table>
            <Pager page={page} total={data.total} onChange={setPage} />
          </>
        ) : (
          <Empty>No customers found.</Empty>
        )}
      </section>
      {create && (
        <CustomerForm onClose={() => setCreate(false)} onSaved={() => {
          setCreate(false);
          refreshCustomers();
        }} />
      )}
      {editing && (
        <CustomerForm customer={editing} onClose={() => setEditing(null)} onSaved={(updated) => {
          setEditing(null);
          if (selected?.id === updated.id) setSelected(updated);
          refreshCustomers();
        }} />
      )}
      {selected && (
        <Modal title={selected.name + " · Order history"} onClose={() => setSelected(null)} wide>
          <OrderList customerId={selected.id} />
        </Modal>
      )}
    </>
  );
}
export function Tracking() {
  const { token } = useParams(),
    [rev, setRev] = useState(0);
  const { data: o, error, loading } = useData("/track/" + token, rev);
  useEffect(() => {
    const id = setInterval(() => setRev((v) => v + 1), 60000);
    return () => clearInterval(id);
  }, []);
  if (o?.timezone) window.businessZone = o.timezone;
  return (
    <div className="tracking">
      <div className="tracking-card">
        <span className="brand-mark brand-mark-tracking">
          <img src={OFFICIAL_LOGO} alt="Laundry POS logo" />
        </span>
        <p className="eyebrow">LAUNDRY TRACKING</p>
        <ErrorBox message={error} />
        {loading && !o ? (
          <Loading />
        ) : (
          o && (
            <>
              <h1>{o.businessName}</h1>
              <p className="muted">{o.orderNumber}</p>
              <div className="tracking-status">
                <Badge value={o.status} />
                <h2>
                  {o.status === "READY"
                    ? "Fresh, folded & ready."
                    : o.status === "CLAIMED"
                      ? "Your laundry has been claimed."
                      : o.status === "CANCELLED"
                        ? "This order was cancelled."
                        : "Your laundry is in good hands."}
                </h2>
              </div>
              <div className="workflow">
                {stages.map((s, i) => (
                  <div
                    className={stages.indexOf(o.status) >= i ? "done" : ""}
                    key={s}
                  >
                    <span>{i + 1}</span>
                    <small>{label(s)}</small>
                  </div>
                ))}
              </div>
              <p>
                Received
                <br />
                <strong>{date(o.createdAt)}</strong>
              </p>
              {!["CANCELLED", "CLAIMED"].includes(o.status) && (
                <p>
                  Approximate pickup
                  <br />
                  <strong>
                    {date(o.estimatedFrom)} – {date(o.estimatedTo)}
                  </strong>
                </p>
              )}
              <p className="muted small">
                {o.status === "READY"
                  ? "Please bring your order receipt when collecting."
                  : "Pickup times are estimates and may change. The current status is the best guide."}
              </p>
              <button
                className="secondary"
                onClick={() => setRev((v) => v + 1)}
              >
                <RefreshCw size={17} /> Refresh status
              </button>
            </>
          )
        )}
      </div>
    </div>
  );
}
