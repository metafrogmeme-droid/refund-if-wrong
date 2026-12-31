import {
  type Fetch,
  type Receipt,
  type ReferenceJson,
  type StatusJson,
  fetchReference,
  fetchStatus,
  requestQuote,
  submitPayment,
} from './api.ts';
import { ATTESTATION_TEXT } from './notice.ts';
import { DEFAULT_STOCK, STOCK_SYMBOLS, type StockSymbol, isStockSymbol } from './stocks.ts';
import { type Requirements, checkRequirements, paymentHeader, walletTypedData } from './wire.ts';

/** The buyer's injected wallet (EIP-1193). The page never holds a key: the wallet signs, on the buyer's click. */
export interface Eip1193 {
  request: (args: { method: string; params?: unknown[] }) => Promise<unknown>;
}

export interface State {
  step: 'start' | 'connected' | 'quoted' | 'paid' | 'blocked';
  busy: boolean;
  attested: boolean;
  account: string | null;
  chainId: number | null;
  /** The stock the call is tagged with (the stock picker, 12 Dec 2026). It picks the reference data shown beside it. */
  stock: StockSymbol;
  requirements: Requirements | null;
  /** Reasons not to sign these requirements; the page does not sign while there are any. */
  problems: string[] | null;
  receipt: Receipt | null;
  status: StatusJson | null;
  error: string | null;
  lookup: { callId: string; status: StatusJson | null; error: string | null } | null;
  /** R2: reference data from Base mainnet (read-only), shown beside each call; null when the server has none. */
  reference: ReferenceJson | null;
  /**
   * Recording mode (28 Dec 2026, for the public video): the server marked the page (RECORDING=on), so no screen shows a
   * stock symbol. The call is tagged with the default stock, which cannot be changed.
   */
  recording: boolean;
}

export function initialState(): State {
  return {
    step: 'start',
    busy: false,
    attested: false,
    account: null,
    chainId: null,
    stock: DEFAULT_STOCK,
    requirements: null,
    problems: null,
    receipt: null,
    status: null,
    error: null,
    lookup: null,
    reference: null,
    recording: false,
  };
}

export interface FlowDeps {
  fetch: Fetch;
  wallet: Eip1193 | null;
  onChange: (state: State) => void;
  /** Recording mode: the page's mark from the server (main.ts reads it). Default off. */
  recording?: boolean;
}

const CALL_ID = /^0x[0-9a-fA-F]{64}$/;

/** Whatever the server's reason (no key configured, paused, at a limit), the buyer gets the same plain sentence. */
const NOT_TAKING_PAYMENTS = 'This server is not taking payments right now.';

/**
 * The buy flow: connect a wallet, attest, get a quote (402), let the wallet sign the EIP-3009 authorization, pay
 * through the server (which relays it to the escrow), then follow the call's status.
 */
