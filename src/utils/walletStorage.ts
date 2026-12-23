/**
 * Wallet session storage cleanup & pending-transaction storage audit (#4, #1293).
 *
 * On disconnect we must drop every trace of the previous session: the stored
 * address plus any wallet-scoped caches (address book, watchlist, referral
 * attribution, cached invoice/portfolio data). Centralised here so disconnect
 * has a single, testable definition of "what counts as session data".
 *
 * Security audit invariants (#1293):
 * - Pending transaction persistence (`iln_pending_transactions_v1`) must store
 *   only minimal public reconciliation metadata (`hash`, `label`, `operationKey`,
 *   public `address`, `createdAt`, `lastCheckedAt`, `status`) — never secret
 *   seeds (`S...`), signed/unsigned XDR envelopes, bearer tokens, or PII.
 * - Pending records expire after {@link PENDING_TRANSACTION_TTL_MS} (24 hours)
 *   so stale or abandoned submissions never leave permanent retry locks and
 *   produce an actionable recovery message when cleared.
 * - Disconnect cleanup scrubs expired, malformed, or sensitive pending entries
 *   while preserving fresh unsettled transaction hashes by default so reload
 *   and reconnect idempotency locks (#1287) remain intact.
 */

export const WALLET_ADDRESS_STORAGE_KEY = 'iln_wallet_address';
export const WALLET_PROVIDER_STORAGE_KEY = 'iln_wallet_provider';
export const ADDRESS_BOOK_STORAGE_PREFIX = 'iln-address-book-';
export const ADDRESS_BOOK_STORAGE_VERSION = 1;
/** Dispatched to other tabs when this tab's wallet session is cleared so they
 *  drop retained session data too (cross-tab disconnect privacy, issue #1098). */
export const WALLET_DISCONNECT_STORAGE_KEY = 'iln_wallet_disconnect';
/** Latest wallet session intent published by the tab that changed account/network. */
export const WALLET_SESSION_STORAGE_KEY = 'iln_wallet_session';
/** Shared storage key for unsettled pending transactions audited here (#1293). */
export const PENDING_TRANSACTIONS_AUDIT_STORAGE_KEY = 'iln_pending_transactions_v1';

/** Maximum retention window for unsettled pending transaction records (24h). */
export const PENDING_TRANSACTION_TTL_MS = 24 * 60 * 60 * 1000;
/** Tolerated positive clock skew before treating a timestamp as invalid (5m). */
const MAX_FUTURE_CLOCK_SKEW_MS = 5 * 60 * 1000;

export type WalletProviderType = 'freighter' | 'walletconnect';

export interface ClearWalletStorageOptions {
  /** Emit the cross-tab disconnect signal. Defaults to true. */
  broadcast?: boolean;
  /**
   * When true, removes all pending transaction records on disconnect.
   * Defaults to false so active unsettled hashes survive wallet reconnects
   * for reload/reconnect retry idempotency (#1287), while expired or tainted
   * entries are always scrubbed (#1293).
   */
  clearPendingTransactions?: boolean;
}

export type AuditedPendingTransactionStatus = 'submitted' | 'confirming';

export interface AuditedPendingTransactionRecord {
  hash: string;
  label?: string;
  operationKey?: string;
  address?: string;
  createdAt: number;
  lastCheckedAt?: number;
  /** Unix seconds after which a transaction with this time bound cannot land. */
  maxTime?: number;
  status: AuditedPendingTransactionStatus;
}

export type PendingTransactionSanitizeResult =
  | {
      status: 'valid';
      record: AuditedPendingTransactionRecord;
      sanitized: boolean;
      strippedFields: string[];
    }
  | {
      status: 'expired';
      hash?: string;
      reason: string;
    }
  | {
      status: 'rejected';
      reason: string;
    };

export interface PendingTransactionStorageAuditResult {
  valid: AuditedPendingTransactionRecord[];
  expiredCount: number;
  rejectedCount: number;
  sanitizedCount: number;
  corrupted: boolean;
  recoveryMessage: string | null;
}

export interface StorageStatus {
  available: boolean;
  degraded: boolean;
  quotaExceeded: boolean;
  lastError?: string;
}

export class MemoryStorage implements Storage {
  private store = new Map<string, string>();

  get length(): number {
    return this.store.size;
  }

  clear(): void {
    this.store.clear();
  }

  getItem(key: string): string | null {
    return this.store.has(key) ? this.store.get(key)! : null;
  }

