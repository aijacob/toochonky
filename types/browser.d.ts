import type { Limit, Options, Report } from './index.js';

export interface Fitted {
  file: File;
  /** False when even the smallest version is over the limit. `file` is then that smallest version. */
  fits: boolean;
  before: number;
  after: number;
  /** How the result compares with the original, in one plain sentence. */
  looks: string;
  /** What was done, in plain sentences. */
  notes: string[];
}
/** Make a file fit, in the browser. Nothing is uploaded. */
export function fit(file: File, limit: Limit, options?: Omit<Options, 'name'>): Promise<Fitted>;
/** What makes a file big. */
export function explain(file: File): Promise<Report>;
/** Load the engine from your own server instead of jsDelivr. `base` is the folder with worker.js, media.js and codecs/. */
export function configure(options: { base: string }): void;
/** Stop whatever is running and free the memory. */
export function stop(): void;
