import api from "@/api/api";
import type { ModelAccount, ModelProfile } from "@/api/client/api";
import { readWithRetry } from "@/lib/apiRetry";

export async function fetchAccount(): Promise<ModelAccount> {
  return (await readWithRetry((options) => api.Client.accountsApi.apiV1AccountsCurrentGet(options))).data as ModelAccount;
}

export async function fetchProfiles(): Promise<ModelProfile[]> {
  return (await readWithRetry((options) => api.Client.profilesApi.apiV1ProfilesGet(options))).data as ModelProfile[];
}