  key(index: number): string | null {
    const keys = Array.from(this.store.keys());
    return keys[index] ?? null;
  }

  removeItem(key: string): void {
    this.store.delete(key);
  }

  setItem(key: string, value: string): void {
    this.store.set(key, String(value));
  }
}

let globalStorageStatus: StorageStatus = {
  available: true,
  degraded: false,
  quotaExceeded: false,
};

export function getStorageStatus(): StorageStatus {
  return { ...globalStorageStatus };
}

export function resetStorageStatus(): void {
  globalStorageStatus = {
    available: true,
    degraded: false,
    quotaExceeded: false,
  };
  singletonSafeStorage = null;
}

export function setDegradedMode(
  degraded: boolean,
  quotaExceeded = false,
  lastError?: string
): void {
  globalStorageStatus.degraded = degraded;
  globalStorageStatus.available = !degraded;
  globalStorageStatus.quotaExceeded = quotaExceeded;
  if (lastError) {
    globalStorageStatus.lastError = lastError;
  }
}

export class SafeStorage implements Storage {
  private memoryFallback: MemoryStorage;
  private backend: Storage | null;

  constructor(backend?: Storage) {
    this.memoryFallback = new MemoryStorage();
    if (backend) {
      this.backend = backend;
    } else if (typeof window !== 'undefined') {
      try {
        this.backend = window.localStorage;
      } catch {
        // window.localStorage may throw SecurityError in restricted environments
        this.backend = null;
        globalStorageStatus.available = false;
        globalStorageStatus.degraded = true;
        globalStorageStatus.lastError = 'localStorage access denied; degraded to in-memory mode.';
      }
    } else {
      this.backend = null;
    }
  }

  get length(): number {
    if (this.backend && !globalStorageStatus.degraded) {
      try {
        return this.backend.length;
      } catch {
        // Fall back to memory
      }
    }
    return this.memoryFallback.length;
  }

  clear(): void {
    this.memoryFallback.clear();
    if (this.backend) {
      try {
        this.backend.clear();
      } catch {
        // Ignore backend clear failures in degraded mode
      }
    }
  }

  getItem(key: string): string | null {
    // If in-memory store has an active write for this session, prioritize it
    const memVal = this.memoryFallback.getItem(key);
    if (memVal !== null) {
      return memVal;
    }

    if (this.backend) {
      try {
        return this.backend.getItem(key);
      } catch {
        globalStorageStatus.available = false;
        globalStorageStatus.degraded = true;
        globalStorageStatus.lastError = 'Storage read failed; falling back to in-memory mode.';
      }
    }
    return null;
  }

  key(index: number): string | null {
    if (this.backend && !globalStorageStatus.degraded) {
      try {
        return this.backend.key(index);
      } catch {
        // Fall back to memory
      }
    }
    return this.memoryFallback.key(index);
  }

  removeItem(key: string): void {
    this.memoryFallback.removeItem(key);
    if (this.backend) {
      try {
        this.backend.removeItem(key);
      } catch {
        // Fallback already cleared
      }
    }
  }

  setItem(key: string, value: string): void {
    const stringVal = String(value);

    if (!this.backend) {
      this.memoryFallback.setItem(key, stringVal);
      globalStorageStatus.available = false;
      globalStorageStatus.degraded = true;
      return;
    }

    try {
      this.backend.setItem(key, stringVal);
    } catch (err: unknown) {
      const errLike = err as { name?: string; code?: number; message?: string } | undefined;
      const errName = errLike?.name;
      const errCode = errLike?.code;
      const isQuota =
        errName === 'QuotaExceededError' ||
        errCode === 22 ||
        errCode === 1014 ||
        String(errLike?.message ?? '')
          .toLowerCase()
          .includes('quota');

      globalStorageStatus.available = false;
      globalStorageStatus.degraded = true;
      if (isQuota) {
        globalStorageStatus.quotaExceeded = true;
        globalStorageStatus.lastError =
          'Storage quota exceeded; downgraded to in-memory session storage.';
      } else {
        globalStorageStatus.lastError =
          'Storage write restricted or blocked; downgraded to in-memory session storage.';
      }

      // Preserve data in memory fallback so caller's session does not lose state
      this.memoryFallback.setItem(key, stringVal);
    }
  }
}

let singletonSafeStorage: SafeStorage | null = null;

