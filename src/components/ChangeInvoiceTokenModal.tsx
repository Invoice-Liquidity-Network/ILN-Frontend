'use client';

import { useEffect, useId, useState } from 'react';
import Dialog from '@/components/ui/Dialog';
import { useWallet } from '@/context/WalletContext';
import { useTransaction } from '@/hooks/useTransaction';
import { useApprovedTokens } from '@/hooks/useApprovedTokens';
import TokenSelector from '@/components/TokenSelector';
import { formatTokenAmount } from '@/utils/formatTokenAmount';
import type { Invoice, TokenConversionPreview } from '@/utils/soroban';

interface ChangeInvoiceTokenModalProps {
  invoice: Invoice;
  onClose: () => void;
  onSuccess: (newTokenId: string) => void;
}

export default function ChangeInvoiceTokenModal({
  invoice,
  onClose,
  onSuccess,
}: ChangeInvoiceTokenModalProps) {
  const { address } = useWallet();
  const { execute, loading, signingModal } = useTransaction();
  const { tokens } = useApprovedTokens();
  const [selectedToken, setSelectedToken] = useState(invoice.token ?? '');
  const [preview, setPreview] = useState<TokenConversionPreview | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const titleId = useId();

  const allowedTokens = tokens.filter((t) => t.isAllowed);
  const hasChanged = selectedToken !== '' && selectedToken !== (invoice.token ?? '');
  const selectedTokenInfo = tokens.find((t) => t.contractId === selectedToken);
  const selectedSymbol = selectedTokenInfo?.symbol ?? 'TOKEN';

  useEffect(() => {
    if (!hasChanged) {
      setPreview(null);
      setPreviewError(null);
      setPreviewLoading(false);
      return;
    }

    let cancelled = false;
    setPreview(null);
    setPreviewError(null);
    setPreviewLoading(true);

    (async () => {
      try {
        const { previewTokenConversion } = await import('@/utils/soroban');
        const result = await previewTokenConversion(invoice.id, selectedToken);
        if (!cancelled) {
          setPreview(result);
        }
      } catch (err) {
        if (!cancelled) {
          setPreviewError(
            err instanceof Error ? err.message : 'Unable to preview token conversion.'
          );
        }
      } finally {
        if (!cancelled) {
          setPreviewLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [hasChanged, invoice.id, selectedToken]);

  const canConfirm =
    hasChanged &&
    !loading &&
    !previewLoading &&
    !previewError &&
    preview !== null &&
    preview.eligible &&
    preview.destinationDecimals !== null;

  const handleSubmit = async () => {
    if (!address || !canConfirm) return;
    setError(null);
    try {
      const { convertInvoiceToken } = await import('@/utils/soroban');
      const tx = await convertInvoiceToken(address, invoice.id, selectedToken);
      const txHash = await execute(tx, {
        title: 'Convert invoice token',
        expectedAction: 'convert_invoice_token',
      });
      if (txHash) {
        onSuccess(selectedToken);
        onClose();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Transaction failed.');
    }
  };

  return (
    <>
      <Dialog
        aria-labelledby={titleId}
        onClose={onClose}
        isBusy={loading}
        className="fixed inset-0 z-[100] flex items-center justify-center bg-black/50 animate-in fade-in duration-200"
        data-testid="change-token-modal"
      >
        <div className="w-full max-w-md mx-4 bg-surface-container-lowest rounded-2xl shadow-xl border border-outline-variant/20 overflow-hidden">
          <div className="flex items-center justify-between px-6 py-4 border-b border-surface-dim">
            <h4 id={titleId} className="text-xl font-bold">
              Change Invoice Token
            </h4>
            <button
              onClick={onClose}
              className="p-2 hover:bg-surface-variant/20 rounded-full text-on-surface-variant"
              aria-label="Close"
            >
              <span className="material-symbols-outlined shrink-0">close</span>
            </button>
          </div>

          <div className="px-6 py-5 space-y-4">
            <div className="rounded-xl bg-amber-50 border border-amber-200 px-4 py-3 text-sm text-amber-800">
              This changes the currency your invoice is denominated in.
            </div>

            <TokenSelector
              label="New Token"
              value={selectedToken}
              tokens={allowedTokens}
              onChange={setSelectedToken}
            />

            {hasChanged && previewLoading && (
              <div
                className="rounded-xl border border-outline-variant/20 bg-surface-container-low px-4 py-3 text-sm text-on-surface-variant"
                data-testid="conversion-preview-loading"
              >
                Loading conversion preview…
              </div>
            )}

            {hasChanged && !previewLoading && previewError && (
              <div
                className="rounded-xl border border-error/30 bg-error/5 px-4 py-3 text-sm text-error"
                role="alert"
                data-testid="conversion-preview-error"
              >
                Conversion preview unavailable: {previewError}
              </div>
            )}

            {hasChanged && !previewLoading && !previewError && preview && (
              <div
                className={`rounded-xl border px-4 py-3 text-sm space-y-1.5 ${
                  preview.eligible && preview.destinationDecimals !== null
                    ? 'border-outline-variant/20 bg-surface-container-low'
                    : 'border-error/30 bg-error/5 text-error'
                }`}
                data-testid="conversion-preview"
              >
                <div className="flex items-center justify-between">
                  <span className="text-on-surface-variant">Eligibility</span>
                  <span className="font-semibold">
                    {preview.eligible && preview.destinationDecimals !== null
                      ? 'Eligible'
                      : 'Ineligible'}
                  </span>
                </div>
                {preview.eligible && preview.destinationDecimals !== null ? (
                  <>
                    <div className="flex items-center justify-between">
                      <span className="text-on-surface-variant">Destination decimals</span>
                      <span className="font-mono font-medium" data-testid="preview-decimals">
                        {preview.destinationDecimals}
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-on-surface-variant">Resulting amount</span>
                      <span className="font-mono font-semibold" data-testid="preview-amount">
                        {formatTokenAmount(preview.faceValue, {
                          symbol: selectedSymbol,
                          decimals: preview.destinationDecimals,
                        })}
                      </span>
                    </div>
                  </>
                ) : (
                  <p role="alert" data-testid="conversion-ineligible-reason">
                    This destination token is not eligible for conversion (missing allowlist
                    approval or registered decimals).
                  </p>
                )}
              </div>
            )}

            {error && (
              <p className="text-sm text-error" role="alert">
                {error}
              </p>
            )}
          </div>

          <div className="flex justify-end gap-3 px-6 py-4 border-t border-surface-dim">
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl border border-outline-variant/20 px-4 py-2 text-sm font-medium hover:bg-surface-container-high transition-colors"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleSubmit}
              disabled={!canConfirm}
              className="rounded-xl bg-primary px-4 py-2 text-sm font-medium text-white hover:opacity-90 transition-opacity disabled:opacity-40 disabled:cursor-not-allowed"
              data-testid="confirm-change-token"
            >
              {loading ? 'Confirming…' : 'Confirm Change'}
            </button>
          </div>
        </div>
      </Dialog>
      {signingModal}
    </>
  );
}
