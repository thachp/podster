import { visibleText } from "@/lib/public/visible-text";
import { APP_KIND_WORDS, appDiagramLabel, HOST_WORDS, storeWord, type RoomApp } from "./room-app";

/** One box of the diagram, in the demo's style: a small uppercase kind above a monospaced name. */
function Box({ kind, name, ink = false, dashed = false }: { kind: string; name: string; ink?: boolean; dashed?: boolean }) {
  const look = ink ? "border-foreground bg-foreground text-background" : dashed ? "border-dashed border-faint bg-surface" : "border-border bg-surface";
  return (
    <div className={`flex min-w-0 flex-col gap-1 rounded-[10px] border px-3.5 py-2.5 ${look}`}>
      <span className={`text-[11.5px] tracking-[0.04em] uppercase ${ink ? "opacity-70" : "text-faint"}`}>{kind}</span>
      <span className="font-mono text-[13px] break-all">{name}</span>
    </div>
  );
}

/** A line between boxes: across on wider screens, down on a phone. */
const Line = () => <div aria-hidden className="mx-auto h-4 w-px bg-faint sm:mx-0 sm:h-px sm:w-6" />;

/**
 * How the room's app runs, drawn only from `getRoomApp` (2026-11-29): its hosts, the app Podster released, and the store
 * Podster bound to it, if any. No key-value store, files, queue or other binding is drawn, since Podster doesn't
 * read the repository's Worker configuration (decision 220) or the app's database (decision 267). The room's connected
 * managed databases (issue 892, slice 4) are drawn dashed beside the store, by binding name only, from `getAppServices`:
 * they are what the next release binds, not necessarily what the live one does. The picture is one image
 * with a text alternative from the same answer; hostnames are the server's, shown as plain text.
 */
export function AppDiagram({ app, databases = [] }: { app: RoomApp; databases?: string[] }) {
  return (
    <figure className="flex flex-col gap-2.5">
      <div role="img" aria-label={visibleText(appDiagramLabel(app, databases))} className="flex flex-col items-stretch gap-0 sm:flex-row sm:items-center">
        {app.hosts.length > 0 ? (
          <>
            <div className="flex min-w-0 flex-col gap-2 sm:flex-1">
              {app.hosts.map((host) => (
                <Box key={host.host} kind={HOST_WORDS[host.kind]} name={visibleText(host.host)} />
              ))}
            </div>
            <Line />
          </>
        ) : null}
        <div className="min-w-0 sm:flex-1">{app.live && app.kind ? <Box ink kind="App" name={APP_KIND_WORDS[app.kind]} /> : <Box dashed kind="App" name="Nothing live" />}</div>
        {app.store.exists || databases.length > 0 ? (
          <>
            <Line />
            <div className="flex min-w-0 flex-col gap-2 sm:flex-1">
              {app.store.exists ? <Box kind="Store" name={storeWord(app.store.state)} /> : null}
              {databases.map((binding) => (
                <Box key={binding} dashed kind="D1" name={binding} />
              ))}
            </div>
          </>
        ) : null}
      </div>
      <figcaption className="text-[13px] text-faint">
        {app.live ? "Lines show what Podster connected for the live release. " : "Nothing is released yet, so the app serves nothing. "}
        {databases.length > 0 ? "Dashed databases are the ones connected now, by the name the app reads; each reaches the app with the next release. A disconnected one isn't drawn. " : null}
        Podster doesn&apos;t read your repository&apos;s Worker settings or your app&apos;s database, so only what it set up itself is drawn.
      </figcaption>
    </figure>
  );
}