export function getSafeStorage(backend?: Storage): Storage {
  if (backend) {
    return new SafeStorage(backend);
  }
  if (!singletonSafeStorage) {
    singletonSafeStorage = new SafeStorage();
  }
  return singletonSafeStorage;
}

export function createSafeStorage(backend?: Storage): Storage {
  return new SafeStorage(backend);
}

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

const ALLOWED_PENDING_TX_KEYS = new Set([
  'hash',
  'label',
  'operationKey',
  'address',
  'createdAt',
  'lastCheckedAt',
  'maxTime',
  'status',
]);

const STELLAR_SECRET_SEED_RE = /\bS[A-Z2-7]{55}\b/;
const STELLAR_PUBLIC_KEY_RE = /^G[A-Z2-7]{55}$/;
const EMAIL_PII_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
const JWT_OR_BEARER_RE =
  /\bBearer\s+\S+|\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/i;
const PEM_OR_SECRET_LABEL_RE = /-----BEGIN [A-Z ]*PRIVATE KEY-----|mnemonic|seed\s*phrase/i;
const LONG_BASE64_XDR_RE = /^(?:[A-Za-z0-9+/]{80,}={0,2})$/;

/**
 * Returns true if `value` contains secret material (Stellar secret seed,
 * private key PEM, JWT/Bearer token, raw base64 XDR envelope) or personal
 * email PII that must never persist in pending transaction storage (#1293).
 */
export function containsSensitiveWalletData(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  return (
    STELLAR_SECRET_SEED_RE.test(trimmed) ||
    EMAIL_PII_RE.test(trimmed) ||
    JWT_OR_BEARER_RE.test(trimmed) ||
    PEM_OR_SECRET_LABEL_RE.test(trimmed) ||
    LONG_BASE64_XDR_RE.test(trimmed)
  );
}

/**
 * Validates, strips non-allowlisted fields, checks for secret/PII leakage, and
 * enforces TTL expiry on a single persisted pending transaction entry (#1293).
 */
export function sanitizePendingTransactionRecord(
  raw: unknown,
  now = Date.now(),
  ttlMs = PENDING_TRANSACTION_TTL_MS
): PendingTransactionSanitizeResult {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { status: 'rejected', reason: 'malformed_entry' };
  }

  const obj = raw as Record<string, unknown>;
  const hash = typeof obj.hash === 'string' ? obj.hash.trim() : '';
  if (!hash || containsSensitiveWalletData(hash)) {
    return { status: 'rejected', reason: 'invalid_or_sensitive_hash' };
  }

  const createdAt = obj.createdAt;
  if (typeof createdAt !== 'number' || !Number.isFinite(createdAt)) {
    return { status: 'expired', hash, reason: 'missing_or_invalid_timestamp' };
  }

  const age = now - createdAt;
  if (age > ttlMs || age < -MAX_FUTURE_CLOCK_SKEW_MS) {
    return { status: 'expired', hash, reason: 'ttl_exceeded' };
  }

  const strippedFields: string[] = [];
  for (const key of Object.keys(obj)) {
    if (!ALLOWED_PENDING_TX_KEYS.has(key)) {
      strippedFields.push(key);
    }
  }

  const status: AuditedPendingTransactionStatus =
    obj.status === 'confirming' ? 'confirming' : 'submitted';
  let sanitized =
    strippedFields.length > 0 || (obj.status !== 'submitted' && obj.status !== 'confirming');

  const record: AuditedPendingTransactionRecord = {
    hash,
    createdAt,
    status,
  };

  if (typeof obj.label === 'string') {
    const label = obj.label.trim();
    if (label && !containsSensitiveWalletData(label)) {
      record.label = label;
    } else if (label) {
      sanitized = true;
      strippedFields.push('label');
    }
  } else if (obj.label !== undefined) {
    sanitized = true;
    strippedFields.push('label');
  }

  if (typeof obj.operationKey === 'string') {
    const operationKey = obj.operationKey.trim();
    if (operationKey && !containsSensitiveWalletData(operationKey)) {
      record.operationKey = operationKey;
    } else if (operationKey) {
      sanitized = true;
      strippedFields.push('operationKey');
    }
  } else if (obj.operationKey !== undefined) {
    sanitized = true;
    strippedFields.push('operationKey');
  }

  if (typeof obj.address === 'string') {
    const address = obj.address.trim();
    if (STELLAR_SECRET_SEED_RE.test(address) || containsSensitiveWalletData(address)) {
      sanitized = true;
      strippedFields.push('address');
    } else if (address && (STELLAR_PUBLIC_KEY_RE.test(address) || address.startsWith('G'))) {
      record.address = address;
    } else if (address) {
      sanitized = true;
      strippedFields.push('address');
    }
  } else if (obj.address !== undefined) {
    sanitized = true;
    strippedFields.push('address');
  }

  if (typeof obj.lastCheckedAt === 'number' && Number.isFinite(obj.lastCheckedAt)) {
    record.lastCheckedAt = obj.lastCheckedAt;
  } else if (obj.lastCheckedAt !== undefined) {
    sanitized = true;
    strippedFields.push('lastCheckedAt');
  }

  if (typeof obj.maxTime === 'number' && Number.isSafeInteger(obj.maxTime) && obj.maxTime >= 0) {
    record.maxTime = obj.maxTime;
  } else if (obj.maxTime !== undefined) {
    sanitized = true;
    strippedFields.push('maxTime');
  }

  return { status: 'valid', record, sanitized, strippedFields };
}

