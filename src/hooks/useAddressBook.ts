import { useState, useCallback, useEffect, useRef } from 'react';
import { useWallet } from '@/context/WalletContext';
import { isValidStellarAddress } from '@/utils/governance';
import {
  deriveKeyFromWalletAddress,
  encryptForStorage,
  decryptFromStorage,
} from '@/utils/addressBookCrypto';
import {
  currentWalletRecordScope,
  readWalletRecord,
  walletRecordKey,
  writeWalletRecord,
  type WalletRecordRejection,
} from '@/utils/walletRecordStore';

export interface AddressBookEntry {
  id: string;
  address: string;
  nickname: string;
  /** When the entry was first created (ms epoch). */
  createdAt?: number;
  /** When the entry expires and should be dropped (ms epoch). */
  retentionAt?: number;
}

/** Reason a mutating operation failed, returned to the caller for UI feedback. */
export type AddressBookError =
  | 'INVALID_ADDRESS'
  | 'DUPLICATE_ADDRESS'
  | 'MISSING_FIELDS'
  | 'PERSIST_FAILED'
  | 'DECRYPT_FAILED';

/** Discriminated result from operations that can fail. */
export type AddressBookResult = { ok: true } | { ok: false; error: AddressBookError };

/** Load lifecycle of the persisted address book. */
export type AddressBookStatus = 'idle' | 'loading' | 'ready' | 'unavailable';

/** Why a stored address book was discarded on load (#1097). */
export type AddressBookRecovery = WalletRecordRejection;

const STORAGE_KEY_PREFIX = 'iln-address-book-';
/** Key recording whether the user opted out of address-book persistence (#1099). */
const PERSIST_OPT_OUT_KEY = 'iln_address_book_persist_optout';
/** Default retention window for remembered address-book entries: 30 days. */
const DEFAULT_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_ENTRIES = 50;
const ALLOWED_ENTRY_KEYS = new Set(['id', 'address', 'nickname', 'createdAt', 'retentionAt']);

// Date.now() alone collides for entries created within the same millisecond,
// which made deleteAddress() remove every entry added in the same tick.
function createEntryId(): string {
  return crypto.randomUUID();
}

function isAddressBookEntries(value: unknown): value is AddressBookEntry[] {
  if (!Array.isArray(value) || value.length > MAX_ENTRIES) return false;
  return value.every((item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return false;
    const record = item as Record<string, unknown>;
    if (Object.keys(record).some((key) => !ALLOWED_ENTRY_KEYS.has(key))) return false;
    return (
      typeof record.id === 'string' &&
      typeof record.address === 'string' &&
      typeof record.nickname === 'string'
    );
  });
}

/**
 * Attempt to encrypt and persist the address book to localStorage.
 * Returns true on success, false if the write throws (e.g. storage full,
 * private-browsing quota, crypto failure, or a test-injected failure).
 */
async function tryPersistEncrypted(
  key: CryptoKey,
  storageKey: string,
  entries: AddressBookEntry[]
): Promise<boolean> {
  try {
    const encrypted = await encryptForStorage(key, entries);
    localStorage.setItem(storageKey, encrypted);
    return true;
  } catch (e) {
    console.error('Failed to persist address book to localStorage', e);
    return false;
  }
}

