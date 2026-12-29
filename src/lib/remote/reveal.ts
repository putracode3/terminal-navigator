/** Where a view of `length` has to start to show `size` from `from`, moving as
 *  little as possible from `start`. With `preferStart` it goes to 0 whenever
 *  that shows it too. */
export function reveal(from: number, size: number, start: number, length: number, preferStart = false): number {
	const end = from + size;
	if (preferStart && end <= length) return 0;
	if (from < start) return from;
	return Math.max(start, end - length);
}

interface Lines {
	baseY: number;
	cursorY: number;
	getLine(y: number): { translateToString(trimRight?: boolean): string } | undefined;
}

/** The lowest row of the screen that has something on it. A terminal just
 *  opened is empty below its first lines. */
export function lastUsedRow(buffer: Lines, rows: number): number {
	let row = rows - 1;
	while (row > buffer.cursorY && !buffer.getLine(buffer.baseY + row)?.translateToString(true)) row--;
	return row;
}
