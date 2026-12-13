/** The code of a Worker, ready to be uploaded. */
export interface WorkerCode {
  /** The name of the module that Cloudflare starts. */
  readonly main: string;
  readonly modules: ReadonlyMap<string, string>;
}
