import api from "@/api/api";
import type { ModelAccount, ModelProfile } from "@/api/client/api";
import { withTransientRetry } from "@/lib/apiRetry";

export async function fetchAccount(): Promise<ModelAccount> {
  return (await withTransientRetry(() => api.Client.accountsApi.apiV1AccountsCurrentGet())).data as ModelAccount;
}

export async function fetchProfiles(): Promise<ModelProfile[]> {
  return (await withTransientRetry(() => api.Client.profilesApi.apiV1ProfilesGet())).data as ModelProfile[];
}