export function createFlow(deps: FlowDeps) {
  let state: State = { ...initialState(), recording: deps.recording === true };
  const set = (patch: Partial<State>) => {
    state = { ...state, ...patch };
    deps.onChange(state);
  };
  const busy = async (work: () => Promise<void>) => {
    set({ busy: true, error: null });
    try {
      await work();
    } finally {
      set({ busy: false });
    }
  };

  return {
    get state(): State {
      return state;
    },

    setAttested(attested: boolean) {
      set({ attested });
    },

    /** Picks the stock the call is tagged with; only before a quote is asked for, and only one on the list. */
    setStock(stock: string) {
      if (state.recording || (state.step !== 'start' && state.step !== 'connected')) return;
      if (!isStockSymbol(stock)) {
        set({ error: `Unknown stock: pick one of ${STOCK_SYMBOLS.join(', ')}.` });
        return;
      }
      set({ stock });
    },

    async connect() {
      const wallet = deps.wallet;
      if (wallet === null) {
        set({ error: 'No wallet found: enable an EIP-1193 wallet (for example a browser extension) on Base Sepolia.' });
        return;
      }
      await busy(async () => {
        try {
          const accounts = await wallet.request({ method: 'eth_requestAccounts' });
          const chainHex = await wallet.request({ method: 'eth_chainId' });
          const account = Array.isArray(accounts) && typeof accounts[0] === 'string' ? accounts[0].toLowerCase() : null;
          if (account === null || typeof chainHex !== 'string') throw new Error('no account');
          set({ step: 'connected', account, chainId: Number.parseInt(chainHex, 16) });
        } catch {
          set({ error: 'The wallet did not connect.' });
        }
      });
    },

    async quote() {
      if (!state.attested) {
        set({ error: `Tick "${ATTESTATION_TEXT}" first.` });
        return;
      }
      const account = state.account;
      const chainId = state.chainId;
      if (account === null || chainId === null) {
        set({ error: 'Connect a wallet first.' });
        return;
      }
      await busy(async () => {
        const outcome = await requestQuote(deps.fetch, account, state.stock);
        switch (outcome.kind) {
          case 'quote':
            set({
              step: 'quoted',
              requirements: outcome.requirements,
              problems: checkRequirements(outcome.requirements, account, chainId, state.stock),
            });
            return;
          case 'blocked':
            set({ step: 'blocked' });
            return;
          case 'attestation_required':
            set({ error: `The server needs the attestation "${ATTESTATION_TEXT}".` });
            return;
          case 'disabled':
            set({ error: NOT_TAKING_PAYMENTS });
            return;
          case 'error':
            set({ error: `Could not get a quote: ${outcome.message}` });
        }
      });
    },

    async pay() {
      const { requirements, account } = state;
      const wallet = deps.wallet;
      if (requirements === null || account === null || wallet === null) return;
      if (state.problems !== null && state.problems.length > 0) {
        set({ error: `Not signing: ${state.problems.join('; ')}.` });
        return;
      }
      await busy(async () => {
        let signature: unknown;
        try {
          signature = await wallet.request({
            method: 'eth_signTypedData_v4',
            params: [account, walletTypedData(requirements)],
          });
        } catch {
          signature = null;
        }
        if (typeof signature !== 'string') {
          set({ error: 'The wallet did not sign. Nothing was paid.' });
          return;
        }
        const outcome = await submitPayment(deps.fetch, paymentHeader(requirements, signature));
        switch (outcome.kind) {
          case 'paid':
            set({ step: 'paid', receipt: outcome.receipt, status: null });
            return;
          case 'invalid':
            set({ error: `The server refused the payment (${outcome.reason}). Nothing was paid.` });
            return;
          case 'already_paid':
            set({ error: `This call is already paid: ${outcome.callId}.` });
            return;
          case 'blocked':
            set({ step: 'blocked' });
            return;
          case 'attestation_required':
            set({ error: `The server needs the attestation "${ATTESTATION_TEXT}".` });
            return;
          case 'disabled':
            set({ error: `${NOT_TAKING_PAYMENTS} Nothing was paid.` });
            return;
          case 'error':
            set({
              error: `The payment was not confirmed (${outcome.message}). Check the call's status before trying again.`,
            });
        }
      });
    },

    async refresh() {
      const receipt = state.receipt;
      if (receipt === null) return;
      await busy(async () => {
        const outcome = await fetchStatus(deps.fetch, receipt.callId);
        if (outcome.kind === 'status') set({ status: outcome.status });
        else if (outcome.kind === 'blocked') set({ step: 'blocked' });
        else set({ error: outcome.kind === 'not_found' ? 'The call is not on-chain yet.' : outcome.message });
      });
    },

    async lookup(callId: string) {
      const id = callId.trim();
      if (!CALL_ID.test(id)) {
        set({ lookup: { callId: id, status: null, error: 'Enter a call id (0x followed by 64 hex digits).' } });
        return;
      }
      await busy(async () => {
        const outcome = await fetchStatus(deps.fetch, id);
        if (outcome.kind === 'status') set({ lookup: { callId: id, status: outcome.status, error: null } });
        else if (outcome.kind === 'blocked') set({ step: 'blocked' });
        else {
          const error = outcome.kind === 'not_found' ? 'No call with this id.' : outcome.message;
          set({ lookup: { callId: id, status: null, error } });
        }
      });
    },

    /**
     * R2: loads the reference data, apart from the buy flow (the page is never busy for it, and its failures are not
     * the buy flow's errors). If it cannot be read, the last snapshot stays on screen, marked stale.
     */
    async loadReference() {
      const outcome = await fetchReference(deps.fetch);
      const last = state.reference;
      switch (outcome.kind) {
        case 'reference':
          set({ reference: outcome.reference });
          return;
        case 'none':
          set({ reference: null });
          return;
        case 'blocked':
          set({ step: 'blocked' });
          return;
        case 'error':
          if (last !== null && last.state !== 'unavailable') {
            set({ reference: { ...last, state: 'stale', entries: last.entries.map((e) => ({ ...e, stale: true })) } });
          }
      }
    },
  };
}

export type Flow = ReturnType<typeof createFlow>;
