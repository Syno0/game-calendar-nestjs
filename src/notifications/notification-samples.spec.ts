import { sampleNotifications } from "./notification-samples";

const NOW = new Date("2026-12-04T10:00:00Z");
const GAMES = [
	{ igdbGameId: 1, gameName: "Alpha", coverUrl: null },
	{ igdbGameId: 2, gameName: "Beta", coverUrl: "//images.igdb.com/x/t_cover_big/a.jpg" },
];

describe("sampleNotifications", () => {
	const samples = sampleNotifications(GAMES, NOW);

	it("shows every type and every kind of date change", () => {
		expect(new Set(samples.map((s) => s.type))).toEqual(
			new Set(["date_changed", "release_soon", "released", "cancelled", "metascore"])
		);
		expect(
			samples.filter((s) => s.type === "date_changed").map((s) => s.data.kind)
		).toEqual(["delayed", "moved_up", "confirmed", "announced", "changed", "tba"]);
	});

	it("writes labels the way the calendar does", () => {
		const delayed = samples[0].data;
		expect(delayed).toMatchObject({ from: "28/12/2026", to: "Q2 2027", toPrecision: "quarter" });
		// La fin de la période, comme `release_at`.
		expect(delayed.releaseAt).toBe("2027-06-30T00:00:00.000Z");
		expect(samples.find((s) => s.data.kind === "moved_up")?.data.from).toBe("April 2027");
		expect(samples.find((s) => s.type === "release_soon")?.data).toMatchObject({
			date: "07/12/2026",
			releaseAt: "2026-12-07T00:00:00.000Z",
		});
	});

	it("spreads the games and keeps a new batch apart from the last one", () => {
		expect(samples.map((s) => s.igdbGameId).slice(0, 3)).toEqual([1, 2, 1]);
		const later = sampleNotifications(GAMES, new Date(NOW.getTime() + 1000));
		const keys = new Set([...samples, ...later].map((s) => s.dedupeKey));
		expect(keys.size).toBe(samples.length * 2);
	});

	it("leaves the newest unread and the oldest read", () => {
		expect(samples[0].readAt).toBeNull();
		expect(samples[samples.length - 1].readAt).not.toBeNull();
		expect(samples[0].createdAt.getTime()).toBeGreaterThan(samples[1].createdAt.getTime());
	});
});
