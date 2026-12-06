import { create } from "zustand";
import { client } from "~/api/client";
import { errorMessage } from "./toast";

type Endpoint = { available: boolean; baseUrl: string; model: string; hasApiKey: boolean };
export type ReaderMode = "api" | "agent";
export type ModelSource = "reader" | "custom";
export type ReaderAiConfig = {
  mode: ReaderMode | "";
  agentId: string;
  source: ModelSource;
  baseUrl: string;
  model: string;
  hasApiKey: boolean;
  reader: Endpoint;
  effective: Endpoint;
};
export type ReaderAiPatch = {
  mode?: ReaderMode;
  agentId?: string;
  source?: ModelSource;
  baseUrl?: string;
  model?: string;
  apiKey?: string;
};

export const useReaderAi = create<{
  config: ReaderAiConfig | null;
  open: boolean;
  loading: boolean;
  error: string;
}>(() => ({ config: null, open: false, loading: false, error: "" }));

export async function loadReaderAi(open = false) {
  if (open) useReaderAi.setState({ open: true });
  if (useReaderAi.getState().loading) return;
  useReaderAi.setState({ loading: true, error: "" });
  try {
    const config = await client().request("reader.settings", {});
    useReaderAi.setState({ config, ...(!config.mode ? { open: true } : {}) });
  } catch (error) {
    useReaderAi.setState({ error: errorMessage(error), open: true });
  } finally {
    useReaderAi.setState({ loading: false });
  }
}

export function readerAgentId(config: ReaderAiConfig | null) {
  if (config?.mode === "api") return "model";
  return config?.mode === "agent" ? config.agentId : "";
}