/**
 * Audits `iln_pending_transactions_v1` in browser storage: removes expired or
 * malformed records, strips any sensitive or unknown fields, and produces a
 * clear user-facing recovery message whenever records were cleared (#1293).
 */
export function auditPendingTransactionsStorage(
  storage: StorageLike = window.localStorage,
  options: { now?: number; ttlMs?: number; persistCleanup?: boolean } = {}
): PendingTransactionStorageAuditResult {
  const now = options.now ?? Date.now();
  const ttlMs = options.ttlMs ?? PENDING_TRANSACTION_TTL_MS;
  const persistCleanup = options.persistCleanup !== false;

  let raw: string | null = null;
  try {
    raw = storage.getItem(PENDING_TRANSACTIONS_AUDIT_STORAGE_KEY);
  } catch {
    return {
      valid: [],
      expiredCount: 0,
      rejectedCount: 0,
      sanitizedCount: 0,
      corrupted: false,
      recoveryMessage: null,
    };
  }

  if (!raw) {
    return {
      valid: [],
      expiredCount: 0,
      rejectedCount: 0,
      sanitizedCount: 0,
      corrupted: false,
      recoveryMessage: null,
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    if (persistCleanup) {
      try {
        storage.removeItem(PENDING_TRANSACTIONS_AUDIT_STORAGE_KEY);
      } catch {
        // best-effort cleanup
      }
    }
    return {
      valid: [],
      expiredCount: 0,
      rejectedCount: 1,
      sanitizedCount: 0,
      corrupted: true,
      recoveryMessage:
        'Corrupted pending transaction storage was cleared. Check your wallet activity or Stellar Explorer before retrying any recent transaction.',
    };
  }

  if (!Array.isArray(parsed)) {
    if (persistCleanup) {
      try {
        storage.removeItem(PENDING_TRANSACTIONS_AUDIT_STORAGE_KEY);
      } catch {
        // best-effort cleanup
      }
    }
    return {
      valid: [],
      expiredCount: 0,
      rejectedCount: 1,
      sanitizedCount: 0,
      corrupted: true,
      recoveryMessage:
        'Invalid pending transaction storage format was cleared. Check your wallet activity or Stellar Explorer before retrying any recent transaction.',
    };
  }

  const valid: AuditedPendingTransactionRecord[] = [];
  let expiredCount = 0;
  let rejectedCount = 0;
  let sanitizedCount = 0;

  for (const item of parsed) {
    const res = sanitizePendingTransactionRecord(item, now, ttlMs);
    if (res.status === 'valid') {
      valid.push(res.record);
      if (res.sanitized) sanitizedCount += 1;
    } else if (res.status === 'expired') {
      expiredCount += 1;
    } else {
      rejectedCount += 1;
    }
  }

  const changed = expiredCount > 0 || rejectedCount > 0 || sanitizedCount > 0;
  if (changed && persistCleanup) {
    try {
      if (valid.length === 0) {
        storage.removeItem(PENDING_TRANSACTIONS_AUDIT_STORAGE_KEY);
      } else {
        storage.setItem(PENDING_TRANSACTIONS_AUDIT_STORAGE_KEY, JSON.stringify(valid));
      }
    } catch {
      // best-effort cleanup
    }
  }

  let recoveryMessage: string | null = null;
  if (expiredCount > 0 || rejectedCount > 0) {
    const parts: string[] = [];
    if (expiredCount > 0) {
      parts.push(
        `${expiredCount} expired pending transaction ${expiredCount === 1 ? 'record' : 'records'}`
      );
    }
    if (rejectedCount > 0) {
      parts.push(
        `${rejectedCount} invalid pending transaction ${rejectedCount === 1 ? 'record' : 'records'}`
      );
    }
    recoveryMessage = `Cleared ${parts.join(' and ')}. Check your wallet activity or Stellar Explorer to confirm settlement before retrying.`;
  }

  return {
    valid,
    expiredCount,
    rejectedCount,
    sanitizedCount,
    corrupted: false,
    recoveryMessage,
  };
}

export function getStoredWalletProvider(
  storage: Storage = window.localStorage
): WalletProviderType | null {
  const value = storage.getItem(WALLET_PROVIDER_STORAGE_KEY);
  return value === 'freighter' || value === 'walletconnect' ? value : null;
}

export function setStoredWalletProvider(
  provider: WalletProviderType,
  storage: Storage = window.localStorage
): void {
  storage.setItem(WALLET_PROVIDER_STORAGE_KEY, provider);
}

export function getStoredWalletAddress(storage: Storage = window.localStorage): string | null {
  try {
    return storage.getItem(WALLET_ADDRESS_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function setStoredWalletAddress(
  address: string,
  storage: Storage = window.localStorage
): void {
  try {
    storage.setItem(WALLET_ADDRESS_STORAGE_KEY, address);
  } catch {
    // Gracefully handled via SafeStorage
  }
}

/**
 * Prefixes/keys considered user-session data, removed on disconnect.
 * `iln-address-book-` covers both the legacy `<prefix><wallet>` key and the
 * origin/network-scoped `<prefix>v1-<tag>-<wallet>` key (walletRecordStore.ts).
 */
export const WALLET_SCOPED_PREFIXES = [
  'iln-address-book-',
  'iln-watchlist',
  'iln-referral-',
  'iln-invoices-',
  'iln-portfolio-',
  'freelancerInvoices',
];

export function clearWalletStorage(
  storage: Storage = window.localStorage,
  options: ClearWalletStorageOptions = {}
): void {
  storage.removeItem(WALLET_ADDRESS_STORAGE_KEY);
  storage.removeItem(WALLET_PROVIDER_STORAGE_KEY);
  storage.removeItem(WALLET_SESSION_STORAGE_KEY);
  const toRemove: string[] = [];
  for (let i = 0; i < storage.length; i += 1) {
    const key = storage.key(i);
    if (key && WALLET_SCOPED_PREFIXES.some((prefix) => key.startsWith(prefix))) {
      toRemove.push(key);
    }
  }
  toRemove.forEach((key) => storage.removeItem(key));

  // Audit pending transaction storage on disconnect (#1293): always scrub
  // expired, malformed, or sensitive entries while preserving fresh unsettled
  // hashes by default so reload/reconnect idempotency locks (#1287) survive.
  if (options.clearPendingTransactions) {
    storage.removeItem(PENDING_TRANSACTIONS_AUDIT_STORAGE_KEY);
  } else {
    auditPendingTransactionsStorage(storage, { persistCleanup: true });
  }

  // Notify other tabs so they clear retained session data as well. Remote
  // reconciliation passes `broadcast: false` to avoid an echo loop.
  if (options.broadcast !== false) {
    broadcastWalletDisconnect(storage);
  }
}

/** Signal every other tab that this tab's wallet session was cleared. */
export function broadcastWalletDisconnect(storage: Storage = window.localStorage): void {
  try {
    storage.setItem(WALLET_DISCONNECT_STORAGE_KEY, String(Date.now()));
  } catch {
    // best-effort cross-tab signal
  }
}

export function setWalletDisconnectMarker(storage: Storage = window.localStorage): void {
  try {
    storage.setItem(WALLET_DISCONNECT_STORAGE_KEY, String(Date.now()));
  } catch {
    // best-effort marker
  }
}

export function hasWalletDisconnectMarker(storage: Storage = window.localStorage): boolean {
  try {
    return Boolean(storage.getItem(WALLET_DISCONNECT_STORAGE_KEY));
  } catch {
    return false;
  }
}

export function clearWalletDisconnectMarker(storage: Storage = window.localStorage): void {
  try {
    storage.removeItem(WALLET_DISCONNECT_STORAGE_KEY);
  } catch {
    // best-effort cleanup
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// 3. Address Book Types, Envelopes & Versioning
// ─────────────────────────────────────────────────────────────────────────────

export interface AddressBookEntry {
  id: string;
  address: string;
  nickname: string;
}

export interface VersionedStorageEnvelope<T> {
  version: number;
  walletAddress: string;
  data: T;
  updatedAt: number;
}

export type AddressBookStorageEnvelope = VersionedStorageEnvelope<AddressBookEntry[]>;

export interface AddressBookValidationResult {
  valid: boolean;
  entry?: AddressBookEntry;
  reason?: string;
}

export interface AddressBookHydrationResult {
  success: boolean;
  entries: AddressBookEntry[];
  version: number;
  migrated: boolean;
  ownershipVerified: boolean;
  error?: string;
  rejectedCount: number;
  reasons: string[];
}

/** Known allowed properties on an AddressBookEntry to reject unknown fields. */
const ALLOWED_ENTRY_KEYS = new Set(['id', 'address', 'nickname']);

// Matches valid alphanumeric/symbolic address strings without control characters or whitespace
const VALID_ADDRESS_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

/**
 * Validates a single address book entry:
 * - Rejects malformed types (non-objects, null, arrays)
 * - Rejects unknown/extraneous fields
 * - Validates format and lengths of id, address, and nickname
 */
export function validateAddressBookEntry(entry: unknown): AddressBookValidationResult {
  if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
    return { valid: false, reason: 'Entry must be a non-null object' };
  }

  const record = entry as Record<string, unknown>;
  const keys = Object.keys(record);

  // Reject unknown fields
  const unknownKeys = keys.filter((k) => !ALLOWED_ENTRY_KEYS.has(k));
  if (unknownKeys.length > 0) {
    return {
      valid: false,
      reason: `Entry contains unknown/unauthorized fields: ${unknownKeys.join(', ')}`,
    };
  }

  // Validate ID
  if (typeof record.id !== 'string' || record.id.trim().length === 0) {
    return { valid: false, reason: 'Entry id must be a non-empty string' };
  }
  if (record.id.length > 128) {
    return { valid: false, reason: 'Entry id exceeds maximum allowed length of 128' };
  }

  // Validate Address
  if (typeof record.address !== 'string' || record.address.trim().length === 0) {
    return { valid: false, reason: 'Entry address must be a non-empty string' };
  }
  const trimmedAddress = record.address.trim();
  if (!VALID_ADDRESS_PATTERN.test(trimmedAddress)) {
    return { valid: false, reason: 'Entry address contains invalid characters' };
  }

  // Validate Nickname
  if (typeof record.nickname !== 'string' || record.nickname.trim().length === 0) {
    return { valid: false, reason: 'Entry nickname must be a non-empty string' };
  }
  const trimmedNickname = record.nickname.trim();
  if (trimmedNickname.length > 100) {
    return { valid: false, reason: 'Entry nickname exceeds maximum length of 100' };
  }

  return {
    valid: true,
    entry: {
      id: record.id.trim(),
      address: trimmedAddress,
      nickname: trimmedNickname,
    },
  };
}

/**
 * Generates an entry ID with millisecond timestamp and random entropy.
 */
export function createEntryId(): string {
  const randomPart =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 8)
      : '00000000';
  return `${Date.now()}-${randomPart}`;
}

/**
 * Serializes an address book list into a versioned envelope tied to the owner's wallet address.
 */
export function serializeAddressBookEnvelope(
  entries: AddressBookEntry[],
  walletAddress: string
): string {
  const envelope: AddressBookStorageEnvelope = {
    version: ADDRESS_BOOK_STORAGE_VERSION,
    walletAddress,
    data: entries,
    updatedAt: Date.now(),
  };
  return JSON.stringify(envelope);
}

/**
 * Hydrates, validates, and migrates stored address book data:
 * 1. Checks wallet ownership on versioned envelopes (rejects if tagged walletAddress does not match expectedWalletAddress).
 * 2. Migrates v0 (legacy unversioned array) to v1 without silently dropping valid records.
 * 3. Enforces strict entry validation (rejects malformed records & unknown fields).
 * 4. Provides typed errors and explicit diagnostics.
 */
export function hydrateAddressBookRecords(
  rawJson: string | null,
  expectedWalletAddress: string
): AddressBookHydrationResult {
  if (!rawJson || rawJson.trim() === '') {
    return {
      success: true,
      entries: [],
      version: ADDRESS_BOOK_STORAGE_VERSION,
      migrated: false,
      ownershipVerified: true,
      rejectedCount: 0,
      reasons: [],
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return {
      success: false,
      entries: [],
      version: 0,
      migrated: false,
      ownershipVerified: false,
      error: 'Corrupted address book storage: invalid JSON format.',
      rejectedCount: 0,
      reasons: ['JSON parse failure'],
    };
  }

  // ─── Case 1: Legacy v0 unversioned array ──────────────────────────────────
  if (Array.isArray(parsed)) {
    const validEntries: AddressBookEntry[] = [];
    const reasons: string[] = [];
    let rejectedCount = 0;

    for (const rawItem of parsed) {
      // In legacy data, an item might be missing id; generate one if address and nickname exist
      let candidate = rawItem;
      if (
        typeof rawItem === 'object' &&
        rawItem !== null &&
        !Array.isArray(rawItem) &&
        !('id' in rawItem) &&
        typeof (rawItem as Record<string, unknown>).address === 'string' &&
        typeof (rawItem as Record<string, unknown>).nickname === 'string'
      ) {
        candidate = {
          id: createEntryId(),
          address: (rawItem as Record<string, unknown>).address,
          nickname: (rawItem as Record<string, unknown>).nickname,
        };
      }

      const validation = validateAddressBookEntry(candidate);
      if (validation.valid && validation.entry) {
        validEntries.push(validation.entry);
      } else {
        rejectedCount += 1;
        reasons.push(validation.reason ?? 'Malformed legacy entry');
      }
    }

    return {
      success: true,
      entries: validEntries,
      version: ADDRESS_BOOK_STORAGE_VERSION,
      migrated: true,
      ownershipVerified: true,
      rejectedCount,
      reasons,
    };
  }

  // ─── Case 2: Versioned envelope ──────────────────────────────────────────
  if (typeof parsed === 'object' && parsed !== null && 'version' in parsed) {
    const envelope = parsed as Record<string, unknown>;
    const version = typeof envelope.version === 'number' ? envelope.version : 0;
    const storedWallet = typeof envelope.walletAddress === 'string' ? envelope.walletAddress : '';

    // Verify wallet ownership (wallet/network isolation)
    if (!storedWallet || storedWallet.toLowerCase() !== expectedWalletAddress.toLowerCase()) {
      return {
        success: false,
        entries: [],
        version,
        migrated: false,
        ownershipVerified: false,
        error: 'Wallet ownership mismatch: stored address book does not belong to active wallet.',
        rejectedCount: 0,
        reasons: ['Wrong wallet ownership detected'],
      };
    }

    // Version 1 envelope handling
    if (version === 1) {
      if (!Array.isArray(envelope.data)) {
        return {
          success: false,
          entries: [],
          version: 1,
          migrated: false,
          ownershipVerified: true,
          error: 'Malformed storage envelope: data is not an array.',
          rejectedCount: 0,
          reasons: ['Envelope data payload invalid'],
        };
      }

      const validEntries: AddressBookEntry[] = [];
      const reasons: string[] = [];
      let rejectedCount = 0;

      for (const item of envelope.data) {
        const validation = validateAddressBookEntry(item);
        if (validation.valid && validation.entry) {
          validEntries.push(validation.entry);
        } else {
          rejectedCount += 1;
          reasons.push(validation.reason ?? 'Malformed entry');
        }
      }

      return {
        success: true,
        entries: validEntries,
        version: 1,
        migrated: false,
        ownershipVerified: true,
        rejectedCount,
        reasons,
      };
    }

    // Unsupported future versions
    if (version > ADDRESS_BOOK_STORAGE_VERSION) {
      return {
        success: false,
        entries: [],
        version,
        migrated: false,
        ownershipVerified: true,
        error: `Unsupported address book schema version (${version}). Migration path unavailable.`,
        rejectedCount: 0,
        reasons: ['Future storage version'],
      };
    }
  }

  // Malformed structure (neither array nor recognized envelope)
  return {
    success: false,
    entries: [],
    version: 0,
    migrated: false,
    ownershipVerified: false,
    error: 'Unrecognized address book storage schema.',
    rejectedCount: 0,
    reasons: ['Invalid payload schema'],
  };
}
