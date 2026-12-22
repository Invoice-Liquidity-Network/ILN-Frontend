import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { useWallet } from '@/context/WalletContext';
import { useTransaction } from '@/hooks/useTransaction';
import { Trans, useTranslation } from 'react-i18next';
import TokenSelector, { TokenAmount } from './TokenSelector';
import { useApprovedTokens } from '@/hooks/useApprovedTokens';
import { useFocusTrap } from '@/hooks/useFocusTrap';
import {
  buildApproveTokenTransaction,
  fundInvoice,
  getFeeTiers,
  getMinPayerReputation,
  getPayerScore,
  getRemainingFundingAmount,
  getTokenAllowance,
  Invoice,
  InvoiceStateChangedError,
  preflightInvoiceState,
  submitSignedTransaction,
} from '@/utils/soroban';
import { formatTokenAmount, calculateYield } from '@/utils/format';
import { PayerScoreResult } from '@/utils/soroban';
import { formatBpsPercent } from '@/utils/locale-number';
import { fetchProtocolParameters } from '@/utils/governance';
import { NEXT_PUBLIC_ORACLE_ENABLED } from '@/constants';
import { useLPSettings } from '@/hooks/useLPSettings';
import { effectiveFeeBps, selectFeeTier, type FeeTier } from '@/utils/feeTiers';
import { mapFundingError } from '@/utils/fundingErrors';
import FieldTooltip from './FieldTooltip';
import { trackFunnelStep } from '@/lib/funnel-tracking';

type FundingStep = 'approve' | 'fund';

/** Format base-unit bigint into an exact plain decimal string for numeric inputs (no Number precision loss). */
function formatBaseUnitsToInput(amount: bigint, decimals: number): string {
  if (amount <= 0n) return '0';
  if (decimals <= 0) return amount.toString();
  const divisor = 10n ** BigInt(decimals);
  const whole = amount / divisor;
  const fraction = amount % divisor;
  if (fraction === 0n) return whole.toString();
  const fracStr = fraction.toString().padStart(decimals, '0').replace(/0+$/, '');
  return `${whole.toString()}.${fracStr}`;
}

/** Parse a user decimal string into bigint base units without floating-point arithmetic. */
function parseInputToBaseUnits(raw: string, decimals: number): bigint | null {
  const trimmed = raw.trim().replace(/,/g, '');
  if (!trimmed || !/^\d+(?:\.\d*)?$/.test(trimmed)) return null;
  const [wholePart, fracPart = ''] = trimmed.split('.');
  if (fracPart.length > decimals) return null;
  const paddedFrac = fracPart.padEnd(decimals, '0');
  return BigInt(wholePart || '0') * 10n ** BigInt(decimals) + BigInt(paddedFrac || '0');
}

/** Integer funding completion percentage in [0, 100] using bigint arithmetic. */
function computeFundedPercent(amount: bigint, funded: bigint): number {
  if (amount <= 0n) return 0;
  if (funded >= amount) return 100;
  if (funded <= 0n) return 0;
  return Number((funded * 100n) / amount);
}

interface FundConfirmModalProps {
  invoice: Invoice | null;
  onClose: () => void;
  onSuccess: () => void;
  payerScore?: PayerScoreResult | null;
}

