"use client";

import { useEffect, useId, useState } from "react";
import { Button } from "@/components/design-system/button";
import { Notice } from "@/components/design-system/layout";
import { visibleText } from "@/lib/public/visible-text";
import { clientCommand, clientQuery } from "@/lib/gateway/client";
import { FIELD } from "../../w/[id]/team/field";
import {
  explainUpstreamRead,
  isGithubInstallUrl,
  outcomeNotice,
  PUBLIC_ONLY,
  refusalLine,
  SIZE_LIMIT,
  sizeText,
  type CallbackOutcome,
  type UpstreamOffer,
  type UpstreamPick,
  type UpstreamRepository,
  type UpstreamRepositoryList,
  upstreamRepositories,
} from "./upstream-model";

type Props = {
  offer: Exclude<UpstreamOffer, { kind: "hidden" }>;
  outcome: CallbackOutcome | null;
  pick: UpstreamPick | null;
  onPick: (pick: UpstreamPick | null) => void;
  locked: boolean;
  /** Called just before the browser leaves for GitHub, so what's typed here can come back with the person. */
  beforeLeave?: () => void;
};

type Read = { kind: "loading" } | { kind: "failed"; code: string; text: string } | { kind: "loaded"; list: UpstreamRepositoryList };

const KV = "flex justify-between gap-4 border-b border-border py-[9px] last:border-b-0";
const LINKISH = "cursor-pointer text-foreground underline underline-offset-2 disabled:cursor-default disabled:opacity-60";

/** `owner/name` and the default branch are GitHub's data, shown as text and never as a link built from them here. */
const repoName = (repo: UpstreamRepository) => visibleText(repo.full_name);
const visibilityWord = (repo: UpstreamRepository) => (repo.visibility === "public" ? "Public" : repo.visibility === "internal" ? "Internal" : "Private");

/**
 * "Use my GitHub repository", as the demo's `ghPicker` lays it out: Install on GitHub, then the person's repositories to
 * pick from, then a summary. Everything listed is the gateway's display read with the person's own GitHub token, and the
 * pick is GitHub's IDs only. Nothing here is recorded anywhere until the workroom exists and the link is asked for.
 */
