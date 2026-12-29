<script lang="ts" module>
	// Shapes from Lucide 1.96.0 (https://lucide.dev), ISC license: see
	// static/lucide-license.txt. Copied, as only a few are needed.
	const SHAPES = {
		menu: "M4 5h16M4 12h16M4 19h16",
		close: "M18 6 6 18M6 6l12 12",
		plus: "M5 12h14M12 5v14",
		enlarge: "M15 3h6v6M21 3l-7 7M3 21l7-7M9 21H3v-6",
		shrink: "M14 10l7-7M20 10h-6V4M3 21l7-7M4 14h6v6",
		// Its outline as a path: a rectangle with corners of 2.
		rows: "M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM21 9H3M21 15H3",
		left: "M12 19l-7-7 7-7M19 12H5",
		down: "M12 5v14M19 12l-7 7-7-7",
		up: "M5 12l7-7 7 7M12 19V5",
		right: "M5 12h14M12 5l7 7-7 7",
	};
	export type IconName = keyof typeof SHAPES;
</script>

<script lang="ts">
	// The phone's icons. The button around one has the name.
	let { name }: { name: IconName } = $props();
</script>

<svg viewBox="0 0 24 24" aria-hidden="true"><path d={SHAPES[name]} /></svg>

<style>
	svg {
		display: block;
		flex: none;
		width: var(--space-6);
		height: var(--space-6);
		fill: none;
		stroke: currentColor;
		stroke-width: 2;
		stroke-linecap: round;
		stroke-linejoin: round;
	}
</style>