export default function useAddressBook() {
  const { address: walletAddress } = useWallet();
  const [addressBook, setAddressBook] = useState<AddressBookEntry[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [loadError, setLoadError] = useState<AddressBookError | null>(null);
  const [status, setStatus] = useState<AddressBookStatus>(walletAddress ? 'loading' : 'idle');
  const [recovery, setRecovery] = useState<AddressBookRecovery | null>(null);

  // Cache the derived CryptoKey for the current wallet so we don't re-derive
  // on every mutation.
  const cryptoKeyRef = useRef<CryptoKey | null>(null);
  const currentWalletRef = useRef<string | null>(null);
  const storageModeRef = useRef<'record' | 'encrypted'>('encrypted');

  // Skips the save that runs immediately after a (re)load, so the freshly
  // mounted empty state never overwrites what is already in localStorage.
  const skipNextSaveRef = useRef(true);
  // Whether the user has opted out of persisting the address book (#1099).
  const [persistEnabled, setPersistEnabled] = useState<boolean>(true);

  // ── Load (with recovery, then decryption) ──────────────────────────────────

  useEffect(() => {
    skipNextSaveRef.current = true;
    setRecovery(null);

    if (!walletAddress) {
      setAddressBook([]);
      cryptoKeyRef.current = null;
      currentWalletRef.current = null;
      setLoadError(null);
      setStatus('idle');
      setIsLoading(false);
      return;
    }

    let cancelled = false;

    async function loadAndDecrypt() {
      setIsLoading(true);
      setLoadError(null);
      setStatus('loading');

      const scope = currentWalletRecordScope(walletAddress!);
      const recordKey = walletRecordKey('address-book', scope);
      const storageKey = `${STORAGE_KEY_PREFIX}${walletAddress}`;

      let recordRaw: string | null;
      let legacyRaw: string | null;
      try {
        recordRaw = localStorage.getItem(recordKey);
        legacyRaw = localStorage.getItem(storageKey);
      } catch (e) {
        console.error('Failed to read address book storage', e);
        if (!cancelled) {
          setAddressBook([]);
          setRecovery(null);
          setStatus('unavailable');
          setIsLoading(false);
        }
        return;
      }

      if (recordRaw !== null) {
        const record = readWalletRecord('address-book', scope, isAddressBookEntries, {
          storage: localStorage,
        });
        if (cancelled) return;

        if (record.status === 'unavailable') {
          setAddressBook([]);
          setRecovery(null);
          setStatus('unavailable');
          setIsLoading(false);
          return;
        }
        if (record.status === 'rejected') {
          storageModeRef.current = 'record';
          setAddressBook([]);
          setRecovery(record.reason);
          setStatus('ready');
          setIsLoading(false);
          return;
        }
        if (record.status === 'ok') {
          storageModeRef.current = 'record';
          setAddressBook(record.data);
          setStatus('ready');
          // Sliding retention: using the address book keeps it alive (#1088).
          writeWalletRecord('address-book', scope, record.data, { storage: localStorage });
          setIsLoading(false);
          return;
        }
      }

      // Legacy encrypted storage (AES-GCM payload under `iln-address-book-<wallet>`).
      storageModeRef.current = 'encrypted';
      if (!legacyRaw) {
        if (!cancelled) {
          setAddressBook([]);
          setStatus('ready');
          setIsLoading(false);
        }
        return;
      }
      try {
        if (currentWalletRef.current !== walletAddress) {
          cryptoKeyRef.current = await deriveKeyFromWalletAddress(walletAddress!);
          currentWalletRef.current = walletAddress!;
        }

        const key = cryptoKeyRef.current!;
        const stored = legacyRaw;

        const decrypted = await decryptFromStorage<AddressBookEntry[]>(key, stored);
        if (cancelled) return;

        if (decrypted === null) {
          // Attempt a one-time migration of legacy plaintext JSON.
          try {
            const legacy = JSON.parse(stored) as AddressBookEntry[];
            if (Array.isArray(legacy)) {
              const migrated = writeWalletRecord('address-book', scope, legacy, {
                storage: localStorage,
              });
              if (migrated) {
                storageModeRef.current = 'record';
                localStorage.removeItem(storageKey);
              } else {
                await tryPersistEncrypted(key, storageKey, legacy);
              }
              if (!cancelled) {
                setAddressBook(legacy);
                setStatus('ready');
              }
              return;
            }
          } catch {
            // Not parseable as JSON either — treat as corrupt.
          }
          console.error('Address book data is corrupt or encrypted with a different key');
          if (!cancelled) {
            setLoadError('DECRYPT_FAILED');
            setAddressBook([]);
            setStatus('ready');
          }
        } else {
          setAddressBook(decrypted);
          setStatus('ready');
        }
      } catch (e) {
        if (!cancelled) {
          console.error('Failed to load address book', e);
          setLoadError('DECRYPT_FAILED');
          setAddressBook([]);
          setStatus('ready');
        }
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    }

    loadAndDecrypt();

    return () => {
      cancelled = true;
    };
  }, [walletAddress]);

  useEffect(() => {
    if (skipNextSaveRef.current) {
      skipNextSaveRef.current = false;
      return;
    }
    // Persistence is handled explicitly by addAddress / updateAddress / deleteAddress
    // so that callers receive a failure signal when the write fails.
  }, [addressBook, walletAddress]);

  // ── Helpers ────────────────────────────────────────────────────────────────

  async function getKey(): Promise<CryptoKey | null> {
    if (!walletAddress) return null;
    if (currentWalletRef.current !== walletAddress || !cryptoKeyRef.current) {
      cryptoKeyRef.current = await deriveKeyFromWalletAddress(walletAddress);
      currentWalletRef.current = walletAddress;
    }
    return cryptoKeyRef.current;
  }

  const persistBook = useCallback(
    async (entries: AddressBookEntry[]): Promise<boolean> => {
      if (!walletAddress) return true;
      if (storageModeRef.current === 'record') {
        return writeWalletRecord('address-book', currentWalletRecordScope(walletAddress), entries, {
          storage: localStorage,
        });
      }
      const key = await getKey();
      if (!key) return false;
      return tryPersistEncrypted(key, `${STORAGE_KEY_PREFIX}${walletAddress}`, entries);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [walletAddress]
  );

  const dismissRecovery = useCallback(() => setRecovery(null), []);

  // ── addAddress ─────────────────────────────────────────────────────────────

  /**
   * Explicitly clear the remembered address-book data (#1099).
   */
  const clearAddressBook = useCallback(async (): Promise<AddressBookResult> => {
    if (!walletAddress) {
      setAddressBook([]);
      return { ok: true };
    }
    try {
      localStorage.removeItem(`${STORAGE_KEY_PREFIX}${walletAddress}`);
      localStorage.removeItem(
        walletRecordKey('address-book', currentWalletRecordScope(walletAddress))
      );
    } catch {
      return { ok: false, error: 'PERSIST_FAILED' };
    }
    setAddressBook([]);
    return { ok: true };
  }, [walletAddress]);

  /**
   * Opt-out control for local address-book persistence (#1099).
   * When disabled, existing stored data is cleared and no further writes occur.
   */
  const setPersistPreference = useCallback(
    (enabled: boolean): void => {
      localStorage.setItem(PERSIST_OPT_OUT_KEY, enabled ? 'null' : 'true');
      setPersistEnabled(enabled);
      if (!enabled) {
        void clearAddressBook();
      }
    },
    [clearAddressBook]
  );

  /**
   * Add a new entry.
   * Validates format and detects duplicates before touching state.
   */
  const addAddress = useCallback(
    (address: string, nickname: string): AddressBookResult | Promise<AddressBookResult> => {
      if (!address || !nickname) return { ok: false, error: 'MISSING_FIELDS' };

      if (!isValidStellarAddress(address)) return { ok: false, error: 'INVALID_ADDRESS' };

      if (addressBook.some((entry) => entry.address === address)) {
        return { ok: false, error: 'DUPLICATE_ADDRESS' };
      }

      const now = Date.now();
      const newEntry: AddressBookEntry = {
        id: createEntryId(),
        address,
        nickname,
        createdAt: now,
        retentionAt: now + DEFAULT_RETENTION_MS,
      };
      // Enforce max 50 entries by evicting the oldest (first) when at capacity.
      const next =
        addressBook.length >= MAX_ENTRIES
          ? [...addressBook.slice(1), newEntry]
          : [...addressBook, newEntry];

      if (walletAddress && storageModeRef.current === 'record') {
        if (
          !writeWalletRecord('address-book', currentWalletRecordScope(walletAddress), next, {
            storage: localStorage,
          })
        ) {
          return { ok: false, error: 'PERSIST_FAILED' };
        }
        setAddressBook(next);
        return { ok: true };
      }

      return (async () => {
        if (walletAddress) {
          const persisted = await persistBook(next);
          if (!persisted) return { ok: false, error: 'PERSIST_FAILED' };
        }
        setAddressBook(next);
        return { ok: true };
      })();
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [addressBook, walletAddress, persistBook]
  );

  // ── updateAddress ──────────────────────────────────────────────────────────

  const updateAddress = useCallback(
    async (
      id: string,
      updates: Partial<Omit<AddressBookEntry, 'id'>>
    ): Promise<AddressBookResult> => {
      if (updates.address !== undefined) {
        if (!isValidStellarAddress(updates.address)) {
          return { ok: false, error: 'INVALID_ADDRESS' };
        }
        // Duplicate check: another entry (not the one being edited) uses this address
        if (addressBook.some((entry) => entry.id !== id && entry.address === updates.address)) {
          return { ok: false, error: 'DUPLICATE_ADDRESS' };
        }
      }

      const next = addressBook.map((entry) => (entry.id === id ? { ...entry, ...updates } : entry));

      if (walletAddress) {
        const persisted = await persistBook(next);
        if (!persisted) {
          // Do NOT update React state — UI stays consistent with what is on disk.
          return { ok: false, error: 'PERSIST_FAILED' };
        }
      }

      setAddressBook(next);
      return { ok: true };
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [addressBook, walletAddress, persistBook]
  );

  // ── deleteAddress ──────────────────────────────────────────────────────────

  const deleteAddress = useCallback(
    async (id: string): Promise<void> => {
      const next = addressBook.filter((entry) => entry.id !== id);
      if (walletAddress) {
        await persistBook(next);
      }
      setAddressBook(next);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [addressBook, walletAddress, persistBook]
  );

  // ── searchAddresses ────────────────────────────────────────────────────────

  const searchAddresses = useCallback(
    (query: string) => {
      if (!query) return addressBook;
      const lowerQuery = query.toLowerCase();
      return addressBook.filter(
        (entry) =>
          entry.nickname.toLowerCase().includes(lowerQuery) ||
          entry.address.toLowerCase().includes(lowerQuery)
      );
    },
    [addressBook]
  );

  return {
    addressBook,
    isLoading,
    loadError,
    status,
    recovery,
    dismissRecovery,
    addAddress,
    updateAddress,
    deleteAddress,
    clearAddressBook,
    searchAddresses,
    persistEnabled,
    setPersistPreference,
  };
}
