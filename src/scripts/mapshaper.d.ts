declare module 'mapshaper' {
  /** Runs mapshaper commands on in-memory inputs and resolves with the `-o` outputs indexed by filename. */
  export function applyCommands(
    commands: string,
    input?: Record<string, string | Buffer>,
  ): Promise<Record<string, string | Buffer>>;

  // mapshaper is CommonJS, so Node ESM only exposes its exports through the default import.
  const mapshaper: { applyCommands: typeof applyCommands };
  export default mapshaper;
}
