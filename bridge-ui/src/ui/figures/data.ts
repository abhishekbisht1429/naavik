/** The arithmetic of showing a presentation that is not drawing: the points
 * a line's buckets are drawn with, detail spliced into an overview. */

import type { Curves, LineBucket } from "../../api/presentation";

/** The points a line is drawn with, in iteration order: of each bucket its
 * first, lowest, highest and last value (one point when the bucket holds
 * one value). A value that is not finite is not a point; a bucket whose
 * values are all not finite is a gap (null): the line is not joined across it. */
export function linePoints(buckets: LineBucket[]): [number, number | null][] {
  const points = new Map<number, number | null>();
  for (const bucket of buckets) {
    const kept: [number | null, number | null][] = [
      [bucket.first_value_iteration, bucket.first_value], [bucket.low_iteration, bucket.low],
      [bucket.high_iteration, bucket.high], [bucket.last_value_iteration, bucket.last_value],
    ];
    for (const [iteration, value] of kept) if (iteration !== null && value !== null) points.set(iteration, value);
    if (bucket.count === 0 && bucket.nonfinite > 0) points.set(bucket.start, null);
  }
  return [...points].sort((a, b) => a[0] - b[0]);
}

/** Where a line's values are not finite, from its buckets (`width` iterations each): a stretch per bucket
 * holding such values, buckets in a row holding no finite value one stretch (`none`), so a loss gone NaN for
 * good is one stretch to the last iteration recorded. */
export function notFiniteSpans(buckets: LineBucket[], width: number): { first: number; last: number; count: number; none: boolean }[] {
  const spans: { first: number; last: number; count: number; none: boolean }[] = [];
  let previous: LineBucket | null = null;
  for (const bucket of [...buckets].sort((a, b) => a.start - b.start)) {
    const none = bucket.count === 0 && bucket.nonfinite > 0;
    const open = spans.at(-1);
    if (none && open?.none && previous !== null && previous.count === 0 && previous.nonfinite > 0) {
      open.last = bucket.start + width - 1;
      open.count += bucket.nonfinite;
    } else if (bucket.nonfinite > 0) {
      spans.push({ first: bucket.start, last: bucket.start + width - 1, count: bucket.nonfinite, none });
    }
    previous = bucket;
  }
  return spans;
}

/** `overview` (the whole run, reduced) with `detail` (a range of it, at its
 * own bucket width) in place of the overview's buckets inside that range:
 * what is drawn when a long curve is zoomed into. */
export function withDetail(overview: Curves, detail: Curves | null): Curves {
  if (detail === null || detail.bucket_width >= overview.bucket_width) return overview;
  const first = detail.first_iteration ?? -Infinity;
  const last = detail.last_iteration ?? Infinity;
  const outside = (bucket: { start: number }) => bucket.start + overview.bucket_width - 1 < first || bucket.start > last;
  const spliced = <Bucket extends { start: number }>(whole: Bucket[], inside: Bucket[] | undefined) =>
    inside === undefined ? whole : [...whole.filter(outside), ...inside].sort((a, b) => a.start - b.start);
  const lines = new Map(detail.lines.map((line) => [line.session_id, line.buckets]));
  const bands = new Map(detail.bands.map((band) => [band.group, band.buckets]));
  return {
    ...overview,
    lines: overview.lines.map((line) => ({ ...line, buckets: spliced(line.buckets, lines.get(line.session_id)) })),
    bands: overview.bands.map((band) => ({ ...band, buckets: spliced(band.buckets, bands.get(band.group)) })),
  };
}

/** Whether `x` only rises: then values against it are a line, else points. */
export function inOrder(x: number[]): boolean {
  return x.every((value, index) => index === 0 || value > (x[index - 1] as number));
}
