import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { parse, stringify } from '@iarna/toml';
import type { z } from 'zod';

export function isRecord(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === 'object' &&
    (Object.getPrototypeOf(value) === Object.prototype ||
      Object.getPrototypeOf(value) === null)
  );
}

export function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (!isRecord(value)) return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .filter((key) => value[key] !== undefined)
      .map((key) => [key, sortKeys(value[key])]),
  );
}

export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}

export function parseToml(text: string): Record<string, unknown> {
  return parse(text);
}

export function readToml<T>(path: string, schema: z.ZodType<T>): T {
  try {
    return schema.parse(parseToml(readFileSync(path, 'utf8')));
  } catch (cause) {
    throw new Error(
      `${path}: ${cause instanceof Error ? cause.message : String(cause)}`,
      { cause },
    );
  }
}

export function leadingTomlComments(text: string): string {
  const header =
    text.match(/^(?:[ \t]*\r?\n|[ \t]*#[^\r\n]*(?:\r?\n|$))+/)?.[0] ?? '';
  return header.includes('#') ? header.replace(/\r\n/g, '\n') : '';
}

export function serializeToml(value: object): string {
  // TOML documents here are validated JSON-shaped tables. The library also
  // supports native TOML dates when used by callers outside the catalog.
  return stringify(sortKeys(value) as Parameters<typeof stringify>[0]);
}

export function writeToml(
  path: string,
  value: object,
  initialComments = '',
): void {
  let previous: string | undefined;
  try {
    previous = readFileSync(path, 'utf8');
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT'))
      throw error;
  }
  const comments = leadingTomlComments(previous ?? initialComments);
  const text = `${comments && !comments.endsWith('\n') ? `${comments}\n` : comments}${serializeToml(value)}`;
  if (text === previous) return;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}
