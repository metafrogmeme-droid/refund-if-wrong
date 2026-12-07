import {
  type Account as CoreAccount,
  type CallPlaintext,
  type ChainAdapter,
  type ChainRef,
  type DepositAuth,
  type EscrowView,
  type Hex,
  type OracleRef,
  type Outcome,
  type Payee,
  type PriceRound,
  type SignedQuote,
  type TxRef,
  deriveCallId,
  payout,
  requireAddress,
  requireBytes32,
  requireDirection,
  scoreCall,
  targetTime,
} from '@riw/core';
import {
  type Account,
  type Chain,
  type PublicClient,
  type Transport,
  type WalletClient,
  erc20Abi,
  hashDomain,
  parseAbi,
  parseEventLogs,
} from 'viem';
import { aggregatorV3Abi, escrowAbi } from './abi.ts';
import { assertAllowedChain, caip2 } from './chains.ts';
import { type ContractEscrow, escrowViewFromContract, toContractTerms } from './convert.ts';
import { AdapterError, decodeRevert } from './errors.ts';
import { type FeedReader, type ProofResult, findRoundProof } from './proofs.ts';
import { type QuoteMessage, quoteTypedData, receiveAuthorizationTypedData, splitSignature } from './typedData.ts';

type ReadClient = PublicClient<Transport, Chain>;
type WriteClient = WalletClient<Transport, Chain, Account>;

export interface BaseAdapterOptions<chain extends Chain = Chain> {
  /** For reads. Its chain must be Base Sepolia (84532) or a local anvil (31337). */
  publicClient: PublicClient<Transport, chain>;
  /** For writes, with the sending account set. Leave it out for a read-only adapter. */
  walletClient?: WalletClient<Transport, chain, Account>;
  /** The deployed RefundIfWrongEscrow. */
  escrow: Hex;
}

/** What settling a call now would do, computed with the core's rules before anything is sent. */
export type SettlementPreview =
  | {
      status: 'ready';
      oracleRef: Extract<OracleRef, { kind: 'aggregatorV3' }>;
      entry: Extract<ProofResult, { status: 'ready' }>;
      exit: Extract<ProofResult, { status: 'ready' }>;
      outcome: Outcome;
      payee: Payee;
    }
  | { status: 'wait'; side: 'entry' | 'exit'; stallProofFrom: bigint }
  | { status: 'unprovable'; side: 'entry' | 'exit'; reason: Extract<ProofResult, { status: 'unprovable' }>['reason'] };

export interface DepositEvent {
  callId: Hex;
  buyer: Hex;
  quoteId: Hex;
  amount: bigint;
}

export interface Eip712Domain {
  name: string;
  version: string;
  chainId: number;
  verifyingContract: Hex;
}

/** The Base adapter: the core's `ChainAdapter`, plus the helpers the x402 server and the seller agent need. */
export interface BaseAdapter extends ChainAdapter {
  readonly chainIdNumber: number;
  readonly escrow: Hex;
  /** The call id the escrow will assign to this buyer and quote. */
  callIdOf(buyer: Hex, quoteId: Hex): Hex;
  /** Signs a quote with the wallet's account, which must be the escrow's QUOTE_SIGNER. */
  signQuote(quote: QuoteMessage): Promise<SignedQuote>;
  /** The EIP-712 payload the buyer signs to pay for `quote` (EIP-3009, nonce = call id). */
  receiveAuthorization(
    quote: Pick<QuoteMessage, 'buyer' | 'quoteId' | 'terms'>,
    validAfter: bigint,
    validBefore: bigint,
  ): Promise<ReturnType<typeof receiveAuthorizationTypedData>>;
  /** The test USDC's EIP-712 domain, checked against its DOMAIN_SEPARATOR. */
  usdcDomain(): Promise<Eip712Domain>;
  /** Approves the escrow to pull `amount` of test USDC from the wallet's account (for `deposit` with `approve`). */
  approve(amount: bigint): Promise<TxRef>;
  /** Finds both round proofs for a revealed call and previews the outcome. */
  previewSettlement(callId: Hex): Promise<SettlementPreview>;
  /**
   * The escrow's Deposited event in a transaction, read from its on-chain receipt. Null if the transaction failed or
   * emitted no Deposited event from this escrow. The x402 server issues a receipt only from this.
   */
  readDeposit(hash: Hex): Promise<DepositEvent | null>;
  feedReader(feed: Hex): FeedReader;
}