export function UpstreamPicker({ offer, outcome, pick, onPick, locked, beforeLeave }: Props) {
  const ids = { account: useId(), search: useId(), list: useId() };
  const installations = offer.kind === "connected" ? offer.installations : [];
  const [installation, setInstallation] = useState<number | null>(installations[0]?.id ?? null);
  const [query, setQuery] = useState("");
  const [read, setRead] = useState<Read>({ kind: "loading" });
  const [leaving, setLeaving] = useState(false);
  const [startProblem, setStartProblem] = useState<string | null>(null);

  useEffect(() => {
    if (installation === null) return;
    const controller = new AbortController();
    setRead({ kind: "loading" });
    void clientQuery<UpstreamRepositoryList>(`/api/github/upstream/repositories?installation=${encodeURIComponent(String(installation))}`, { signal: controller.signal })
      .then((result) => {
        if (controller.signal.aborted) return;
        const list = result.ok ? upstreamRepositories(result.data) : null;
        if (list) setRead({ kind: "loaded", list });
        else if (!result.ok) setRead({ kind: "failed", code: result.code, text: explainUpstreamRead(result.code, result.status) });
        else setRead({ kind: "failed", code: "error", text: explainUpstreamRead("error", 500) });
      })
      .catch(() => {
        if (!controller.signal.aborted) setRead({ kind: "failed", code: "error", text: explainUpstreamRead("error", 500) });
      });
    return () => controller.abort();
  }, [installation]);

  /** Install on GitHub, and Change or Add it on GitHub, which are the same page for an App already installed. */
  const install = async () => {
    if (locked || leaving) return;
    setLeaving(true);
    setStartProblem(null);
    try {
      const result = await clientCommand<{ url: string }>("/api/github/upstream/install", undefined);
      if (result.ok && isGithubInstallUrl(result.data?.url)) {
        beforeLeave?.();
        location.assign(result.data.url);
        return;
      }
      setStartProblem(result.ok ? explainUpstreamRead("error", 500) : explainUpstreamRead(result.code, result.status));
    } catch {
      setStartProblem(explainUpstreamRead("error", 500));
    }
    setLeaving(false);
  };

  const installButton = (label: string) => (
    <Button type="button" kind="ink" size="sm" aria-disabled={leaving || locked || undefined} onClick={() => void install()}>
      {leaving ? "Opening GitHub…" : label}
    </Button>
  );
  const onGithub = (label: string) => (
    <button type="button" className={LINKISH} disabled={leaving || locked} onClick={() => void install()}>
      {label}
    </button>
  );
  const notice = outcome ? outcomeNotice(outcome) : null;
  const expired = read.kind === "failed" && read.code === "upstream_authorization_required";
  const needsInstall = offer.kind !== "connected" || installations.length === 0 || expired;

  const banner = (
    <>
      {notice ? (
        <Notice tone={notice.tone} role="status" className="text-[13px]">
          {notice.text}
        </Notice>
      ) : null}
      {startProblem ? (
        <Notice tone="error" role="alert" className="text-[13px]">
          {startProblem}
        </Notice>
      ) : null}
    </>
  );

  if (needsInstall) {
    return (
      <div className="flex flex-col gap-2.5">
        {banner}
        {offer.kind === "unavailable" ? <p className="text-[13px]">Podster couldn&apos;t reach GitHub to see what it can read for you. Try again in a minute, or install on GitHub again.</p> : null}
        {expired ? <p className="text-[13px]">{read.text}</p> : null}
        {offer.kind === "connected" && installations.length === 0 && !expired ? <p className="text-[13px]">Podster isn&apos;t installed on a GitHub account you can use yet.</p> : null}
        <p className="text-[13.5px] text-muted-foreground">
          Podster makes a working copy of your repository in its own GitHub organization. Agents work only in the copy. When you approve their work, Podster opens a pull request on your repository, and you merge it on GitHub.
        </p>
        <dl className="rounded-[10px] bg-sunk px-4 py-0.5 text-[13px]">
          <div className={KV}>
            <dt className="text-muted-foreground">On your repository, it asks to</dt>
            <dd className="text-right">Read code · Open pull requests</dd>
          </div>
          <div className={KV}>
            <dt className="text-muted-foreground">It never</dt>
            <dd className="text-right">Pushes to your repository, changes settings or merges</dd>
          </div>
          <div className={KV}>
            <dt className="text-muted-foreground">Agents work in</dt>
            <dd className="text-right">A copy in Podster&apos;s GitHub organization</dd>
          </div>
        </dl>
        <p className="text-[12.5px] text-faint">
          {PUBLIC_ONLY} {SIZE_LIMIT}
        </p>
        <span className="flex flex-wrap items-center gap-2">
          {installButton(outcome === "cancelled" || outcome === "refused" || expired ? "Install on GitHub again" : "Install on GitHub")}
          <span className="text-[12.5px] text-faint">Opens GitHub. You come back here after. What you&apos;ve typed on this page comes back with you in this tab.</span>
        </span>
      </div>
    );
  }

  const accounts = installations.map((one) => visibleText(one.account_name) || `installation ${one.id}`);

  if (pick) {
    const repo = pick.repository;
    const branch = visibleText(repo.default_branch);
    return (
      <div className="flex flex-col gap-2.5">
        {banner}
        <dl className="rounded-[10px] border border-border px-4 py-0.5 text-[13px]" aria-label="Your repository">
          <div className={KV}>
            <dt className="text-muted-foreground">Your repository</dt>
            <dd className="min-w-0 text-right font-mono break-all">
              {repoName(repo)} · {branch}
            </dd>
          </div>
          <div className={KV}>
            <dt className="text-muted-foreground">Podster&apos;s working copy</dt>
            <dd className="text-right">In Podster&apos;s GitHub organization, named after yours</dd>
          </div>
          <div className={KV}>
            <dt className="text-muted-foreground">Visibility of the copy</dt>
            <dd className="text-right">{visibilityWord(repo)}, like yours</dd>
          </div>
          <div className={KV}>
            <dt className="text-muted-foreground">Size</dt>
            <dd className="text-right">{sizeText(repo.size_kb)}, within the 1 GB limit</dd>
          </div>
          <div className={KV}>
            <dt className="text-muted-foreground">Kept up to date</dt>
            <dd className="min-w-0 text-right break-words">From your {branch} before each task starts</dd>
          </div>
          <div className={KV}>
            <dt className="text-muted-foreground">When you approve</dt>
            <dd className="min-w-0 text-right break-words">A pull request opens on {repoName(repo)}. You merge it on GitHub.</dd>
          </div>
        </dl>
        <p className="text-[12.5px] text-faint">Your CI and branch rules apply to Podster&apos;s pull requests like anyone else&apos;s. Your repository&apos;s secrets never reach the copy. {PUBLIC_ONLY}</p>
        <p className="text-[12.5px] text-faint">An empty repository can&apos;t be copied: GitHub&apos;s list doesn&apos;t say whether one is, so Podster finds out when it copies it, and the workroom&apos;s Code and releases says so.</p>
        <span>
          <Button type="button" kind="ghost" size="sm" disabled={locked} onClick={() => onPick(null)}>
            Choose another
          </Button>
        </span>
      </div>
    );
  }

  const needle = query.trim().toLowerCase();
  const repositories = read.kind === "loaded" ? read.list.repositories.filter((repo) => repo.full_name.toLowerCase().includes(needle)) : [];

  return (
    <div className="flex flex-col gap-2.5">
      {banner}
      <p className="flex flex-wrap items-center gap-x-1.5 text-[13px]">
        <span className="size-2 shrink-0 rounded-full bg-done" aria-hidden="true" />
        <span className="break-words">Podster can read {accounts.join(" and ")}</span>
        <span aria-hidden="true">·</span>
        {onGithub("Change on GitHub")}
      </p>
      {offer.truncated ? <p className="text-[12.5px] text-faint">GitHub listed more installations than Podster reads, so some may be missing here.</p> : null}
      {installations.length > 1 ? (
        <div className="flex flex-col gap-1">
          <label htmlFor={ids.account} className="text-[13px] font-semibold">
            GitHub account
          </label>
          <select id={ids.account} className={FIELD} value={installation ?? ""} disabled={locked} onChange={(event) => setInstallation(Number(event.target.value))}>
            {installations.map((one, index) => (
              <option key={one.id} value={one.id}>
                {accounts[index]}
              </option>
            ))}
          </select>
        </div>
      ) : null}
      <input
        id={ids.search}
        className={FIELD}
        placeholder="Search your repositories"
        aria-label="Search repositories"
        aria-controls={ids.list}
        value={query}
        autoComplete="off"
        spellCheck={false}
        readOnly={locked}
        onChange={(event) => setQuery(event.target.value)}
        // Enter here searches; it never sends the form that creates the workroom.
        onKeyDown={(event) => event.key === "Enter" && event.preventDefault()}
      />
      <p className="text-[12.5px] text-faint">
        {PUBLIC_ONLY} {SIZE_LIMIT}
      </p>
      {read.kind === "loading" ? (
        <p role="status" className="text-[13px] text-muted-foreground">
          Reading your repositories from GitHub…
        </p>
      ) : null}
      {read.kind === "failed" ? (
        <Notice tone="error" role="alert" className="text-[13px]">
          {read.text}
        </Notice>
      ) : null}
      {read.kind === "loaded" ? (
        <ul id={ids.list} aria-label="Repositories" className="flex flex-col rounded-[10px] border border-border">
          {repositories.length === 0 ? (
            <li className="px-3 py-2.5 text-[13px] text-faint">
              No repository matches. Is it one the app can read? {onGithub("Add it on GitHub")}
            </li>
          ) : (
            repositories.map((repo) => {
              const why = repo.pickable ? null : (refusalLine(repo.refusal) ?? "Can't be used.");
              const detail = `${visibilityWord(repo)} · ${visibleText(repo.default_branch)} · ${sizeText(repo.size_kb)}`;
              return (
                <li key={repo.id} className="border-b border-border last:border-b-0">
                  {why === null ? (
                    <button type="button" className="flex w-full cursor-pointer flex-col items-start px-3 py-2.5 text-left hover:bg-sunk disabled:cursor-default" disabled={locked} onClick={() => installation !== null && onPick({ installation_id: installation, repository: repo })}>
                      <b className="font-mono text-[13.5px] font-medium break-all">{repoName(repo)}</b>
                      <span className="text-[12.5px] text-faint">{detail}</span>
                    </button>
                  ) : (
                    <div className="flex flex-col px-3 py-2.5 opacity-70">
                      <span className="font-mono text-[13.5px] break-all">{repoName(repo)}</span>
                      <span className="text-[12.5px] text-faint">{detail}</span>
                      <span className="text-[12.5px] text-foreground">{why}</span>
                    </div>
                  )}
                </li>
              );
            })
          )}
        </ul>
      ) : null}
      {read.kind === "loaded" && read.list.truncated ? <p className="text-[12.5px] text-faint">GitHub listed more than 1,000 repositories. Search looks through the first 1,000 only.</p> : null}
    </div>
  );
}
