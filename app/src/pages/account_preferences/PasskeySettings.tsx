import { useState, useEffect, useRef } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Badge } from "@/components/ui/badge";
import { AlertCircle, AlertTriangle, Key, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import api from "@/api/api";
import { addPasskeyToAccount, deletePasskey, isWebAuthnSupported } from "@/lib/webauthn";
import DeletePasskeyDialog from "./DeletePasskeyDialog";
import AddPasskeyDialog from "./AddPasskeyDialog";
import type { IdentityVerification } from "@/components/dialogs/VerifyIdentityFields";
import { useAppStore } from "@/store/general";
import type { ResponsesPasskey } from "@/api/client/api";
import LoadErrorNotice from "@/components/errors/LoadErrorNotice";
import { readWithRetry } from "@/lib/apiRetry";
import { useReloadOnRetry } from "@/hooks/useReloadOnRetry";

export default function PasskeySettings() {
    const passkeys = useAppStore(state => state.passkeys);
    const setPasskeys = useAppStore(state => state.setPasskeys);
    const account = useAppStore(state => state.account);
    // Matches the API rule: the last passkey of an account without a password is its only sign-in method.
    const hasPassword = !Array.isArray(account?.auth_methods) || account.auth_methods.length === 0 || account.auth_methods.includes("password");
    const isOnlySignInMethod = !hasPassword && Array.isArray(passkeys) && passkeys.length <= 1;
    const [loading, setLoading] = useState(true);
    // The list could not be loaded; shown instead of an empty list, which would read as "no passkeys".
    const [loadFailed, setLoadFailed] = useState(false);
    const [registering, setRegistering] = useState(false);
    const [deletingId, setDeletingId] = useState<string | null>(null);
    const [webAuthnSupported, setWebAuthnSupported] = useState(false);

    // Dialog state
    const [addDialogOpen, setAddDialogOpen] = useState(false);
    const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
    const [passkeyToDelete, setPasskeyToDelete] = useState<{ id: string; name: string } | null>(null);
    // Only the latest load may write; an earlier one can finish after it.
    const loadSeq = useRef(0);

    useEffect(() => {
        // Check WebAuthn support
        setWebAuthnSupported(isWebAuthnSupported());
        loadPasskeys();
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const loadPasskeys = async () => {
        const epoch = useAppStore.getState().authEpoch;
        const seq = ++loadSeq.current;
        const current = () => seq === loadSeq.current && useAppStore.getState().authEpoch === epoch;
        setLoading(true);
        try {
            const response = await readWithRetry((options) => api.Client.authApi.apiV1WebauthnPasskeysGet(options));
            if (!current()) return;
            setPasskeys(Array.isArray(response.data) ? response.data as ResponsesPasskey[] : []);
            setLoadFailed(false);
        } catch {
            if (current()) setLoadFailed(true);
        } finally {
            if (seq === loadSeq.current) setLoading(false);
        }
    };

    useReloadOnRetry(loadFailed, () => { void loadPasskeys(); });

    const handleAddPasskey = async (verification: IdentityVerification): Promise<boolean> => {
        try {
            setRegistering(true);
            await addPasskeyToAccount(verification);
            setAddDialogOpen(false);
            toast.success("Passkey added successfully.");

            // Reload passkeys list
            await loadPasskeys();
            return true;
        } catch (err) {
            const e = err as { message?: string };
            toast.error(e?.message || "Failed to add passkey");
            return false;
        } finally {
            setRegistering(false);
        }
    };

    const handleDeletePasskey = async (passkeyId: string, passkeyName?: string) => {
        // Show confirmation dialog
        setPasskeyToDelete({
            id: passkeyId,
            name: passkeyName || passkeyId
        });
        setDeleteDialogOpen(true);
    };

    const confirmDeletePasskey = async (verification: IdentityVerification) => {
        if (!passkeyToDelete) return;

        try {
            setDeletingId(passkeyToDelete.id);
            await deletePasskey(passkeyToDelete.id, verification);
            toast.success("Passkey deleted successfully");

            // Reload passkeys list
            await loadPasskeys();
        } catch (err) {
            const e = err as { response?: { data?: { error?: string } } };
            console.error('Failed to delete passkey:', e);
            toast.error(e.response?.data?.error || "Failed to delete passkey");
        } finally {
            setDeletingId(null);
            setDeleteDialogOpen(false);
            setPasskeyToDelete(null);
        }
    };

    const formatDate = (dateString: string) => {
        return new Date(dateString).toLocaleDateString();
    };

    if (!webAuthnSupported) {
        return (
            <Card className="w-full bg-transparent dark:bg-[var(--variable-collection-surface)] border border-[var(--tailwind-colors-slate-light-300)] dark:border-transparent">
                <CardContent>
                    <div className="flex flex-col items-start gap-6 w-full">
                        <div className="flex items-center gap-2 w-full">
                            <div className="flex flex-col items-start gap-2">
                                <div className="[font-family:'Roboto_Mono-Bold',Helvetica] font-bold text-[var(--tailwind-colors-rdns-600)] text-base tracking-[0] leading-4">
                                    PASSKEYS
                                </div>
                                <div className="font-text-sm-leading-5-normal font-[number:var(--text-sm-leading-5-normal-font-weight)] text-[var(--tailwind-colors-slate-200)] text-[length:var(--text-sm-leading-5-normal-font-size)] tracking-[var(--text-sm-leading-5-normal-letter-spacing)] leading-[var(--text-sm-leading-5-normal-line-height)] [font-style:var(--text-sm-leading-5-normal-font-style)]">
                                    Manage your passkeys for secure passwordless authentication.
                                </div>
                            </div>
                        </div>
                        <div className="flex items-center gap-2 p-4 bg-[var(--tailwind-colors-slate-800)] border border-[var(--tailwind-colors-red-600)] rounded-lg">
                            <AlertCircle className="h-5 w-5 text-[var(--tailwind-colors-red-400)]" />
                            <div>
                                <p className="text-sm font-medium text-[var(--tailwind-colors-slate-50)]">
                                    Passkeys not supported
                                </p>
                                <p className="text-xs text-[var(--tailwind-colors-slate-200)]">
                                    Your browser doesn't support passkeys. Please use a modern browser with WebAuthn support.
                                </p>
                            </div>
                        </div>
                    </div>
                </CardContent>
            </Card>
        );
    }

    return (
        <Card data-testid="passkeys-card" className="w-full bg-transparent dark:bg-[var(--variable-collection-surface)] border border-[var(--tailwind-colors-slate-light-300)] dark:border-transparent">
            <CardContent>
                <div className="flex flex-col gap-6 w-full">
                    <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between w-full gap-3 sm:gap-4">
                        <div className="flex flex-col items-start gap-2 min-w-0 max-w-full">
                            <div className="[font-family:'Roboto_Mono-Bold',Helvetica] font-bold text-[var(--tailwind-colors-rdns-600)] text-base tracking-[0] leading-4">
                                PASSKEYS
                            </div>
                            <div className="font-text-sm-leading-5-normal font-[number:var(--text-sm-leading-5-normal-font-weight)] text-[var(--tailwind-colors-slate-200)] text-[length:var(--text-sm-leading-5-normal-font-size)] tracking-[var(--text-sm-leading-5-normal-letter-spacing)] leading-[var(--text-sm-leading-5-normal-line-height)] [font-style:var(--text-sm-leading-5-normal-font-style)]">
                                Manage your passkeys for secure passwordless authentication.
                            </div>
                        </div>

                        {/* Add new passkey button - right-aligned to match other sections */}
                        <Button
                            onClick={() => setAddDialogOpen(true)}
                            disabled={registering || loading || loadFailed}
                            className="h-auto min-h-11 lg:min-h-0 bg-[var(--tailwind-colors-rdns-600)] hover:bg-[var(--tailwind-colors-rdns-600)]/90 w-full sm:w-auto"
                        >
                            <Plus className="h-4 w-4 mr-2" />
                            {registering ? "Adding..." : "Add Passkey"}
                        </Button>
                    </div>
                    <div className="flex flex-col gap-5">
                        <div className="space-y-4">
                            {/* Existing passkeys list */}
                            {loading && !loadFailed ? (
                                <div className="space-y-3">
                                    {Array.from({ length: 2 }).map((_, i) => (
                                        <div
                                            key={i}
                                            className="flex flex-col sm:flex-row sm:items-center sm:justify-between p-4 border border-[var(--tailwind-colors-slate-600)] rounded-lg w-full gap-3"
                                        >
                                            <div className="flex items-center gap-3 w-full sm:w-auto">
                                                <Skeleton className="h-8 w-8 rounded-full flex-shrink-0" />
                                                <div className="space-y-1.5">
                                                    <Skeleton className="h-4 w-32" />
                                                    <Skeleton className="h-3 w-24" />
                                                </div>
                                            </div>
                                            <Skeleton className="h-9 w-20 rounded-md" />
                                        </div>
                                    ))}
                                </div>
                            ) : loadFailed ? (
                                <LoadErrorNotice
                                    data-testid="passkeys-load-error"
                                    message="We couldn't load your passkeys."
                                    role="status"
                                    retrying={loading}
                                    onRetry={() => { void loadPasskeys(); }}
                                />
                            ) : passkeys.length === 0 ? (
                                <div className="flex flex-col items-center justify-center py-3 w-full">
                                    <Key className="h-8 w-8 mx-auto mb-2 text-[var(--tailwind-colors-slate-400)]" />
                                    <p className="text-sm text-[var(--tailwind-colors-slate-200)]">
                                        No passkeys registered yet
                                    </p>
                                </div>
                            ) : (
                                <div className="space-y-3">
                                    {Array.isArray(passkeys) && passkeys.map((passkey, index) => (
                                        <div
                                            key={passkey.id || index}
                                            data-testid={`passkey-item-${passkey.id ?? index}`}
                                            className="flex flex-col sm:flex-row sm:items-center sm:justify-between p-4 border border-[var(--tailwind-colors-slate-600)] rounded-lg w-full gap-3 break-words"
                                        >
                                            <div className="flex items-center gap-3 w-full sm:w-auto">
                                                <div className="h-8 w-8 bg-[var(--tailwind-colors-rdns-600)] rounded-full flex items-center justify-center flex-shrink-0">
                                                    <Key className="h-4 w-4 text-[var(--tailwind-colors-slate-50)]" />
                                                </div>
                                                <div>
                                                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                                                        <p className="font-medium text-[var(--tailwind-colors-slate-50)] break-all">
                                                            {passkey.id || `Passkey ${index + 1}`}
                                                        </p>
                                                        {passkey.user_verified === false && (
                                                            <Badge
                                                                data-testid="passkey-needs-verification"
                                                                className="rounded border border-yellow-600 dark:border-yellow-400 bg-yellow-500/10 text-yellow-700 dark:text-yellow-300"
                                                            >
                                                                <AlertTriangle aria-hidden="true" />
                                                                Needs PIN or biometric
                                                            </Badge>
                                                        )}
                                                    </div>
                                                    {passkey.created_at && (
                                                        <div className="flex items-center gap-2 text-xs text-[var(--tailwind-colors-slate-200)]">
                                                            <span>Created: {formatDate(passkey.created_at)}</span>
                                                        </div>
                                                    )}
                                                </div>
                                            </div>

                                            <Button
                                                onClick={() => passkey.id && handleDeletePasskey(passkey.id, passkey.id)}
                                                disabled={deletingId === passkey.id || !passkey.id || isOnlySignInMethod}
                                                className="h-auto min-h-11 lg:min-h-0 flex items-center justify-center px-2 py-1.5 bg-[var(--tailwind-colors-red-600)] rounded-[var(--primitives-radius-radius-md)] gap-1 hover:bg-[var(--tailwind-colors-red-400)] w-full sm:w-auto"
                                            >
                                                <Trash2 className="h-4 w-4 text-white" />
                                                <span className="text-sm text-white">Delete</span>
                                            </Button>
                                        </div>
                                    ))}
                                    {isOnlySignInMethod && (
                                        <p className="text-xs text-[var(--tailwind-colors-slate-400)]">
                                            Set a password or add another passkey before deleting this one.
                                        </p>
                                    )}
                                </div>
                            )}
                        </div>
                    </div>
                </div>
            </CardContent>

            <AddPasskeyDialog
                open={addDialogOpen}
                onOpenChange={setAddDialogOpen}
                onConfirm={handleAddPasskey}
                loading={registering}
            />

            <DeletePasskeyDialog
                open={deleteDialogOpen}
                onOpenChange={setDeleteDialogOpen}
                onConfirm={confirmDeletePasskey}
                loading={deletingId === passkeyToDelete?.id}
                passkeyName={passkeyToDelete?.name}
            />
        </Card>
    );
}
