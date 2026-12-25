export interface Options {
  /** File name, used to name the result and to tell similar formats apart. Taken from the path when you pass one. */
  name?: string;
  /** Save pictures as this type. */
  to?: 'jpg' | 'png' | 'webp';
  /** Never change the file type. */
  keep?: boolean;
  /** Go ahead with a file that is digitally signed, or a PDF whose author has blocked changes. */
  anyway?: boolean;
  /** Opens a PDF that is locked with a password. The result has none. */
  password?: string;
  onProgress?: (p: { step: 'open' | 'tidy' | 'squeeze' | 'check'; done: number; total: number }) => void;
}
export interface Result {
  bytes: Uint8Array;
  name: string;
  type: string;
  /** False when even the smallest version is over the limit. `bytes` then holds that smallest version. */
  fits: boolean;
  before: number;
  after: number;
  /** How the result compares with the original, in one plain sentence. */
  looks: string;
  /** What was done, in plain sentences. */
  notes: string[];
}
export interface Part { name: string; size: number; note: string }
export interface Report {
  label: string;
  size: number;
  /** The main reason the file is big, in one sentence. */
  headline: string;
  parts: Part[];
  /** The biggest single things inside. */
  big: Part[];
  facts: string[];
}
/** A size such as '10mb', '350 KB', '20-50kb' or 'email', or a number of bytes. 'slim' means as small as it gets without looking different. */
export type Limit = string | number;

/** Make a file fit. Problems that a person can solve are thrown as errors with a `code`: locked, restricted, signed, damaged, old, unsupported, too-big, too-long, no-ffmpeg, empty. */
export function fit(input: string | URL | Uint8Array | ArrayBuffer, limit?: Limit, options?: Options): Promise<Result>;
/** What makes a file big. */
export function explain(input: string | URL | Uint8Array | ArrayBuffer, options?: { name?: string; password?: string }): Promise<Report>;
export function parseSize(text: string): { max: number; min?: number } | null;
export function formatSize(bytes: number): string;
