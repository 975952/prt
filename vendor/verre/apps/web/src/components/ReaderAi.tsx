import { MessageSquareIcon, RefreshCwIcon, SquarePenIcon } from "lucide-react";
import { useState } from "react";
import { client } from "~/api/client";
import { useT } from "~/i18n";
import { cn } from "~/lib/utils";
import { loadReaderAi, readerAgentId, useReaderAi, type ModelSource, type ReaderAiConfig, type ReaderAiPatch, type ReaderMode } from "~/state/reader-ai";
import { actions, useStore } from "~/state/store";
import { errorMessage } from "~/state/toast";
import { SignInMethods } from "./SignIn";
import { Button } from "./ui/button";
import { Dialog, DialogDescription, DialogPopup, DialogTitle } from "./ui/overlay";
import { Input, Spinner } from "./ui/primitives";

export function ReaderAiSettings() {
  const t = useT();
  const { config, open, loading, error } = useReaderAi();
  return (
    <Dialog open={open} onOpenChange={(next) => useReaderAi.setState({ open: next })}>
      <DialogPopup className="max-w-md">
        <div className="overflow-y-auto p-4 sm:p-5">
          <DialogTitle>{t("reader.aiSettings")}</DialogTitle>
          {config ? (
            <ReaderAiForm config={config} />
          ) : loading ? (
            <DialogDescription className="mt-3">{t("common.loading")}</DialogDescription>
          ) : (
            <div className="mt-3 space-y-3">
              {error && <p role="alert" className="text-sm">{error}</p>}
              <Button size="sm" onClick={() => void loadReaderAi(true)}>{t("common.retry")}</Button>
            </div>
          )}
        </div>
      </DialogPopup>
    </Dialog>
  );
}

