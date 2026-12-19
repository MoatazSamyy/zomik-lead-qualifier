export default function Home() {
  return (
    <main className="mx-auto flex w-full max-w-xl flex-1 flex-col justify-center gap-4 px-6 py-24">
      <p className="font-mono text-sm text-foreground/60">ZOMIK</p>
      <h1 className="text-3xl font-semibold tracking-tight">Lead Qualifier</h1>
      <p className="text-foreground/70">
        Messages every new lead on WhatsApp, asks five qualification
        questions, scores the lead and hands it to an agent through the team
        sheet.
      </p>
      <p className="text-sm text-foreground/60">
        The project is set up. The demo console is the next thing to be built
        and will open at <code className="font-mono">/demo</code>.
      </p>
    </main>
  );
}
