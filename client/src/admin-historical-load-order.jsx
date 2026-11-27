import React, { useState } from "react";
import { ArrowRight, Plus, Shirt, Trash2, Waves, Wind } from "lucide-react";
import Decimal from "decimal.js";
import { post } from "./api";
import { CustomerForm } from "./operations";
import { customerDisplayName } from "./customer-display";
import { useApp } from "./context";
import {
  Empty,
  ErrorBox,
  Field,
  Loading,
  Modal,
  PageHead,
  SearchBox,
  cash,
  useData,
} from "./ui";
import { calculateLoadPricing, servicePlanText } from "./load-pricing";
import { AddonsPicker } from "./addons-picker";
import { PaymentMethodPicker, PaymentDateEditor, paymentPayload, validPaymentSelection, isDeferredPayment } from "./payment-flow";
import { shopPaymentDateTime } from "./payment-date";

const businessToday = () => {
  const fields = new Intl.DateTimeFormat("en-CA", {
    timeZone: window.businessZone || "Asia/Manila",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const date = Object.fromEntries(fields.map(({type,value})=>[type,value]));
  return `${date.year}-${date.month}-${date.day}`;
};
const previousBusinessDay = () => {
  const [year,month,day] = businessToday().split("-").map(Number);
  return new Date(Date.UTC(year,month-1,day-1)).toISOString().slice(0,10);
};

const stages = ["RECEIVED", "WASHING", "DRYING", "FOLDING", "READY", "CLAIMED"];

export function AdminHistoricalOrder() {
  const { notify } = useApp();
  const { data: services, error: serviceError } = useData("/services");
  const { data: addonCatalog, error: addonError } = useData("/addons");
  const [q, setQ] = useState(""),
    [customer, setCustomer] = useState(null),
    [newCustomer, setNewCustomer] = useState(false),
    [lines, setLines] = useState([]),
    [addons, setAddons] = useState([]),
    [express, setExpress] = useState(false),
    [historicalDate, setHistoricalDate] = useState(previousBusinessDay()),
    [historicalTime, setHistoricalTime] = useState(() => shopPaymentDateTime().slice(11, 16)),
    [status, setStatus] = useState("CLAIMED"),
    [payment, setPayment] = useState("CASH"),
    [paidAtLocal, setPaidAtLocal] = useState(""),
    [reference, setReference] = useState(""),
    [provider, setProvider] = useState("MAYA"),
    [receiptDataUrl, setReceiptDataUrl] = useState(""),
    [washingMachine, setWashingMachine] = useState(""),
    [busy, setBusy] = useState(false),
    [scanBusy, setScanBusy] = useState(false),
    [error, setError] = useState(""),
    [saved, setSaved] = useState(null),
    [requestKey, setRequestKey] = useState(crypto.randomUUID());
  const { data: customers, error: customerError } = useData(
    "/customers?q=" + encodeURIComponent(q),
  );

  const priced = lines.map((line) => {
    const service = services?.find((item) => item.id === line.serviceId);
    return {
      ...line,
      service,
      pricing: calculateLoadPricing(service, line.actualQuantity, line.express),
    };
  });
  const total = priced.reduce(
    (sum, line) => sum.add(line.pricing.total),
    new Decimal(0),
  ).add(addons.reduce((sum,row)=>{
    const item=addonCatalog?.find(x=>x.id===row.inventoryItemId);
    return sum.add(new Decimal(item?.salePrice||0).mul(row.quantity||0));
  },new Decimal(0)));
  const claimedWithoutPayment = status === "CLAIMED" && isDeferredPayment(payment);
  const receivingInFuture = `${historicalDate}T${historicalTime}` > shopPaymentDateTime();

  // One service may have multiple independent loads; never merge them silently.
  function addService(service, selectedExpress = express) {
    setLines((current) =>
      current.length >= 30
        ? current
        : [...current, {
            localId: crypto.randomUUID(),
            serviceId: service.id,
            actualQuantity: "1",
            express: selectedExpress,
          }],
    );
  }

  function addAnotherLoad(line) {
    const service = services?.find((item) => item.id === line.serviceId);
    if (service) addService(service, line.express);
  }

  function updateLine(index, field, value) {
    setLines((current) =>
      current.map((line, i) => i === index ? { ...line, [field]: value } : line),
    );
  }

  return (
    <>
      <PageHead title="Manual add" eyebrow="ADMIN · HISTORICAL LOAD PRICING">
        <span className="muted">Add past transactions with separate, individually priced loads for each service.</span>
      </PageHead>
      <section className="panel" style={{ marginBottom: 16 }}>
        <strong>Past dates and today</strong>
        <p className="muted" style={{ marginBottom: 0 }}>
          Manual entries can use any past date or today's date (Philippine time).
          They use the same load pricing as the live POS and do not deduct live inventory.
        </p>
      </section>
      <ErrorBox message={error || serviceError || addonError || customerError} />

      <div className="pos-grid historical-pos-grid">
        <div className="pos-left">
          <section className="panel">
            <div className="section-title"><h2><span className="step">1</span> Historical record</h2></div>
            <Field label="Date and time received">
              <input
                type="datetime-local"
                value={historicalDate && historicalTime ? `${historicalDate}T${historicalTime}` : ""}
                max={shopPaymentDateTime()}
                required
                step="60"
                onChange={(e) => {
                  const [date = "", time = ""] = e.target.value.split("T");
                  setHistoricalDate(date);
                  setHistoricalTime(time.slice(0, 5));
                }}
              />
            </Field>
            {receivingInFuture && <ErrorBox message="Receiving date and time cannot be in the future." />}
            <Field label="Current / final stage">
              <select
                value={status}
                onChange={(e) => {
                  const next = e.target.value;
                  setStatus(next);
                  if (next === "CLAIMED" && payment === "UNPAID") setPayment("CASH");
                }}
              >
                {stages.map((stage) => <option key={stage} value={stage}>{stage.charAt(0) + stage.slice(1).toLowerCase()}</option>)}
              </select>
            </Field>
          </section>

          <section className="panel">
            <div className="section-title">
              <h2><span className="step">2</span> Customer</h2>
              <button className="text-button" onClick={() => setNewCustomer(true)}><Plus size={16} /> New customer</button>
            </div>
            {customer ? (
              <div className="selected-customer">
                <span className="avatar">{customer.name[0]}</span>
                <div><strong>{customerDisplayName(customer)}</strong><small>{customer.phone || "No phone number"}{!customer.roomUnit ? " · Room / unit not set" : ""}</small></div>
                <button className="secondary" onClick={() => setCustomer(null)}>Change</button>
              </div>
            ) : (
              <>
                <SearchBox value={q} onChange={setQ} placeholder="Search name, phone, room or unit" />
                <div className="customer-results">
                  {customers?.rows.slice(0, 5).map((item) => (
                    <button key={item.id} onClick={() => setCustomer(item)}>
                      <span><strong>{customerDisplayName(item)}</strong><small>{item.phone || "No phone number"}{!item.roomUnit ? " · Room / unit not set" : ""}</small></span><Plus size={17} />
                    </button>
                  ))}
                  {customers && !customers.rows.length && <Empty>No customers found. Register a new customer.</Empty>}
                </div>
              </>
            )}
          </section>

          <section className="panel">
            <div className="section-title">
              <h2><span className="step">3</span> Services</h2>
              <div className="segmented">
                <button className={!express ? "selected" : ""} onClick={() => setExpress(false)}>Regular</button>
                <button className={express ? "selected" : ""} onClick={() => setExpress(true)}><Wind size={15} /> Express</button>
              </div>
            </div>
            <div className="service-grid">
              {services?.map((service) => (
                <button className="service-card" key={service.id} disabled={lines.length >= 30} onClick={() => addService(service)}>
                  <span className={"service-icon " + (service.unit === "KG" ? "blue" : "amber")}>
                    {service.unit === "KG" ? <Waves /> : <Shirt />}
                  </span>
                  <strong>{service.name}</strong>
                  <span className="service-price">{express ? "Express" : "Regular"}</span>
                  <small className="muted">{servicePlanText(service, express)}</small>
                  <span className="card-plus"><Plus size={17} /></span>
                </button>
              ))}
            </div>
            {!services ? <Loading /> : !services.length && <Empty>No active services.</Empty>}
          </section>
        </div>

        <section className="panel order-summary historical-summary">
          <div className="section-title historical-summary-header">
            <div>
              <p className="eyebrow">CURRENT CHECKOUT · ORDER REVIEW</p>
              <h2>Historical transaction</h2>
              <p className="muted">Review your loads, optional products, and payment before saving.</p>
            </div>
            <span className="count">{lines.length} {lines.length === 1 ? "load" : "loads"}</span>
          </div>
          <div className="historical-summary-section">
            <h3 className="historical-section-label">Selected loads</h3>
            <div className="order-lines">
            {priced.length ? (
              priced.map((line, index) => (
                <div className="order-line" key={line.localId}>
                  <div className="line-top">
                    <strong>Load {index + 1} · {line.service?.name}</strong>
                    <button className="icon" aria-label="Remove service" onClick={() => setLines(lines.filter((_, i) => i !== index))}><Trash2 size={17} /></button>
                  </div>
                  <div className="line-inputs">
                    <Field label={"Actual " + (line.service?.unit === "KG" ? "kg" : (line.service?.unit?.toLowerCase() || "units"))}>
                      <input
                        type="number"
                        min={line.service?.unit === "KG" ? "0.001" : "1"}
                        step={line.service?.unit === "KG" ? "0.001" : "1"}
                        value={line.actualQuantity}
                        onChange={(e) => updateLine(index, "actualQuantity", e.target.value)}
                      />
                    </Field>
                    <Field label="Speed">
                      <select value={line.express ? "EXPRESS" : "REGULAR"} onChange={(e) => updateLine(index, "express", e.target.value === "EXPRESS")}>
                        <option value="REGULAR">Regular</option>
                        <option value="EXPRESS">Express</option>
                      </select>
                    </Field>
                  </div>
                  <div className="line-bottom">
                    <small>
                      {line.pricing.breakdown || "Enter an actual quantity"}
                      {line.pricing.billable.gt(0) && <> · Charged capacity {line.pricing.billable.toString()} {line.service?.unit?.toLowerCase()}</>}
                    </small>
                    <strong>{cash(line.pricing.total)}</strong>
                  </div>
                  <button type="button" className="secondary historical-add-load" disabled={lines.length >= 30} onClick={() => addAnotherLoad(line)}>
                    <Plus size={15} /> Add another load
                  </button>
                </div>
              ))
            ) : <Empty>Select services for the historical transaction.</Empty>}
            </div>
          </div>

          <AddonsPicker catalog={addonCatalog || []} value={addons} onChange={setAddons} historical/>

          <div className="historical-summary-machine">
            <Field label="Washing machine / machine number (optional)">
              <input
                value={washingMachine}
                onChange={(event) => setWashingMachine(event.target.value)}
                placeholder="e.g. Washer 1 · 12 kg"
                maxLength={80}
              />
            </Field>
          </div>
          <div className="total historical-summary-total">
            <span>Transaction total</span>
            <strong>{cash(total)}</strong>
          </div>
          <div className="water-payment-inline historical-payment-section">
            <div className="section-title">
              <div>
                <h3>Payment</h3>
                <span className="muted">Cash, GCash, Others, Pay Upon Pickup, or Pay Later</span>
              </div>
            </div>
            {status === "CLAIMED" && (
              <div className="historical-payment-guide">
                <div className="historical-payment-guide-copy">
                  <strong>Collect payment at pickup instead?</strong>
                  <p>
                    Switch this historical order to Ready to save it as unpaid.
                  </p>
                </div>
                <button
                  type="button"
                  className="secondary historical-payment-guide-action"
                  onClick={() => {
                    setStatus("READY");
                    setPayment("UNPAID");
                  }}
                >
                  <Plus size={16} /> Pay at Pickup · Mark Ready
                </button>
              </div>
            )}
            <PaymentMethodPicker
              method={payment}
              setMethod={setPayment}
              reference={reference}
              setReference={setReference}
              provider={provider}
              setProvider={setProvider}
              receiptDataUrl={receiptDataUrl}
              setReceiptDataUrl={setReceiptDataUrl}
              allowUnpaid={status !== "CLAIMED"}
              onScanChange={setScanBusy}
            />
            {!isDeferredPayment(payment) && (
              <PaymentDateEditor
                value={paidAtLocal}
                onChange={setPaidAtLocal}
                earliestDate={historicalDate}
                helpText="Enter the actual date and time the customer paid, even if payment was collected days after the laundry was received. Reports will use this payment date."
              />
            )}
            {isDeferredPayment(payment) && (
              <p className="small muted">No payment date is recorded yet. Use Order Details to record the actual collection. Pay Later can be claimed before payment.</p>
            )}
          </div>
          {claimedWithoutPayment && <ErrorBox message="Claimed historical transactions must be marked paid." />}

          <button
            className="primary full historical-save-button"
            disabled={busy || scanBusy || !historicalDate || !historicalTime || receivingInFuture || !customer || !lines.length || claimedWithoutPayment || priced.some((line) => line.pricing.total.lte(0)) || !validPaymentSelection(payment, reference, provider) ||
              (!isDeferredPayment(payment) && (!paidAtLocal || paidAtLocal > shopPaymentDateTime() ||
                paidAtLocal.slice(0,10) < historicalDate))}
            onClick={async () => {
              setBusy(true);
              setError("");
              try {
                const order = await post("/orders/historical", {
                  requestKey,
                  historicalDate,
                  historicalTime,
                  customerId: customer.id,
                  status,
                  washingMachine: washingMachine.trim() || undefined,
                  items: lines.map(({ serviceId, actualQuantity, express }) => ({ serviceId, actualQuantity, express })),
                  addons: addons.map(({inventoryItemId,quantity})=>({inventoryItemId,quantity})),
                  paymentArrangement: payment === "PAY_LATER" ? "PAY_LATER" : "PAY_ON_PICKUP",
                  ...(!isDeferredPayment(payment) ? {
                    payment: { ...paymentPayload(payment, reference, receiptDataUrl, provider), paidAtLocal },
                  } : {}),
                });
                setSaved(order);
                setLines([]);
                setAddons([]);
                setCustomer(null);
                setStatus("CLAIMED");
                setPayment("CASH");
                setPaidAtLocal("");
                setReference("");
                setProvider("MAYA");
                setReceiptDataUrl("");
                setWashingMachine("");
                setRequestKey(crypto.randomUUID());
                notify(`Historical transaction ${order.orderNumber} added`);
              } catch (err) {
                setError(err.message);
              } finally {
                setBusy(false);
              }
            }}
          >
            {busy ? "Saving historical transaction…" : "Add historical transaction"}<ArrowRight size={18} />
          </button>
        </section>
      </div>

      {newCustomer && (
        <CustomerForm onClose={() => setNewCustomer(false)} onSaved={(created) => { setCustomer(created); setNewCustomer(false); }} />
      )}
      {saved && (
        <Modal title="Historical transaction added" onClose={() => setSaved(null)}>
          <h2>{saved.orderNumber}</h2>
          <p>{saved.customerName}</p>
          <div className="total"><span>Total</span><strong>{cash(saved.total)}</strong></div>
          <p className="muted">Saved with receiving date {historicalDate} and time {historicalTime} (shop local time).</p>
          <button className="primary" onClick={() => setSaved(null)}>Close</button>
        </Modal>
      )}
    </>
  );
}
