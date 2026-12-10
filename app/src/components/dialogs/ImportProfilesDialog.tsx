import { useState, useEffect, useCallback } from 'react';
import { AlertTriangle, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import {
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    DialogDescription,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { DialogBody, DialogActions } from '@/components/dialogs/DialogLayout';
import FileDropzone from '@/components/FileDropzone';
import { MultiSelectProfileList } from '@/components/MultiSelectProfileList';
import { useAppStore } from '@/store/general';
import VerifyIdentityFields, { type IdentityVerification } from '@/components/dialogs/VerifyIdentityFields';
import { useIdentityVerification } from '@/hooks/useIdentityVerification';
import { useProfileImport } from '@/hooks/useProfileImport';
import { beginProfileImportReauth } from '@/lib/webauthn';
import { cn } from '@/lib/utils';
import { importErrorMessage, isReauthError } from '@/lib/importExportErrors';
import { identityRefusalMessage } from '@/lib/authToasts';
import { ReauthCodeUsedError } from '@/lib/reauth';
import API from '@/api/api';
import type { ModelExportEnvelope } from '@/api/client/api';
import { importedCollection } from '@/components/data-collection/model';

export interface ImportProfilesDialogProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
}

type Step = 'pick' | 'confirm' | 'results';

const MAX_PROFILES = 100;
const MAX_VISIBLE_WARNINGS = 10;

export default function ImportProfilesDialog({ open, onOpenChange }: ImportProfilesDialogProps) {
    const account = useAppStore(s => s.account);
    const currentProfileCount = useAppStore(s => s.profiles.length);
    const setProfiles = useAppStore(s => s.setProfiles);
    const restoreActiveProfile = useAppStore(s => s.restoreActiveProfile);

    const [step, setStep] = useState<Step>('pick');
    const [parsedPayload, setParsedPayload] = useState<ModelExportEnvelope | null>(null);
    const [selectedIds, setSelectedIds] = useState<string[]>([]);
    const [fileError, setFileError] = useState<string | null>(null);
    const [importError, setImportError] = useState<string | null>(null);

    const { verification, onChange: setVerification, passkeyResetKey, codeResetKey, requestFailed, reauthToken } = useIdentityVerification(open);
    const onVerificationChange = useCallback((v: IdentityVerification | null) => {
        setVerification(v);
        setImportError(null);
    }, [setVerification]);

    const { importProfiles, isImporting, result, reset: resetHook } = useProfileImport();

    const resetAllState = useCallback(() => {
        setStep('pick');
        setParsedPayload(null);
        setSelectedIds([]);
        setFileError(null);
        setImportError(null);
        resetHook();
    }, [resetHook]);

    useEffect(() => {
        if (!open) {
            resetAllState();
        }
    }, [open, resetAllState]);

    const handleOpenChange = (next: boolean) => {
        if (!next) {
            resetAllState();
        }
        onOpenChange(next);
    };

    // ---------------------------------------------------------------------------
    // Step 1 — file parsing
    // ---------------------------------------------------------------------------

    const handleFileAccepted = (file: File) => {
        setFileError(null);
        const reader = new FileReader();
        reader.onload = () => {
            try {
                const text = reader.result as string;
                const parsed: unknown = JSON.parse(text);
                if (
                    typeof parsed !== 'object' ||
                    parsed === null ||
                    (parsed as Record<string, unknown>)['schemaVersion'] !== 1 ||
                    (parsed as Record<string, unknown>)['kind'] !== 'moddns-export' ||
                    !Array.isArray((parsed as Record<string, unknown>)['profiles']) ||
                    ((parsed as Record<string, unknown>)['profiles'] as unknown[]).length === 0
                ) {
                    setFileError('Invalid export file. Expected a moddns-export JSON with at least one profile.');
                    return;
                }
                const payload = parsed as ModelExportEnvelope;
                setParsedPayload(payload);
                setSelectedIds(payload.profiles.map((_, i) => i.toString()));
                setStep('confirm');
            } catch {
                setFileError('Could not parse the file. Make sure it is a valid moddns export JSON.');
            }
        };
        reader.onerror = () => {
            setFileError('Could not read the file. Please try again.');
        };
        reader.readAsText(file);
    };

    const handleFileRejected = (reason: string) => {
        setFileError(reason);
    };

    // ---------------------------------------------------------------------------
    // Step 2 — reauth + submit
    // ---------------------------------------------------------------------------

    const selectedIndices = selectedIds.map(id => parseInt(id, 10));
    const selectedCount = selectedIndices.length;
    const wouldExceedCap = currentProfileCount + selectedCount > MAX_PROFILES;
    // I26: the selected profiles that start collecting data as soon as they are imported.
    const collecting = parsedPayload
        ? [...selectedIndices].sort((a, b) => a - b).flatMap(i => {
              const p = parsedPayload.profiles[i];
              const what = p ? importedCollection(p.settings) : null;
              return what ? [{ index: i, name: p.name, what }] : [];
          })
        : [];
    const remaining = MAX_PROFILES - currentProfileCount;

    const isSubmitDisabled =
        selectedCount === 0 ||
        wouldExceedCap ||
        !verification ||
        isImporting;

    const handleImport = async () => {
        if (!parsedPayload || isSubmitDisabled || !verification) return;

        setImportError(null);

        const filteredProfiles = selectedIndices
            .filter(i => i >= 0 && i < parsedPayload.profiles.length)
            .map(i => parsedPayload.profiles[i]);

        const filteredPayload: ModelExportEnvelope = {
            ...parsedPayload,
            profiles: filteredProfiles,
        };

        try {
            await importProfiles({
                payload: filteredPayload,
                reauthToken: () => reauthToken('profile_import'),
            });
            setStep('results');
        } catch (err) {
            requestFailed(err);
            const axiosError = err as { response?: { status?: number; data?: { error?: string } } };
            const status = axiosError.response?.status;
            const serverError = axiosError.response?.data?.error;

            // Identity check failures surface as a toast from the hook; only other
            // errors also get an inline message in the dialog.
            const identityFailure = err instanceof ReauthCodeUsedError || !!identityRefusalMessage(serverError)
                || (status === 400 && isReauthError(serverError));
            if (!identityFailure) {
                setImportError(importErrorMessage(status, serverError));
            }
        }
    };

    // ---------------------------------------------------------------------------
    // Step 3 — results
    // ---------------------------------------------------------------------------

    const handleDone = async () => {
        const importedCount = result?.createdProfileIds.length ?? 0;
        const warningCount = result?.warnings.length ?? 0;

        try {
            const response = await API.Client.profilesApi.apiV1ProfilesGet();
            const refreshed = response.data;
            setProfiles(refreshed);
            restoreActiveProfile(refreshed);
        } catch {
            // Non-fatal: store will be refreshed on next navigation
        }

        if (warningCount > 0) {
            toast.warning(`Imported with ${warningCount} warning${warningCount === 1 ? '' : 's'} — review the results`);
        } else {
            toast.success(`Imported ${importedCount} profile${importedCount === 1 ? '' : 's'}`);
        }

        handleOpenChange(false);
    };

    // ---------------------------------------------------------------------------
    // Derived profile list for MultiSelectProfileList (Step 2)
    // ---------------------------------------------------------------------------

    const profileListItems =
        parsedPayload?.profiles.map((p, i) => ({
            id: i.toString(),
            name: p.name,
        })) ?? [];

    // ---------------------------------------------------------------------------
    // Warning row helpers (Step 3)
    // ---------------------------------------------------------------------------

    const isIdnWarning = (warning: string): boolean =>
        warning.includes('internationalized domain');

    // ---------------------------------------------------------------------------
    // Reauth section (shared between Step 2 rendering)
    // ---------------------------------------------------------------------------

    const renderReauthSection = () => (
        <div className="space-y-3">
            <p className="font-mono font-bold text-[var(--tailwind-colors-rdns-600)] uppercase tracking-wider text-sm">
                Verification
            </p>

            <VerifyIdentityFields
                account={account ?? null}
                open={open}
                beginPasskeyReauth={beginProfileImportReauth}
                onChange={onVerificationChange}
                passkeyResetKey={passkeyResetKey}
                codeResetKey={codeResetKey}
                onSubmit={() => void handleImport()}
                codeTestId="import-code"
                disabled={isImporting}
            />

            {importError !== null && (
                <p data-testid="reauth-error" className="text-sm text-[var(--tailwind-colors-red-400)]" role="alert">
                    {importError}
                </p>
            )}
        </div>
    );

    // ---------------------------------------------------------------------------
    // Render
    // ---------------------------------------------------------------------------

    const dialogTitleText =
        step === 'pick'
            ? 'Import profiles'
            : step === 'confirm'
              ? 'Select profiles to import'
              : `Import complete — ${result?.createdProfileIds.length ?? 0} profile${(result?.createdProfileIds.length ?? 0) === 1 ? '' : 's'} restored`;

    const dialogDescriptionText =
        step === 'pick'
            ? 'Select an export file (.moddns.json).'
            : step === 'confirm'
              ? 'Choose which profiles to import and verify your identity.'
              : 'The following profiles were created in your account.';

    return (
        <Dialog open={open} onOpenChange={handleOpenChange}>
            <DialogContent
                data-testid="import-dialog"
                className={cn(
                    'w-full max-w-[calc(100vw-2rem)] sm:max-w-[520px]',
                    'border-[var(--tailwind-colors-slate-600)] p-0',
                    'transition-opacity duration-200',
                    '[&_[data-slot=dialog-close]_svg]:text-[var(--tailwind-colors-rdns-600)]'
                )}
            >
                <DialogHeader className="p-6 space-y-1.5">
                    <DialogTitle className="text-lg font-semibold text-[var(--tailwind-colors-slate-50)] tracking-[-0.45px] leading-[18px] font-['Roboto_Flex-SemiBold',Helvetica] mt-[-1px]">
                        {dialogTitleText}
                    </DialogTitle>
                    <DialogDescription className="text-sm font-normal text-[var(--tailwind-colors-slate-400)] font-['Roboto_Flex-Regular',Helvetica] leading-5">
                        {dialogDescriptionText}
                    </DialogDescription>
                </DialogHeader>

                {/* ============================================================
                    Step 1 — File pick
                ============================================================ */}
                {step === 'pick' && (
                    <>
                        <DialogBody className="space-y-4">
                            <FileDropzone
                                data-testid="import-dropzone"
                                accept=".moddns.json,.json,application/json"
                                maxBytes={5 * 1024 * 1024}
                                onFileAccepted={handleFileAccepted}
                                onFileRejected={handleFileRejected}
                                label="Drop a .moddns.json file here, or click to browse"
                            />
                            {fileError !== null && (
                                <p className="text-sm text-[var(--tailwind-colors-red-400)]" role="alert">
                                    {fileError}
                                </p>
                            )}
                        </DialogBody>
                        <DialogActions>
                            <Button
                                variant="cancel"
                                size="lg"
                                className="flex-1 min-w-32 font-medium"
                                onClick={() => handleOpenChange(false)}
                            >
                                Cancel
                            </Button>
                        </DialogActions>
                    </>
                )}

                {/* ============================================================
                    Step 2 — Select & confirm + reauth
                ============================================================ */}
                {step === 'confirm' && parsedPayload !== null && (
                    <>
                        <DialogBody className="space-y-6">
                            {/* Section: Profile selection */}
                            <div className="space-y-3">
                                <p className="font-mono font-bold text-[var(--tailwind-colors-rdns-600)] uppercase tracking-wider text-sm">
                                    Profile selection
                                </p>
                                <MultiSelectProfileList
                                    profiles={profileListItems}
                                    selectedIds={selectedIds}
                                    onChange={setSelectedIds}
                                    emptyText="No profiles found in the export file."
                                />
                            </div>

                            {/* Cap warning */}
                            {wouldExceedCap && (
                                <div
                                    className="flex items-start gap-3 rounded-lg border border-yellow-500/30 bg-yellow-500/10 px-4 py-3"
                                    role="alert"
                                >
                                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-yellow-600 dark:text-yellow-400" />
                                    <p className="text-sm text-yellow-800 dark:text-yellow-200">
                                        Selecting {selectedCount} profile{selectedCount === 1 ? '' : 's'} would exceed the{' '}
                                        {MAX_PROFILES}-profile limit. You have room for {remaining > 0 ? remaining : 0} more.
                                        Deselect some profiles to continue.
                                    </p>
                                </div>
                            )}

                            {collecting.length > 0 && (
                                <div
                                    data-testid="import-data-collection-warning"
                                    role="note"
                                    className="flex items-start gap-3 rounded-lg border border-yellow-500/30 bg-yellow-500/10 px-4 py-3"
                                >
                                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-yellow-600 dark:text-yellow-400" aria-hidden />
                                    <div className="space-y-2 text-sm text-yellow-800 dark:text-yellow-200">
                                        <p className="font-semibold">Data collection starts on import</p>
                                        <p>These profiles start collecting as soon as they are imported. You can turn it off in each profile's Settings.</p>
                                        <ul className="list-disc space-y-1 pl-5">
                                            {collecting.map(c => (
                                                <li key={c.index}>
                                                    <span className="font-semibold">{c.name}</span>: {c.what}.
                                                </li>
                                            ))}
                                        </ul>
                                    </div>
                                </div>
                            )}
                            {/* Reauth */}
                            {renderReauthSection()}
                        </DialogBody>

                        <DialogActions>
                            <Button
                                variant="cancel"
                                size="lg"
                                className="flex-1 min-w-32 font-medium"
                                onClick={() => {
                                    setParsedPayload(null);
                                    setSelectedIds([]);
                                    setFileError(null);
                                    setImportError(null);
                                    setStep('pick');
                                }}
                                disabled={isImporting}
                            >
                                Back
                            </Button>
                            <Button
                                variant="cancel"
                                size="lg"
                                className="flex-1 min-w-32 font-medium"
                                onClick={() => handleOpenChange(false)}
                                disabled={isImporting}
                            >
                                Cancel
                            </Button>
                            <Button
                                data-testid="import-submit-btn"
                                variant="default"
                                size="lg"
                                className="flex-1 min-w-32 bg-[var(--tailwind-colors-rdns-600)] text-[var(--tailwind-colors-slate-900)] hover:!bg-[var(--tailwind-colors-rdns-800)]"
                                onClick={() => void handleImport()}
                                disabled={isSubmitDisabled}
                            >
                                {isImporting ? (
                                    <span className="flex items-center gap-2">
                                        <Loader2 className="animate-spin" />
                                        Importing...
                                    </span>
                                ) : (
                                    'Import profiles'
                                )}
                            </Button>
                        </DialogActions>
                    </>
                )}

                {/* ============================================================
                    Step 3 — Results
                ============================================================ */}
                {step === 'results' && result !== null && (
                    <>
                        <DialogBody data-testid="import-results-step" className="space-y-6">
                            {/* Created profiles list */}
                            <div className="space-y-3">
                                <p className="font-mono font-bold text-[var(--tailwind-colors-rdns-600)] uppercase tracking-wider text-sm">
                                    Created profiles
                                </p>
                                {result.createdProfileIds.length === 0 ? (
                                    <p className="text-sm text-[var(--tailwind-colors-slate-400)]">
                                        No profiles were created.
                                    </p>
                                ) : (
                                    <ul className="flex flex-col gap-1.5 max-h-72 overflow-y-auto pr-1">
                                        {result.createdProfileIds.map((id, idx) => {
                                            // createdProfileNames is parallel to createdProfileIds
                                            // (spec I19b). The name reflects any I24 collision
                                            // rename, so it's what the user will see in the profile
                                            // list. Fall back to "(unnamed)" if the backend omitted
                                            // the name — shouldn't happen, but avoids a blank label.
                                            const name = result.createdProfileNames[idx] ?? '(unnamed)';
                                            return (
                                                <li
                                                    key={id}
                                                    data-testid="created-profile-row"
                                                    className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-md bg-[var(--tailwind-colors-slate-800)] px-3 py-2 text-sm"
                                                >
                                                    <span className="flex items-center gap-2 min-w-0">
                                                        <span className="font-mono text-[var(--tailwind-colors-rdns-600)] text-xs">
                                                            ID:
                                                        </span>
                                                        <span
                                                            data-testid="created-profile-id"
                                                            className="font-mono text-[var(--tailwind-colors-slate-200)] truncate"
                                                        >
                                                            {id}
                                                        </span>
                                                    </span>
                                                    <span className="flex items-center gap-2 min-w-0">
                                                        <span className="font-mono text-[var(--tailwind-colors-rdns-600)] text-xs">
                                                            Name:
                                                        </span>
                                                        <span
                                                            data-testid="created-profile-name"
                                                            className="text-[var(--tailwind-colors-slate-200)] truncate"
                                                        >
                                                            {name}
                                                        </span>
                                                    </span>
                                                </li>
                                            );
                                        })}
                                    </ul>
                                )}
                            </div>

                            {/* Warnings section */}
                            {result.warnings.length > 0 && (
                                <div className="space-y-3">
                                    <p className="font-mono font-bold text-[var(--tailwind-colors-rdns-600)] uppercase tracking-wider text-sm">
                                        Warnings
                                    </p>
                                    <ul className="flex flex-col gap-2 max-h-60 overflow-y-auto pr-1">
                                        {result.warnings.slice(0, MAX_VISIBLE_WARNINGS).map((warning, idx) => {
                                            const idn = isIdnWarning(warning);
                                            return (
                                                <li
                                                    key={idx}
                                                    data-testid={idn ? 'idn-warning-row' : 'generic-warning-row'}
                                                    className={cn(
                                                        'flex items-start gap-3 rounded-lg border px-4 py-3',
                                                        idn
                                                            ? 'border-yellow-500/30 bg-yellow-500/10'
                                                            : 'border-[var(--tailwind-colors-slate-600)] bg-[var(--tailwind-colors-slate-800)]'
                                                    )}
                                                >
                                                    <AlertTriangle
                                                        className={cn(
                                                            'mt-0.5 h-4 w-4 shrink-0',
                                                            idn
                                                                ? 'text-yellow-600 dark:text-yellow-400'
                                                                : 'text-[var(--tailwind-colors-slate-400)]'
                                                        )}
                                                    />
                                                    <p
                                                        className={cn(
                                                            'text-sm break-words min-w-0',
                                                            idn
                                                                ? 'text-yellow-800 dark:text-yellow-200'
                                                                : 'text-[var(--tailwind-colors-slate-300)]'
                                                        )}
                                                    >
                                                        {warning}
                                                    </p>
                                                </li>
                                            );
                                        })}
                                    </ul>
                                    {result.warnings.length > MAX_VISIBLE_WARNINGS && (
                                        <p data-testid="warnings-overflow-summary" className="text-xs text-[var(--tailwind-colors-slate-400)]">
                                            +{result.warnings.length - MAX_VISIBLE_WARNINGS} more warning{result.warnings.length - MAX_VISIBLE_WARNINGS === 1 ? '' : 's'}
                                        </p>
                                    )}
                                </div>
                            )}
                        </DialogBody>

                        <DialogActions>
                            <Button
                                data-testid="import-done-btn"
                                variant="default"
                                size="lg"
                                className="flex-1 min-w-32 bg-[var(--tailwind-colors-rdns-600)] text-[var(--tailwind-colors-slate-900)] hover:!bg-[var(--tailwind-colors-rdns-800)]"
                                onClick={() => void handleDone()}
                            >
                                Done
                            </Button>
                        </DialogActions>
                    </>
                )}
            </DialogContent>
        </Dialog>
    );
}