const MAX_UINT80 = (1n << 80n) - 1n;

const tokenExtrasAbi = parseAbi([
  'function DOMAIN_SEPARATOR() view returns (bytes32)',
  'function eip712Domain() view returns (bytes1 fields, string name, string version, uint256 chainId, address verifyingContract, bytes32 salt, uint256[] extensions)',
  'function name() view returns (string)',
  'function version() view returns (string)',
]);

function inputError(message: string): AdapterError {
  return new AdapterError('input', message);
}

function sameAddress(a: Hex, b: Hex): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

function toRound(r: readonly [bigint, bigint, bigint, bigint, bigint]): PriceRound {
  return { roundId: r[0], answer: r[1], updatedAt: r[3], answeredInRound: r[4] };
}

/**
 * Creates the Base Sepolia adapter. Refuses any chain other than Base Sepolia or a local anvil, and checks that the
 * RPC endpoint really serves that chain before the first read or write. Every write is simulated first, so a call the
 * escrow would reject fails with its decoded error and no transaction is sent.
 */
export function createBaseAdapter<chain extends Chain>(options: BaseAdapterOptions<chain>): BaseAdapter {
  // The generic only widens what callers may pass (e.g. Base Sepolia's OP-stack block types). Inside, the plain
  // client types are enough and keep viem's simulate-then-write types simple. Same objects at runtime.
  const publicClient = options.publicClient as unknown as ReadClient;
  const walletClient = options.walletClient as unknown as WriteClient | undefined;
  const escrow = requireAddress(options.escrow, 'escrow');
  const chainIdNumber = publicClient.chain.id;
  assertAllowedChain(chainIdNumber);
  if (walletClient !== undefined && walletClient.chain.id !== chainIdNumber) {
    throw new AdapterError('chain', 'the wallet client and the public client are on different chains');
  }
  const chainId: ChainRef = caip2(chainIdNumber);

  // A check that passed is kept. One that failed is not: the endpoint is asked again next time, so an RPC that was down
  // or timed out for one request does not refuse every later one.
  let chainCheck: Promise<void> | undefined;
  function verifyChain(): Promise<void> {
    chainCheck ??= (async () => {
      const reads = [publicClient.getChainId(), ...(walletClient ? [walletClient.getChainId()] : [])];
      for (const id of await Promise.all(reads)) {
        if (id !== chainIdNumber) {
          throw new AdapterError('chain', `the RPC endpoint serves chain ${id}, expected ${chainIdNumber}`);
        }
      }
    })().catch((error: unknown) => {
      chainCheck = undefined;
      throw error;
    });
    return chainCheck;
  }

  let sellerCache: Promise<Hex> | undefined;
  let usdcCache: Promise<Hex> | undefined;
  const seller = () =>
    (sellerCache ??= publicClient.readContract({ address: escrow, abi: escrowAbi, functionName: 'SELLER' }));
  const usdc = () =>
    (usdcCache ??= publicClient.readContract({ address: escrow, abi: escrowAbi, functionName: 'USDC' }));

  function wallet(): WriteClient {
    if (walletClient === undefined) throw new AdapterError('config', 'this adapter has no wallet client: read-only');
    return walletClient;
  }

  /** Simulates, sends, waits for the receipt and returns the transaction. */
  async function submit(send: (w: WriteClient) => Promise<Hex>): Promise<TxRef> {
    const w = wallet();
    await verifyChain();
    let hash: Hex;
    try {
      hash = await send(w);
    } catch (error) {
      throw decodeRevert(error);
    }
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    if (receipt.status !== 'success') throw new AdapterError('failed', `transaction ${hash} failed`);
    return { chain: chainId, hash };
  }

  function callIdOf(buyer: Hex, quoteId: Hex): Hex {
    return deriveCallId({ chainId: BigInt(chainIdNumber), escrow, buyer, quoteId });
  }

  function contractQuote(quote: SignedQuote) {
    return {
      buyer: requireAddress(quote.buyer, 'quote.buyer'),
      quoteId: requireBytes32(quote.quoteId, 'quote.quoteId'),
      expiry: quote.expiry,
      terms: toContractTerms(quote.terms),
    };
  }

  async function latestTimestamp(): Promise<bigint> {
    const block = await publicClient.getBlock({ blockTag: 'latest' });
    return block.timestamp;
  }

  function feedReader(feed: Hex): FeedReader {
    const address = requireAddress(feed, 'feed');
    return {
      async latestRound() {
        try {
          return toRound(
            await publicClient.readContract({ address, abi: aggregatorV3Abi, functionName: 'latestRoundData' }),
          );
        } catch (error) {
          // A feed with no rounds reverts (MockPriceFeed: NoRounds). The escrow reads the same function for a stall
          // proof, so a reverting latestRoundData means no proof exists. RPC and other failures are rethrown.
          if (decodeRevert(error) instanceof AdapterError) return null;
          throw error;
        }
      },
      async round(roundId: bigint) {
        return toRound(
          await publicClient.readContract({
            address,
            abi: aggregatorV3Abi,
            functionName: 'getRoundData',
            args: [roundId],
          }),
        );
      },
    };
  }

  async function getEscrow(callId: Hex): Promise<EscrowView | null> {
    const id = requireBytes32(callId, 'callId');
    await verifyChain();
    let record: ContractEscrow;
    try {
      record = await publicClient.readContract({
        address: escrow,
        abi: escrowAbi,
        functionName: 'getEscrow',
        args: [id],
      });
    } catch (error) {
      const decoded = decodeRevert(error);
      if (decoded instanceof AdapterError && decoded.contractError?.name === 'NotFound') return null;
      throw decoded;
    }
    return escrowViewFromContract(id, BigInt(chainIdNumber), escrow, await seller(), record);
  }

  async function usdcDomain(): Promise<Eip712Domain> {
    await verifyChain();
    const token = await usdc();
    const separator = await publicClient.readContract({
      address: token,
      abi: tokenExtrasAbi,
      functionName: 'DOMAIN_SEPARATOR',
    });
    let name: string;
    let version: string;
    try {
      // EIP-5267, where the token has it.
      const d = await publicClient.readContract({ address: token, abi: tokenExtrasAbi, functionName: 'eip712Domain' });
      name = d[1];
      version = d[2];
    } catch {
      // FiatToken v2 (Circle's USDC) has name() and version() instead.
      [name, version] = await Promise.all([
        publicClient.readContract({ address: token, abi: tokenExtrasAbi, functionName: 'name' }),
        publicClient.readContract({ address: token, abi: tokenExtrasAbi, functionName: 'version' }),
      ]);
    }
    const domain: Eip712Domain = {
      name,
      version,
      chainId: chainIdNumber,
      verifyingContract: requireAddress(token, 'usdc'),
    };
    const computed = hashDomain({
      domain: { ...domain, chainId: BigInt(chainIdNumber) },
      types: { EIP712Domain: EIP712_DOMAIN_FIELDS },
    });
    if (computed !== separator) {
      throw new AdapterError('chain', 'the test USDC domain does not match its DOMAIN_SEPARATOR');
    }
    return domain;
  }

  async function readDeposit(hash: Hex): Promise<DepositEvent | null> {
    await verifyChain();
    const receipt = await publicClient.getTransactionReceipt({ hash: requireBytes32(hash, 'hash') });
    if (receipt.status !== 'success') return null;
    const ours = receipt.logs.filter((log) => sameAddress(log.address, escrow));
    const [event] = parseEventLogs({ abi: escrowAbi, logs: ours, eventName: 'Deposited' });
    if (event === undefined) return null;
    return {
      callId: requireBytes32(event.args.callId, 'callId'),
      buyer: requireAddress(event.args.buyer, 'buyer'),
      quoteId: requireBytes32(event.args.quoteId, 'quoteId'),
      amount: event.args.amount,
    };
  }

  async function previewSettlement(callId: Hex): Promise<SettlementPreview> {
    const view = await getEscrow(callId);
    if (view === null) throw inputError(`call ${callId} does not exist`);
    if (view.status !== 'Revealed') throw inputError(`call ${callId} is ${view.status}, not Revealed`);
    const feed = view.plaintext.feed;
    const [, minAnswer, maxAnswer] = await publicClient.readContract({
      address: escrow,
      abi: escrowAbi,
      functionName: 'feedBounds',
      args: [feed],
    });
    const bounds = { min: minAnswer, max: maxAnswer };
    const now = await latestTimestamp();
    const reader = feedReader(feed);
    const maxGap = view.terms.maxGap;
    const entry = await findRoundProof(reader, view.sealedAt, maxGap, now, bounds);
    if (entry.status !== 'ready') return { ...entry, side: 'entry' };
    const exit = await findRoundProof(reader, targetTime(view.sealedAt, view.terms), maxGap, now, bounds);
    if (exit.status !== 'ready') return { ...exit, side: 'exit' };
    const outcome = scoreCall(view.plaintext.direction, entry.check, exit.check, view.terms.flatBandBps);
    return {
      status: 'ready',
      oracleRef: { kind: 'aggregatorV3', entry: entry.proof, exit: exit.proof },
      entry,
      exit,
      outcome,
      payee: payout(outcome),
    };
  }

  return {
    chainId,
    chainIdNumber,
    escrow,
    callIdOf,
    feedReader,
    getEscrow,
    usdcDomain,
    previewSettlement,
    readDeposit,

    async deposit(callId: Hex, amount: bigint, auth?: DepositAuth): Promise<TxRef> {
      if (auth === undefined) throw inputError('a deposit on Base needs a signed quote (DepositAuth)');
      const id = requireBytes32(callId, 'callId');
      const quote = contractQuote(auth.quote);
      if (amount !== auth.quote.terms.amount) throw inputError('amount differs from the quoted amount');
      if (callIdOf(quote.buyer, quote.quoteId) !== id) throw inputError('callId does not match the quote');
      if (auth.kind === 'approve') {
        if (!sameAddress(wallet().account.address, quote.buyer)) {
          throw inputError('deposit with approve must be sent by the buyer');
        }
        return submit(async (w) => {
          const { request } = await publicClient.simulateContract({
            account: w.account,
            address: escrow,
            abi: escrowAbi,
            functionName: 'deposit',
            args: [quote, auth.quote.signature],
          });
          return w.writeContract(request);
        });
      }
      if (requireBytes32(auth.nonce, 'nonce') !== id) throw inputError('the EIP-3009 nonce must be the call id');
      const { v, r, s } = splitSignature(auth.signature);
      return submit(async (w) => {
        const { request } = await publicClient.simulateContract({
          account: w.account,
          address: escrow,
          abi: escrowAbi,
          functionName: 'depositWithAuthorization',
          args: [quote, auth.quote.signature, { validAfter: auth.validAfter, validBefore: auth.validBefore, v, r, s }],
        });
        return w.writeContract(request);
      });
    },

    async seal(callId: Hex, commit: Hex): Promise<TxRef> {
      const args = [requireBytes32(callId, 'callId'), requireBytes32(commit, 'commitment')] as const;
      return submit(async (w) => {
        const { request } = await publicClient.simulateContract({
          account: w.account,
          address: escrow,
          abi: escrowAbi,
          functionName: 'seal',
          args,
        });
        return w.writeContract(request);
      });
    },

    async reveal(callId: Hex, call: CallPlaintext, salt: Hex): Promise<TxRef> {
      const args = [
        requireBytes32(callId, 'callId'),
        requireAddress(call.feed, 'feed (on Base a feed is a contract address)'),
        requireDirection(call.direction),
        requireBytes32(salt, 'salt'),
      ] as const;
      return submit(async (w) => {
        const { request } = await publicClient.simulateContract({
          account: w.account,
          address: escrow,
          abi: escrowAbi,
          functionName: 'reveal',
          args,
        });
        return w.writeContract(request);
      });
    },

    async settle(callId: Hex, oracleRef: OracleRef): Promise<TxRef> {
      if (oracleRef.kind !== 'aggregatorV3') {
        throw inputError(`the Base escrow settles with AggregatorV3 round proofs, not ${oracleRef.scheme}`);
      }
      const proof = (p: typeof oracleRef.entry) => {
        if (p.roundId < 1n || p.roundId > MAX_UINT80) throw inputError('roundId out of range');
        return { roundId: p.roundId, stall: p.type === 'stall' };
      };
      const args = [requireBytes32(callId, 'callId'), proof(oracleRef.entry), proof(oracleRef.exit)] as const;
      return submit(async (w) => {
        const { request } = await publicClient.simulateContract({
          account: w.account,
          address: escrow,
          abi: escrowAbi,
          functionName: 'settle',
          args,
        });
        return w.writeContract(request);
      });
    },

    async refund(callId: Hex): Promise<TxRef> {
      const args = [requireBytes32(callId, 'callId')] as const;
      return submit(async (w) => {
        const { request } = await publicClient.simulateContract({
          account: w.account,
          address: escrow,
          abi: escrowAbi,
          functionName: 'refund',
          args,
        });
        return w.writeContract(request);
      });
    },

    async withdraw(account: CoreAccount): Promise<TxRef> {
      // withdraw() pays msg.sender, so only the credited account itself can withdraw.
      if (!sameAddress(wallet().account.address, requireAddress(account, 'account'))) {
        throw inputError('withdraw pays the sender: the wallet account must be the credited account');
      }
      return submit(async (w) => {
        const { request } = await publicClient.simulateContract({
          account: w.account,
          address: escrow,
          abi: escrowAbi,
          functionName: 'withdraw',
        });
        return w.writeContract(request);
      });
    },

    async approve(amount: bigint): Promise<TxRef> {
      const token = await usdc();
      return submit(async (w) => {
        const { request } = await publicClient.simulateContract({
          account: w.account,
          address: token,
          abi: erc20Abi,
          functionName: 'approve',
          args: [escrow, amount],
        });
        return w.writeContract(request);
      });
    },

    async signQuote(quote: QuoteMessage): Promise<SignedQuote> {
      const w = wallet();
      await verifyChain();
      const signature = await w.signTypedData({ account: w.account, ...quoteTypedData(chainIdNumber, escrow, quote) });
      return { ...quote, signature };
    },

    async receiveAuthorization(quote, validAfter, validBefore) {
      const domain = await usdcDomain();
      return receiveAuthorizationTypedData({
        tokenName: domain.name,
        tokenVersion: domain.version,
        chainId: chainIdNumber,
        token: domain.verifyingContract,
        from: quote.buyer,
        to: escrow,
        value: quote.terms.amount,
        validAfter,
        validBefore,
        nonce: callIdOf(quote.buyer, quote.quoteId),
      });
    },
  };
}

const EIP712_DOMAIN_FIELDS = [
  { name: 'name', type: 'string' },
  { name: 'version', type: 'string' },
  { name: 'chainId', type: 'uint256' },
  { name: 'verifyingContract', type: 'address' },
] as const;