export default function FundConfirmModal({
  invoice,
  onClose,
  onSuccess,
  payerScore,
}: FundConfirmModalProps) {
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage;
  const { address } = useWallet();
  const { execute, loading: txLoading, signingModal } = useTransaction();
  const isApproving = txLoading; // or more specific state if needed
  const isFunding = txLoading;
  const { tokens, tokenMap, defaultToken } = useApprovedTokens();
  const [isCheckingAllowance, setIsCheckingAllowance] = useState(true);
  const [allowance, setAllowance] = useState<bigint | null>(null);
  const [fundingError, setFundingError] = useState<string | null>(null);
  const [faqExpanded, setFaqExpanded] = useState(false);
  const defaultSelectedTokenId = invoice?.token ?? defaultToken?.contractId ?? null;
  const [selectedTokenId, setSelectedTokenId] = useState<string | null>(defaultSelectedTokenId);
  const selectedTokenIdToUse = selectedTokenId ?? defaultSelectedTokenId;
  const [renderedAtSeconds] = useState(() => Date.now() / 1000);
  const [protocolFeeBps, setProtocolFeeBps] = useState<number | null>(null);
  const [feeTiers, setFeeTiers] = useState<FeeTier[] | null>(null);
  const [feeStatus, setFeeStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [minReputation, setMinReputation] = useState<number | null>(null);
  const [fetchedPayerScore, setFetchedPayerScore] = useState<PayerScoreResult | null>(null);
  const { settings, updateSettings } = useLPSettings();
  const oracleEnabled =
    NEXT_PUBLIC_ORACLE_ENABLED || process.env.NEXT_PUBLIC_ORACLE_ENABLED === 'true';
  const requireOracleVerification = settings.requireOracleVerification ?? false;
  const effectivePayerScore = payerScore ?? fetchedPayerScore;
  const modalRef = useFocusTrap<HTMLDivElement>(true, onClose);

  const selectedToken = useMemo(() => {
    return selectedTokenIdToUse ? tokenMap.get(selectedTokenIdToUse) || null : null;
  }, [selectedTokenIdToUse, tokenMap]);

  const isTokenMismatch = !!(
    invoice &&
    selectedTokenIdToUse &&
    invoice.token &&
    selectedTokenIdToUse !== invoice.token
  );

  const selectedInvoiceToken = invoice
    ? (tokenMap.get(invoice.token ?? defaultToken?.contractId ?? '') ?? defaultToken ?? null)
    : null;

  const tokenDecimals = selectedToken?.decimals ?? selectedInvoiceToken?.decimals ?? 7;
  const amountFunded = invoice?.amount_funded ?? 0n;
  const remainingAmount = invoice ? getRemainingFundingAmount(invoice) : 0n;
  const fundedPercent = invoice ? computeFundedPercent(invoice.amount, amountFunded) : 0;
  const isPartiallyFunded =
    !!invoice && (invoice.status === 'PartiallyFunded' || (amountFunded > 0n && remainingAmount > 0n));
  const isFullyFunded = !!invoice && remainingAmount === 0n;

  const [fundingAmountInput, setFundingAmountInput] = useState<string>(() =>
    invoice ? formatBaseUnitsToInput(getRemainingFundingAmount(invoice), tokenDecimals) : ''
  );

  useEffect(() => {
    if (!invoice) return;
    setFundingAmountInput(
      formatBaseUnitsToInput(getRemainingFundingAmount(invoice), tokenDecimals)
    );
  }, [invoice?.id, invoice?.amount, invoice?.amount_funded, tokenDecimals]);

  const parsedFundingAmount = useMemo(
    () => parseInputToBaseUnits(fundingAmountInput, tokenDecimals),
    [fundingAmountInput, tokenDecimals]
  );

  const amountValidationError = useMemo(() => {
    if (!invoice) return null;
    if (remainingAmount <= 0n) {
      return 'This invoice is already fully funded.';
    }
    if (parsedFundingAmount === null || parsedFundingAmount <= 0n) {
      return 'Enter a valid funding amount greater than 0.';
    }
    if (parsedFundingAmount > remainingAmount) {
      const formattedRemaining = selectedInvoiceToken
        ? formatTokenAmount(remainingAmount, selectedInvoiceToken, locale)
        : remainingAmount.toString();
      return `Funding amount exceeds the remaining unfunded balance (${formattedRemaining}).`;
    }
    return null;
  }, [invoice, locale, parsedFundingAmount, remainingAmount, selectedInvoiceToken]);

  const effectiveFundingAmount =
    parsedFundingAmount !== null && parsedFundingAmount > 0n && parsedFundingAmount <= remainingAmount
      ? parsedFundingAmount
      : remainingAmount;

  const refreshAllowance = useCallback(
    async (inv: Invoice, walletAddress: string) => {
      setIsCheckingAllowance(true);
      setFundingError(null);

      try {
        const nextAllowance = await getTokenAllowance({
          owner: walletAddress,
          tokenId: inv.token ?? defaultToken?.contractId,
        });
        setAllowance(nextAllowance);
      } catch (error) {
        const message =
          error instanceof Error ? error.message : t('moneyFlows.fund.allowanceFailed');
        setFundingError(message);
      } finally {
        setIsCheckingAllowance(false);
      }
    },
    [defaultToken, t]
  );

  useEffect(() => {
    let mounted = true;
    async function loadFee() {
      try {
        if (typeof getFeeTiers !== 'function') throw new Error();
        const tiers = await getFeeTiers();
        let flatFeeBps = 0;
        if (tiers.length === 0) {
          const params = await fetchProtocolParameters();
          if (params.feeRateBps === undefined || params.feeRateBps === null) {
            throw new Error();
          }
          flatFeeBps = params.feeRateBps;
        }
        if (mounted) {
          setFeeTiers(tiers);
          setProtocolFeeBps(flatFeeBps);
          setFeeStatus('ready');
        }
      } catch {
        if (mounted) {
          setFeeTiers(null);
          setProtocolFeeBps(null);
          setFeeStatus('error');
        }
      }
    }
    void loadFee();
    return () => {
      mounted = false;
    };
  }, []);

  useEffect(() => {
    if (typeof getMinPayerReputation !== 'function') return;
    let mounted = true;
    getMinPayerReputation()
      .then((min) => {
        if (mounted) setMinReputation(min);
      })
      .catch(() => {
        if (mounted) setMinReputation(null);
      });
    return () => {
      mounted = false;
    };
  }, []);

  useEffect(() => {
    if (!invoice || payerScore !== undefined || typeof getPayerScore !== 'function') return;
    let mounted = true;
    getPayerScore(invoice.payer)
      .then((score) => {
        if (mounted) setFetchedPayerScore(score);
      })
      .catch(() => {
        if (mounted) setFetchedPayerScore(null);
      });
    return () => {
      mounted = false;
    };
  }, [invoice, payerScore]);

  useEffect(() => {
    if (!invoice || !address) return;
    trackFunnelStep('lp_funding', 'started', {
      token: selectedToken?.symbol ?? 'USDC',
      invoiceId: invoice.id.toString(),
    });
    const inv = invoice;
    const walletAddress = address;

    async function fetchAllowance() {
      await refreshAllowance(inv, walletAddress);
    }

    void fetchAllowance();
  }, [address, refreshAllowance, invoice, selectedToken?.symbol]);

  if (!invoice) return null;

  const requiredAmount = effectiveFundingAmount;
  const appliedFeeBps =
    feeStatus === 'ready' && feeTiers
      ? effectiveFeeBps(requiredAmount, feeTiers, protocolFeeBps ?? 0)
      : null;
  const appliedTier = feeTiers ? selectFeeTier(requiredAmount, feeTiers) : null;
  const discountYield = calculateYield(requiredAmount, invoice.discount_rate);
  const protocolFeeAmount =
    appliedFeeBps === null ? 0n : (discountYield * BigInt(appliedFeeBps)) / 10000n;
  const reputationScore = effectivePayerScore?.score;
  const belowMinReputation =
    minReputation !== null && reputationScore !== undefined && reputationScore < minReputation;
  const feeUnavailable = feeStatus === 'error';
  const needsApproval = allowance === null || allowance < requiredAmount;
  const currentStep: FundingStep =
    allowance !== null && allowance >= requiredAmount ? 'fund' : 'approve';

  const approveToken = async () => {
    if (!address || !selectedInvoiceToken || amountValidationError || requiredAmount <= 0n) return;
    setFundingError(null);
    trackFunnelStep('lp_funding', 'allowance_requested', {
      token: selectedToken?.symbol || 'token',
    });

    const result = await execute(
      async (signTx) => {
        const tx = await buildApproveTokenTransaction({
          owner: address,
          amount: requiredAmount,
          tokenId: selectedTokenId || invoice.token || '',
        });
        return submitSignedTransaction({ tx, signTx });
      },
      {
        expectedAction: 'approve',
        idempotencyKey: `approve:${invoice.id.toString()}:${address}:${requiredAmount.toString()}`,
        invoiceToken: selectedToken ?? selectedInvoiceToken ?? undefined,
        title: t('moneyFlows.fund.approvingTitle', {
          symbol: selectedToken?.symbol || t('moneyFlows.common.token'),
        }),
        pendingMessage: t('moneyFlows.common.waitingSignature'),
        successTitle: t('moneyFlows.fund.approvedTitle', {
          symbol: selectedToken?.symbol || t('moneyFlows.common.token'),
        }),
        successMessage: t('moneyFlows.fund.approvedMessage', {
          amount: formatTokenAmount(requiredAmount, selectedToken || selectedInvoiceToken!, locale),
        }),
      }
    );

    if (!result.ok) {
      if (result.kind !== 'cancelled') {
        trackFunnelStep('lp_funding', 'failed', {
          step: 'approve',
          reason: result.error,
        });
        setFundingError(result.error);
      }
      return;
    }

    trackFunnelStep('lp_funding', 'allowance_approved', {
      token: selectedToken?.symbol || 'token',
    });
    await refreshAllowance(invoice, address);
  };

  const confirmFunding = async () => {
    if (!address || amountValidationError || requiredAmount <= 0n) return;
    setFundingError(null);
    trackFunnelStep('lp_funding', 'deposit_sign_requested', {
      token: selectedToken?.symbol || 'token',
      invoiceId: invoice.id.toString(),
    });

    let preflightedInvoice: Invoice;
    try {
      preflightedInvoice = await preflightInvoiceState(invoice);
    } catch (err) {
      const message = err instanceof Error ? err.message : t('moneyFlows.fund.verifyFailed');
      trackFunnelStep('lp_funding', 'failed', { step: 'preflight', reason: message });
      setFundingError(message);
      if (err instanceof InvoiceStateChangedError) {
        onSuccess();
      }
      return;
    }

    const result = await execute(
      async (signTx) => {
        const tx = await fundInvoice(address, invoice.id, requiredAmount, {
          preflightedInvoice,
          requireOracleVerification: oracleEnabled ? requireOracleVerification : false,
        });
        return submitSignedTransaction({ tx, signTx });
      },
      {
        expectedAction: 'fund_invoice',
        invoiceToken: selectedToken ?? selectedInvoiceToken ?? undefined,
        title: t('moneyFlows.fund.funding'),
        pendingMessage: t('moneyFlows.common.waitingSignature'),
        successTitle: t('moneyFlows.fund.fundedTitle'),
        successMessage: t('moneyFlows.fund.fundedMessage'),
      }
    );

    if (result.ok) {
      trackFunnelStep('lp_funding', 'completed', {
        token: selectedToken?.symbol || 'token',
        invoiceId: invoice.id.toString(),
      });
      onSuccess();
    } else if (result.kind !== 'cancelled') {
      trackFunnelStep('lp_funding', 'failed', {
        step: 'fund',
        reason: result.error,
      });
      setFundingError(mapFundingError(result.error) ?? result.error);
    }
  };

  const tokenSymbol = selectedInvoiceToken?.symbol ?? 'USDC';

  return (
    <div
      ref={modalRef}
      className="fixed inset-0 z-[100] flex flex-col bg-surface-container-lowest overflow-y-auto animate-in fade-in duration-200"
      role="dialog"
      aria-modal="true"
      aria-labelledby="modal-title"
    >
      {signingModal}
      {/* Header with Step Tracker */}
      <div className="sticky top-0 bg-surface-container-low border-b border-surface-dim z-10 px-6 py-4 flex items-center justify-between">
        <h4 id="modal-title" className="text-xl font-bold">
          {t('moneyFlows.fund.title', { id: invoice.id.toString() })}
        </h4>

        {needsApproval && (
          <div className="flex items-center gap-4">
            <div
              className={`flex items-center gap-2 ${
                currentStep === 'approve' ? 'text-primary' : 'text-on-surface-variant line-through'
              }`}
            >
              <div
                className={`w-6 h-6 rounded-full flex items-center justify-center text-xs font-bold ${
                  currentStep === 'approve'
                    ? 'bg-primary text-surface-container-lowest'
                    : 'bg-surface-variant text-on-surface-variant'
                }`}
              >
                1
              </div>
              <span className="text-sm font-bold">{t('moneyFlows.fund.stepApprove')}</span>
            </div>
            <div className="w-12 h-px bg-surface-variant"></div>
            <div
              className={`flex items-center gap-2 ${
                currentStep === 'fund' ? 'text-primary' : 'text-on-surface-variant opacity-50'
              }`}
            >
              <div
                className={`w-6 h-6 rounded-full flex items-center justify-center text-xs font-bold ${
                  currentStep === 'fund'
                    ? 'bg-primary text-surface-container-lowest'
                    : 'bg-surface-variant text-on-surface-variant'
                }`}
              >
                2
              </div>
              <span className="text-sm font-bold">{t('moneyFlows.fund.stepFund')}</span>
            </div>
          </div>
        )}
        {!needsApproval && (
          <div className="flex items-center gap-2 text-primary">
            <div className="w-6 h-6 rounded-full flex items-center justify-center text-xs font-bold bg-primary text-surface-container-lowest">
              ✓
            </div>
            <span className="text-sm font-bold">{t('moneyFlows.fund.allowanceSufficient')}</span>
          </div>
        )}

        <button
          onClick={onClose}
          className="p-2 hover:bg-surface-variant/20 rounded-full text-on-surface-variant"
          aria-label={t('moneyFlows.common.close')}
        >
          <span className="material-symbols-outlined shrink-0">close</span>
        </button>
      </div>

      {/* Main Content Area */}
      <div className="flex-1 flex items-center justify-center p-6">
        <div className="w-full max-w-2xl bg-surface-container-lowest">
          <div className="mb-6 space-y-4">
            <TokenSelector
              label={t('moneyFlows.fund.tokenLabel')}
              value={selectedTokenId || ''}
              tokens={tokens}
              onChange={(val) => setSelectedTokenId(val)}
              showBalances
              hint={isTokenMismatch ? '' : t('moneyFlows.fund.tokenHint')}
              error={isTokenMismatch ? t('moneyFlows.fund.currencyMismatchShort') : undefined}
            />

            {(isPartiallyFunded || isFullyFunded) && (
              <div
                data-testid="funding-progress-banner"
                className="rounded-xl border border-cyan-500/25 bg-cyan-500/10 p-4 space-y-2"
              >
                <div className="flex items-center justify-between text-sm">
                  <span className="font-semibold text-cyan-900 dark:text-cyan-200">
                    Funding Progress ({fundedPercent}%)
                  </span>
                  <span className="text-xs font-medium text-cyan-800 dark:text-cyan-300">
                    {selectedInvoiceToken
                      ? `${formatTokenAmount(amountFunded, selectedInvoiceToken, locale)} / ${formatTokenAmount(invoice.amount, selectedInvoiceToken, locale)}`
                      : `${amountFunded.toString()} / ${invoice.amount.toString()} ${tokenSymbol}`}
                  </span>
                </div>
                <div
                  className="h-2 w-full rounded-full bg-cyan-200/70 dark:bg-cyan-950 overflow-hidden"
                  role="progressbar"
                  aria-valuenow={fundedPercent}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-label="Invoice funding progress"
                >
                  <div
                    className="h-full bg-cyan-600 dark:bg-cyan-400 transition-all"
                    style={{ width: `${fundedPercent}%` }}
                  />
                </div>
                <div className="flex items-center justify-between text-xs text-cyan-900/80 dark:text-cyan-200/80">
                  <span>Remaining to fund</span>
                  <span className="font-bold">
                    {selectedInvoiceToken
                      ? formatTokenAmount(remainingAmount, selectedInvoiceToken, locale)
                      : `${remainingAmount.toString()} ${tokenSymbol}`}
                  </span>
                </div>
              </div>
            )}

            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label
                  htmlFor="funding-amount-input"
                  className="text-sm font-semibold text-on-surface"
                >
                  Funding Amount ({selectedToken?.symbol || tokenSymbol})
                </label>
                {remainingAmount > 0n && (
                  <button
                    type="button"
                    onClick={() =>
                      setFundingAmountInput(
                        formatBaseUnitsToInput(remainingAmount, tokenDecimals)
                      )
                    }
                    className="text-xs font-semibold text-primary hover:underline"
                  >
                    Max remaining:{' '}
                    {selectedInvoiceToken
                      ? formatTokenAmount(remainingAmount, selectedInvoiceToken, locale)
                      : `${remainingAmount.toString()} ${tokenSymbol}`}
                  </button>
                )}
              </div>
              <input
                id="funding-amount-input"
                type="text"
                inputMode="decimal"
                value={fundingAmountInput}
                disabled={isFullyFunded || isApproving || isFunding}
                onChange={(e) => setFundingAmountInput(e.target.value)}
                aria-invalid={!!amountValidationError}
                className="w-full rounded-xl border border-outline-variant bg-surface-container-lowest px-4 py-2.5 text-base font-medium focus:border-primary focus:outline-none disabled:opacity-50"
              />
              {amountValidationError && (
                <p role="alert" className="text-xs font-medium text-error">
                  {amountValidationError}
                </p>
              )}
            </div>
          </div>

          {fundingError && (
            <div className="mb-6 rounded-xl border border-error/15 bg-error-container/70 px-4 py-3 text-sm text-on-error-container">
              {fundingError}
            </div>
          )}

          {feeUnavailable && (
            <div className="mb-6 rounded-xl border border-error/15 bg-error-container/70 px-4 py-3 text-sm text-on-error-container">
              {t('moneyFlows.fund.feeUnavailable')}
            </div>
          )}

          {belowMinReputation && (
            <div className="mb-6 rounded-xl border border-error/15 bg-error-container/70 px-4 py-3 text-sm text-on-error-container">
              {t('moneyFlows.fund.payerBelowMinimum', {
                score: reputationScore,
                min: minReputation,
              })}
            </div>
          )}

          {isTokenMismatch && (
            <div className="mb-6 rounded-xl border border-amber-500/20 bg-amber-500/10 px-4 py-4 flex items-center gap-4 text-amber-800">
              <span className="material-symbols-outlined text-amber-600">warning</span>
              <p className="text-sm font-medium">
                <Trans
                  i18nKey="moneyFlows.fund.mismatchWarning"
                  values={{
                    symbol:
                      tokenMap.get(invoice.token || '')?.symbol ||
                      t('moneyFlows.fund.anotherToken'),
                    required:
                      tokenMap.get(invoice.token || '')?.symbol ||
                      t('moneyFlows.fund.requiredToken'),
                  }}
                  components={{ b: <strong /> }}
                />
              </p>
            </div>
          )}

          {/* STEP 1 */}
          {currentStep === 'approve' && (
            <div className="animate-in slide-in-from-right-8 duration-300">
              <div className="mb-8">
                <span className="bg-primary/10 text-primary px-3 py-1 rounded-full text-sm font-bold tracking-wide">
                  {t('moneyFlows.fund.stepCount', { step: 1 })}
                </span>
                <h2 className="text-3xl font-bold mt-4 mb-2">
                  {t('moneyFlows.fund.approveToken', {
                    symbol: selectedToken?.symbol || tokenSymbol,
                  })}
                </h2>
                <p className="text-lg text-on-surface-variant">
                  {isCheckingAllowance
                    ? t('moneyFlows.fund.checkingAllowance')
                    : t('moneyFlows.fund.authorising', {
                        amount: selectedToken
                          ? formatTokenAmount(requiredAmount, selectedToken, locale)
                          : `${requiredAmount.toString()} ${tokenSymbol}`,
                      })}
                </p>
              </div>

              <div className="mb-8 border border-outline-variant/30 rounded-xl overflow-hidden">
                <button
                  onClick={() => setFaqExpanded(!faqExpanded)}
                  className="w-full px-6 py-4 flex items-center justify-between bg-surface-container-low hover:bg-surface-variant/20 transition-colors text-left"
                >
                  <span className="font-bold">{t('moneyFlows.fund.faqQuestion')}</span>
                  <span className="material-symbols-outlined">
                    {faqExpanded ? 'expand_less' : 'expand_more'}
                  </span>
                </button>
                {faqExpanded && (
                  <div className="px-6 py-4 bg-surface-container-lowest text-sm text-on-surface-variant border-t border-outline-variant/30">
                    {t('moneyFlows.fund.faqAnswer')}
                  </div>
                )}
              </div>

              <div className="flex items-center gap-4">
                <button
                  disabled={isApproving || isCheckingAllowance || !!amountValidationError || isFullyFunded}
                  onClick={approveToken}
                  className="px-8 py-4 rounded-xl font-bold text-lg bg-primary text-surface-container-lowest hover:bg-primary/90 transition-all active:scale-95 disabled:opacity-50 flex items-center justify-center gap-3 w-full"
                >
                  {isApproving ? (
                    <>
                      <span className="w-5 h-5 border-2 border-surface-container-lowest border-t-transparent rounded-full animate-spin"></span>
                      {t('moneyFlows.fund.approving')}
                    </>
                  ) : (
                    t('moneyFlows.fund.approveToken', { symbol: tokenSymbol })
                  )}
                </button>
                <button
                  onClick={onClose}
                  disabled={isApproving}
                  className="px-8 py-4 rounded-xl font-bold text-lg border border-outline-variant hover:bg-surface-dim transition-colors disabled:opacity-50"
                >
                  {t('moneyFlows.common.cancel')}
                </button>
              </div>
            </div>
          )}

          {/* STEP 2 */}
          {currentStep === 'fund' && (
            <div className="animate-in slide-in-from-right-8 duration-300">
              <div className="mb-8">
                {needsApproval ? (
                  <span className="bg-primary/10 text-primary px-3 py-1 rounded-full text-sm font-bold tracking-wide">
                    {t('moneyFlows.fund.stepCount', { step: 2 })}
                  </span>
                ) : null}
                <h2 className="text-3xl font-bold mt-4 mb-2">{t('moneyFlows.fund.fundInvoice')}</h2>
                <p className="text-lg text-on-surface-variant">{t('moneyFlows.fund.review')}</p>
              </div>

              <div className="bg-surface-container-low rounded-2xl p-6 mb-8 border border-outline-variant/20 space-y-4">
                <div className="flex justify-between items-center mb-2">
                  <div className="flex justify-between text-base flex-1">
                    <span className="text-on-surface-variant">
                      {t('moneyFlows.fund.selectedToken')}
                    </span>
                    <span className="font-bold">
                      {selectedToken?.symbol || t('moneyFlows.fund.unknownToken')}
                    </span>
                  </div>
                  {feeStatus === 'ready' && appliedFeeBps === 0 && (
                    <span className="ml-4 bg-green-100 text-green-700 text-[10px] font-bold px-2 py-0.5 rounded-full border border-green-200 uppercase tracking-wider whitespace-nowrap">
                      {t('moneyFlows.fund.zeroFee')}
                    </span>
                  )}
                </div>

                <div className="flex justify-between text-base">
                  <span className="text-on-surface-variant">{t('moneyFlows.fund.youSend')}</span>
                  <span className="font-bold text-xl">
                    {selectedInvoiceToken ? (
                      <TokenAmount
                        amount={formatTokenAmount(requiredAmount, selectedInvoiceToken, locale)}
                        token={selectedInvoiceToken}
                      />
                    ) : null}
                  </span>
                </div>
                <div className="h-px bg-surface-dim"></div>

                <div className="flex justify-between text-sm text-green-600 font-medium">
                  <span>{t('moneyFlows.fund.freelancerReceives')}</span>
                  <span className="text-base">
                    {selectedInvoiceToken ? (
                      <TokenAmount
                        amount={formatTokenAmount(
                          requiredAmount - calculateYield(requiredAmount, invoice.discount_rate),
                          selectedInvoiceToken,
                          locale
                        )}
                        token={selectedInvoiceToken}
                      />
                    ) : null}
                  </span>
                </div>

                <div className="flex justify-between text-sm">
                  <span className="text-on-surface-variant">{t('moneyFlows.fund.youReceive')}</span>
                  <span className="text-base font-bold">
                    {selectedInvoiceToken ? (
                      <TokenAmount
                        amount={formatTokenAmount(requiredAmount, selectedInvoiceToken, locale)}
                        token={selectedInvoiceToken}
                      />
                    ) : null}
                  </span>
                </div>

                <div className="flex justify-between text-sm border-t border-surface-dim pt-4">
                  <span className="text-on-surface-variant">{t('moneyFlows.fund.yourYield')}</span>
                  <span className="font-bold text-green-600 text-base">
                    {selectedInvoiceToken ? (
                      <div className="flex items-center gap-2">
                        <span>
                          {formatTokenAmount(
                            calculateYield(requiredAmount, invoice.discount_rate),
                            selectedInvoiceToken,
                            locale
                          )}{' '}
                          {selectedInvoiceToken.symbol}
                        </span>
                        <span className="bg-green-100 text-green-700 px-2 py-0.5 rounded text-xs">
                          {formatBpsPercent(invoice.discount_rate, locale)}
                        </span>
                      </div>
                    ) : null}
                  </span>
                </div>

                {feeStatus === 'ready' && appliedFeeBps !== null && appliedFeeBps > 0 && (
                  <>
                    <div className="flex justify-between text-sm">
                      <div className="flex items-center text-on-surface-variant text-sm">
                        <span>
                          {appliedTier
                            ? t('moneyFlows.fund.feeTier', {
                                bps: appliedFeeBps,
                                min: appliedTier.minAmount.toString(),
                              })
                            : t('moneyFlows.fund.protocolFee', { bps: appliedFeeBps })}
                        </span>
                        <FieldTooltip
                          content={t('moneyFlows.fund.protocolFeeTooltip')}
                          trigger={
                            <span className="material-symbols-outlined text-[16px] cursor-help">
                              info
                            </span>
                          }
                        />
                      </div>
                      <span className="font-medium text-on-surface">
                        ≈ {formatTokenAmount(protocolFeeAmount, selectedInvoiceToken!, locale)}
                      </span>
                    </div>
                    <div className="flex justify-between text-sm">
                      <span className="text-on-surface-variant">
                        {t('moneyFlows.fund.netYieldAfterFee')}
                      </span>
                      <span className="font-medium text-on-surface">
                        {selectedInvoiceToken
                          ? formatTokenAmount(
                              discountYield - protocolFeeAmount,
                              selectedInvoiceToken,
                              locale
                            )
                          : null}
                      </span>
                    </div>
                  </>
                )}

                <div className="flex justify-between text-sm border-t border-surface-dim pt-4">
                  <span className="text-on-surface-variant">
                    {t('moneyFlows.fund.daysUntilDue')}
                  </span>
                  <span className="font-bold text-on-surface">
                    {t('moneyFlows.fund.days', {
                      count: Math.max(
                        0,
                        Math.ceil((Number(invoice.due_date) - renderedAtSeconds) / 86400)
                      ),
                    })}
                  </span>
                </div>

                {effectivePayerScore !== undefined && effectivePayerScore !== null && (
                  <div className="flex justify-between text-sm">
                    <span className="text-on-surface-variant">
                      {t('moneyFlows.fund.payerReputation')}
                    </span>
                    <span className="font-bold text-on-surface">
                      {effectivePayerScore.score} / 100
                      {minReputation !== null
                        ? ` ${t('moneyFlows.fund.payerMinimum', { min: minReputation })}`
                        : ''}
                    </span>
                  </div>
                )}

                {oracleEnabled && (
                  <label className="flex items-center justify-between gap-2 text-sm">
                    <span className="text-on-surface-variant">
                      {t('moneyFlows.fund.oracleToggle')}
                    </span>
                    <input
                      type="checkbox"
                      checked={requireOracleVerification}
                      onChange={(event) =>
                        updateSettings({ requireOracleVerification: event.target.checked })
                      }
                      aria-label={t('moneyFlows.fund.oracleToggle')}
                    />
                  </label>
                )}
              </div>

              <div className="flex items-center gap-4">
                <button
                  disabled={
                    isFunding ||
                    isTokenMismatch ||
                    feeStatus !== 'ready' ||
                    feeUnavailable ||
                    belowMinReputation ||
                    !!amountValidationError ||
                    isFullyFunded
                  }
                  onClick={confirmFunding}
                  className="px-8 py-4 rounded-xl font-bold text-lg bg-primary text-surface-container-lowest hover:bg-primary/90 transition-all active:scale-95 disabled:opacity-50 flex items-center justify-center gap-3 w-full"
                >
                  {isFunding ? (
                    <>
                      <span className="w-5 h-5 border-2 border-surface-container-lowest border-t-transparent rounded-full animate-spin"></span>
                      {t('moneyFlows.fund.funding')}
                    </>
                  ) : isTokenMismatch ? (
                    t('moneyFlows.fund.currencyMismatch')
                  ) : (
                    t('moneyFlows.fund.fundInvoice')
                  )}
                </button>
                <button
                  onClick={onClose}
                  disabled={isFunding}
                  className="px-8 py-4 rounded-xl font-bold text-lg border border-outline-variant hover:bg-surface-dim transition-colors disabled:opacity-50"
                >
                  {t('moneyFlows.common.cancel')}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
