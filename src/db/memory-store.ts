import type {
  EventRecord,
  ExperimentRecord,
  InvoiceQuery,
  InvoiceRecord,
  NewInvoice,
  PaymentPause,
  PendingSettlement,
  RunRecord,
  SettledPayment,
  Store,
} from "./types.js";

export function createJsMemoryStore(): Store {
  const runs = new Map<string, RunRecord>();
  const events: EventRecord[] = [];
  const invoices = new Map<string, InvoiceRecord>();
  const reports = new Map<string, string>();
  const experiments: ExperimentRecord[] = [];
  const pending = new Map<string, PendingSettlement>();
  const settled = new Map<string, SettledPayment>();
  let pause: PaymentPause = { paused: false, reason: null, trippedAt: null, clearedAt: null };
  let nextEventId = 1;

  function copyRun(run: RunRecord): RunRecord {
    return { ...run, acceptedNetworks: [...run.acceptedNetworks] };
  }

  function copyInvoice(invoice: InvoiceRecord): InvoiceRecord {
    return { ...invoice, caveats: [...invoice.caveats] };
  }

  return {
    async createRun(run: RunRecord): Promise<void> {
      runs.set(run.id, copyRun(run));
    },

    async getRun(id: string): Promise<RunRecord | null> {
      const run = runs.get(id);
      return run ? copyRun(run) : null;
    },

    async finishRun(id: string, finishedAt: string): Promise<void> {
      const run = runs.get(id);
      if (run) run.finishedAt = finishedAt;
    },

    async appendEvent(event: Omit<EventRecord, "id">): Promise<void> {
      events.push({ ...event, id: nextEventId, payload: { ...event.payload } });
      nextEventId += 1;
    },

    async listEvents(runId: string): Promise<EventRecord[]> {
      return events
        .filter((event) => event.runId === runId)
        .map((event) => ({ ...event, payload: { ...event.payload } }));
    },

    async insertInvoice(invoice: NewInvoice): Promise<void> {
      invoices.set(invoice.paymentHash, copyInvoice({ ...invoice, state: invoice.state, settledAt: invoice.settledAt }));
    },

    async getInvoice(paymentHash: string): Promise<InvoiceRecord | null> {
      const invoice = invoices.get(paymentHash);
      return invoice ? copyInvoice(invoice) : null;
    },

    async findLatestInvoice(query: InvoiceQuery): Promise<InvoiceRecord | null> {
      const filters = Object.entries(query).filter((entry) => entry[1] !== undefined);
      if (filters.length === 0) return null;
      const matches = [...invoices.values()].filter((invoice) =>
        filters.every(([key, value]) => invoice[key as keyof InvoiceRecord] === value),
      );
      matches.sort((left, right) => (left.createdAt < right.createdAt ? 1 : left.createdAt > right.createdAt ? -1 : 0));
      const found = matches[0];
      return found ? copyInvoice(found) : null;
    },

    async markSettled(paymentHash: string, settledAt: string, preimage?: string): Promise<void> {
      const invoice = invoices.get(paymentHash);
      if (!invoice) return;
      invoice.state = "settled";
      invoice.settledAt = settledAt;
      if (preimage) invoice.preimage = preimage;
    },

    async decrementUse(paymentHash: string): Promise<boolean> {
      const invoice = invoices.get(paymentHash);
      if (!invoice || invoice.usesRemaining <= 0) return false;
      invoice.usesRemaining -= 1;
      return true;
    },

    async saveReport(runId: string, body: string, _createdAt: string): Promise<void> {
      if (!reports.has(runId)) reports.set(runId, body);
    },

    async recordExperiment(row: ExperimentRecord): Promise<void> {
      experiments.push({ ...row });
    },

    async listExperiments(): Promise<ExperimentRecord[]> {
      return experiments.map((row) => ({ ...row }));
    },

    async getReport(runId: string): Promise<string | null> {
      return reports.get(runId) ?? null;
    },

    async recordTrafficDay(): Promise<void> {
      // Process memory does not keep a daily rollup across restarts.
    },

    async listTrafficDays(): Promise<Array<{ day: string; trafficClass: string; pathGroup: string; uaToken: string; count: number }>> {
      return [];
    },

    trafficPersisted(): boolean {
      return false;
    },

    async recordFunnelDay(): Promise<void> {},

    async listFunnelDays(): Promise<Array<{ day: string; bucket: string; metric: string; count: number; amount: number }>> {
      return [];
    },

    async recordPayerDay(): Promise<void> {},

    async listPayerDays(): Promise<Array<{ day: string; payerId: string; bucket: string }>> {
      return [];
    },

    async getPaymentPause(): Promise<PaymentPause> {
      return { ...pause };
    },

    async tripPaymentPause(reason: string, trippedAt: string): Promise<void> {
      pause = { paused: true, reason, trippedAt, clearedAt: null };
    },

    async clearPaymentPause(clearedAt: string): Promise<void> {
      pause = { paused: false, reason: null, trippedAt: pause.trippedAt, clearedAt };
    },

    async getPendingSettlement(nonce: string): Promise<PendingSettlement | null> {
      const row = pending.get(nonce);
      return row ? { ...row } : null;
    },

    async savePendingSettlement(row: PendingSettlement): Promise<void> {
      pending.set(row.nonce, { ...row });
    },

    async markPendingDelivered(nonce: string): Promise<void> {
      const row = pending.get(nonce);
      if (row) pending.set(nonce, { ...row, delivered: true });
    },

    async getSettledPayment(nonce: string): Promise<SettledPayment | null> {
      const row = settled.get(nonce);
      return row ? { ...row } : null;
    },

    async recordSettledPayment(row: SettledPayment): Promise<"inserted" | "duplicate"> {
      if (settled.has(row.nonce)) return "duplicate";
      settled.set(row.nonce, { ...row });
      return "inserted";
    },

    async markSettledDelivered(nonce: string): Promise<void> {
      const row = settled.get(nonce);
      if (row) settled.set(nonce, { ...row, delivered: true });
    },

    async countSettledPayments(filter: { day?: string; month?: string; payer?: string }): Promise<number> {
      return [...settled.values()].filter((row) => {
        if (filter.day && row.day !== filter.day) return false;
        if (filter.month && row.month !== filter.month) return false;
        if (filter.payer && (row.payer ?? "").toLowerCase() !== filter.payer.toLowerCase()) return false;
        return true;
      }).length;
    },

    async close(): Promise<void> {
      runs.clear();
      events.length = 0;
      invoices.clear();
      reports.clear();
      experiments.length = 0;
      pending.clear();
      settled.clear();
    },
  };
}