function ReaderAiForm({ config }: { config: ReaderAiConfig }) {
  const t = useT();
  const [mode, setMode] = useState<ReaderMode | "">(config.mode);
  const [source, setSource] = useState<ModelSource>(config.reader.available ? config.source : "custom");
  const [baseUrl, setBaseUrl] = useState(config.baseUrl);
  const [model, setModel] = useState(config.model);
  const [apiKey, setApiKey] = useState("");
  const [agentId, setAgentId] = useState(config.agentId);
  const [pending, setPending] = useState<"save" | "test" | "detect" | null>(null);
  const [result, setResult] = useState<{ error: boolean; text: string } | null>(null);
  const agents = useStore((s) => s.agents).filter((agent) => agent.kind !== "model")
    .sort((a, b) => Number(b.installed) - Number(a.installed) || a.name.localeCompare(b.name));
  const detecting = useStore((s) => s.agentsLoading);
  const currentAgent = useStore((s) => s.route.view === "thread" ? s.threads[s.route.threadId]?.agentId : undefined);
  const agent = agents.find((entry) => entry.id === agentId);
  const ready = source === "reader" ? config.reader.available : !!baseUrl.trim() && !!model.trim();
  const available = !!agent?.installed && !agent.error && agent.auth.state !== "required";
  const modelFields: ReaderAiPatch = source === "reader" ? { source } : { source, baseUrl, model, apiKey };

  const choose = (next: ReaderMode) => { setResult(null); setMode(next); };
  const run = async (kind: "save" | "test" | "detect", operation: () => Promise<void>) => {
    setResult(null);
    setPending(kind);
    try {
      await operation();
    } catch (error) {
      setResult({ error: true, text: errorMessage(error) });
    } finally {
      setPending(null);
    }
  };
  const save = (patch: ReaderAiPatch) => run("save", async () => {
    const config = await client().request("reader.configure", patch);
    if (currentAgent && currentAgent !== readerAgentId(config)) {
      actions.navigate({ view: "new", projectPath: null, agentId: null });
    }
    useReaderAi.setState({ config, open: false });
  });
  const test = () => run("test", async () => {
    await client().request("reader.testModel", modelFields);
    setResult({ error: false, text: t("reader.aiTestOk") });
  });
  const useApi = () => {
    if (config.effective.available) void save({ mode: "api" });
    else choose("api");
  };

  return (
    <div className="mt-3 flex min-w-0 flex-col gap-3">
      {!mode && <DialogDescription>{t("reader.aiChoose")}</DialogDescription>}
      <div className="grid grid-cols-2 gap-1 rounded-lg border p-1" role="group" aria-label={t("reader.aiSettings")}>
        {(["api", "agent"] as const).map((choice) => (
          <Button key={choice} variant={choice === mode ? "secondary" : "ghost"} size="sm" className="h-auto whitespace-normal py-2"
            aria-pressed={choice === mode} disabled={!!pending} onClick={() => choose(choice)}>
            {t(choice === "api" ? "reader.aiApi" : "reader.aiAgent")}
          </Button>
        ))}
      </div>
      {mode === "api" && (
        <>
          <div className="grid gap-2 text-sm">
            {(["reader", "custom"] as const).map((option) => (
              <label key={option} className="flex items-center gap-2">
                <input type="radio" name="model-source" checked={source === option}
                  disabled={!!pending || (option === "reader" && !config.reader.available)}
                  onChange={() => { setSource(option); setResult(null); }} />
                <span>{t(option === "reader" ? "reader.aiSavedConfig" : "reader.aiCustomConfig")}</span>
              </label>
            ))}
          </div>
          {source === "reader" ? (
            <p className="break-words rounded-md border p-2 text-sm text-muted-foreground">{config.reader.model}</p>
          ) : (
            <div className="grid gap-2">
              <label className="grid gap-1 text-sm">
                {t("reader.aiEndpoint")}
                <Input value={baseUrl} disabled={!!pending} maxLength={2048}
                  placeholder="https://example.com/v1" type="url" spellCheck={false}
                  onChange={(e) => { setBaseUrl(e.target.value); setResult(null); }} />
              </label>
              <label className="grid gap-1 text-sm">
                {t("reader.aiKey")}
                <Input value={apiKey} disabled={!!pending} maxLength={4096} autoComplete="new-password" type="password"
                  placeholder={config.hasApiKey ? t("reader.aiKeySaved") : undefined}
                  onChange={(e) => { setApiKey(e.target.value); setResult(null); }} />
              </label>
              <label className="grid gap-1 text-sm">
                {t("reader.aiModel")}
                <Input value={model} disabled={!!pending} maxLength={200} spellCheck={false}
                  onChange={(e) => { setModel(e.target.value); setResult(null); }} />
              </label>
            </div>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="outline" size="sm" disabled={!ready || !!pending} onClick={() => void test()}>{t("reader.aiTest")}</Button>
            <Button size="sm" disabled={!ready || !!pending} onClick={() => void save({ ...modelFields, mode: "api" })}>
              {t(currentAgent && currentAgent !== "model" ? "reader.aiSaveNew" : "common.save")}
            </Button>
          </div>
        </>
      )}
      {mode === "agent" && (
        <>
          <div role="group" aria-label={t("reader.aiChooseAgent")} className="grid max-h-60 gap-1.5 overflow-y-auto p-0.5">
            {agents.map((entry) => (
              <button key={entry.id} type="button" aria-pressed={entry.id === agentId} disabled={!!pending}
                className={cn("flex items-center justify-between gap-2 rounded-md border px-3 py-2 text-left text-sm hover:bg-accent",
                  entry.id === agentId && "border-ring bg-accent")}
                onClick={() => { setAgentId(entry.id); setResult(null); }}>
                <span>{entry.name}</span>
                <span className="text-xs text-muted-foreground">
                  {!entry.installed ? t("reader.aiNotInstalled") : entry.error ? t("reader.aiAgentError")
                    : entry.auth.state === "required" ? t("composer.needsSignIn") : entry.auth.account || entry.auth.endpoint}
                </span>
              </button>
            ))}
          </div>
          {agent?.error && agent.installed && <p className="break-words text-xs text-muted-foreground" role="status">{agent.error}</p>}
          {agent?.installed && !agent.error && agent.auth.state !== "ok" && agent.auth.methods.length > 0 && <SignInMethods key={agent.id} agent={agent} />}
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="outline" size="sm" disabled={!!pending || detecting} onClick={() => void run("detect", async () => { await actions.refreshAgents(); })}>
              {pending === "detect" || detecting ? <Spinner /> : <RefreshCwIcon />}{t("reader.aiDetect")}
            </Button>
            {available ? (
              <Button size="sm" disabled={!!pending} onClick={() => void save({ mode: "agent", agentId })}>
                {t(currentAgent && currentAgent !== agentId ? "reader.aiSaveNew" : "common.save")}
              </Button>
            ) : (
              <Button size="sm" disabled={!!pending} onClick={useApi}>{t("reader.aiUseApi")}</Button>
            )}
          </div>
        </>
      )}
      {pending === "test" && <p role="status" className="text-sm text-muted-foreground">{t("reader.aiTesting")}</p>}
      {result && <p role={result.error ? "alert" : "status"} className={cn("break-words text-sm", result.error ? "text-destructive" : "text-muted-foreground")}>{result.text}</p>}
    </div>
  );
}

export function ReaderHistory() {
  const t = useT();
  const threads = useStore((s) => s.threads);
  const loaded = useStore((s) => s.threadsLoaded);
  const more = useStore((s) => s.threadsCursor);
  const loading = useStore((s) => s.loadingMore);
  const route = useStore((s) => s.route);
  const [archived, setArchived] = useState(false);
  const visible = Object.values(threads).filter((thread) => !thread.parent && !thread.internal && thread.archived === archived)
    .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt);
  const close = () => useStore.setState({ mobileSidebarOpen: false });
  return (
    <nav className="flex h-full min-h-0 flex-col p-2.5" aria-label={t("reader.aiHistory")}>
      <div className="flex gap-1">
        <Button size="sm" variant="outline" className="flex-1 justify-start" onClick={() => {
          actions.navigate({ view: "new", projectPath: null, agentId: null });
          close();
        }}><SquarePenIcon />{t("reader.aiNew")}</Button>
      </div>
      <div className="mt-3 flex items-center justify-between gap-2 px-1 text-xs text-muted-foreground">
        <span>{t("reader.aiHistory")}</span>
        <button type="button" aria-pressed={archived} onClick={() => setArchived(!archived)}
          className={cn("rounded px-1.5 py-1 hover:bg-accent", archived && "bg-accent text-foreground")}>{t("sidebar.archived")}</button>
      </div>
      <div className="mt-1 flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto">
        {!loaded || !visible.length ? <p className="px-1.5 py-2 text-sm text-muted-foreground">{t(loaded ? "reader.aiNoHistory" : "common.loading")}</p> : null}
        {visible.map((thread) => {
          const current = route.view === "thread" && route.threadId === thread.id;
          return (
            <button key={thread.id} type="button" aria-current={current || undefined} title={thread.title}
              className={cn("flex min-w-0 shrink-0 items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent", current && "bg-accent")}
              onClick={() => { actions.navigate({ view: "thread", threadId: thread.id }); close(); }}>
              <MessageSquareIcon className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="truncate">{thread.title}</span>
            </button>
          );
        })}
        {more && <Button size="sm" variant="ghost" disabled={loading} onClick={() => void actions.loadMoreThreads()}>{t("sidebar.loadMore", { n: 500 })}</Button>}
      </div>
    </nav>
  );
}
