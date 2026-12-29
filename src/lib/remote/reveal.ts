/** Where a view of `length` has to start to show `size` from `from`, moving as
 *  little as possible from `start`. With `preferStart` it goes to 0 whenever
 *  that shows it too. */
export function reveal(from: number, size: number, start: number, length: number, preferStart = false): number {
	const end = from + size;
	if (preferStart && end <= length) return 0;
	if (from < start) return from;
	return Math.max(start, end - length);
}
