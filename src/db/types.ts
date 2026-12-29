export type InvoiceState = "pending" | "settled";

export type RunRecord = {
  id: string;
  createdAt: string;
  spendLimitMsat: number;
  acceptedNetworks: string[];
  label: string | null;
  finishedAt: string | null;
};

export type EventRecord = {
  id: number;
  runId: string;
  scenario: string;
  type: string;
  payload: Record<string, unknown>;
  createdAt: string;
};

export type InvoiceRecord = {
  paymentHash: string;
  preimage: string;
  runId: string | null;
  scenario: string | null;
  step: string;
  service: string;
  amountMsat: number;
  network: string;
  currency: string;
  invoice: string;
  macaroon: string;
  caveats: string[];
  requestHash: string | null;
  expiresAt: string;
  state: InvoiceState;
  settledAt: string | null;
  usesRemaining: number;
  createdAt: string;
};

export type NewInvoice = Omit<InvoiceRecord, "settledAt" | "state"> & {
  state: InvoiceState;
  settledAt: string | null;
};

export type InvoiceQuery = {
  runId?: string;
  scenario?: string;
  step?: string;
  service?: string;
  requestHash?: string;
  state?: InvoiceState;
};

export type ExperimentActor = "external" | "internal" | "test";

export type ExperimentRecord = {
  id: string;
  createdAt: string;
  experiment: string;
  amountMsat: number;
  simulated: boolean;
  actor: ExperimentActor;
  source: string | null;
  requestHash: string | null;
  paymentHash: string | null;
  cached: boolean;
};

export interface Store {
  createRun(run: RunRecord): Promise<void>;
  getRun(id: string): Promise<RunRecord | null>;
  finishRun(id: string, finishedAt: string): Promise<void>;
  appendEvent(event: Omit<EventRecord, "id">): Promise<void>;
  listEvents(runId: string): Promise<EventRecord[]>;
  insertInvoice(invoice: NewInvoice): Promise<void>;
  getInvoice(paymentHash: string): Promise<InvoiceRecord | null>;
  findLatestInvoice(query: InvoiceQuery): Promise<InvoiceRecord | null>;
  markSettled(paymentHash: string, settledAt: string, preimage?: string): Promise<void>;
  decrementUse(paymentHash: string): Promise<boolean>;
  saveReport(runId: string, body: string, createdAt: string): Promise<void>;
  recordExperiment(row: ExperimentRecord): Promise<void>;
  listExperiments(): Promise<ExperimentRecord[]>;
  getReport(runId: string): Promise<string | null>;
  recordTrafficDay(row: { day: string; trafficClass: string; pathGroup: string; uaToken: string }): Promise<void>;
  listTrafficDays(): Promise<Array<{ day: string; trafficClass: string; pathGroup: string; uaToken: string; count: number }>>;
  trafficPersisted(): boolean;
  recordFunnelDay(row: { day: string; bucket: string; metric: string; count: number; amount: number }): Promise<void>;
  listFunnelDays(): Promise<Array<{ day: string; bucket: string; metric: string; count: number; amount: number }>>;
  recordPayerDay(row: { day: string; payerId: string; bucket: string }): Promise<void>;
  listPayerDays(): Promise<Array<{ day: string; payerId: string; bucket: string }>>;
  close(): Promise<void>;
}
