import {
	classifyDateChange,
	GameSnapshot,
	notificationsFor,
	repeatsAnnouncement,
	sameSnapshot,
	snapshotOf,
	yearEndShuffle,
} from "./notification-rules";

const NOW = new Date("2026-12-04T10:00:00Z");

const snap = (
	releaseAt: string | null,
	precision: GameSnapshot["precision"],
	label: string | null,
	extra: Partial<GameSnapshot> = {}
): GameSnapshot => ({
	releaseAt: releaseAt ? new Date(releaseAt) : null,
	precision,
	label,
	status: null,
	metacritic: null,
	...extra,
});

// Les dates comme `release_at` les écrit : un mois, un trimestre ou une année
// sur leur DERNIER jour.
const day = (iso: string, label: string) => snap(`${iso}T00:00:00.000Z`, "day", label);
const month = (iso: string, label: string) => snap(`${iso}T00:00:00.000Z`, "month", label);
const quarter = (iso: string, label: string) => snap(`${iso}T00:00:00.000Z`, "quarter", label);
const year = (iso: string, label: string) => snap(`${iso}T00:00:00.000Z`, "year", label);
const none = snap(null, null, null);
const tbd = snap("2027-12-31T00:00:00.000Z", "tbd", "TBD");

const LONG_AGO = new Date("2026-01-01T00:00:00Z");

describe("classifyDateChange", () => {
	it("ignores an unchanged date", () => {
		expect(classifyDateChange(month("2027-04-30", "April 2027"), month("2027-04-30", "April 2027"), NOW)).toBeNull();
	});

	it("reports a delay and a move up between exact days", () => {
		expect(classifyDateChange(day("2027-03-10", "10/03/2027"), day("2027-05-02", "02/05/2027"), NOW)).toBe("delayed");
		expect(classifyDateChange(day("2027-05-02", "02/05/2027"), day("2027-03-10", "10/03/2027"), NOW)).toBe("moved_up");
	});

	it("treats a one-day gap as the source's time zone, not a change", () => {
		expect(classifyDateChange(day("2027-03-10", "10/03/2027"), day("2027-03-09", "09/03/2027"), NOW)).toBeNull();
	});

	it("calls a narrower date inside the old window a confirmation", () => {
		expect(classifyDateChange(quarter("2027-06-30", "Q2 2027"), day("2027-05-14", "14/05/2027"), NOW)).toBe("confirmed");
		expect(classifyDateChange(year("2027-12-31", "2027"), quarter("2027-06-30", "Q2 2027"), NOW)).toBe("confirmed");
		// Le dernier jour de la période est encore dedans.
		expect(classifyDateChange(month("2027-06-30", "June 2027"), day("2027-06-30", "30/06/2027"), NOW)).toBe("confirmed");
	});

	it("calls a narrower date outside the old window a delay or a move up", () => {
		expect(classifyDateChange(quarter("2027-06-30", "Q2 2027"), day("2027-08-20", "20/08/2027"), NOW)).toBe("delayed");
		expect(classifyDateChange(year("2027-12-31", "2027"), quarter("2028-03-31", "Q1 2028"), NOW)).toBe("delayed");
		expect(classifyDateChange(quarter("2027-06-30", "Q2 2027"), day("2027-03-01", "01/03/2027"), NOW)).toBe("moved_up");
	});

	it("does not call a vaguer window that still holds the old date a delay", () => {
		expect(classifyDateChange(day("2027-05-14", "14/05/2027"), quarter("2027-06-30", "Q2 2027"), NOW)).toBe("changed");
		// Même fin de période, précision différente : ce n'est pas « rien ».
		expect(classifyDateChange(month("2027-06-30", "June 2027"), quarter("2027-06-30", "Q2 2027"), NOW)).toBe("changed");
	});

	it("reports a vaguer window that no longer holds the old date by its direction", () => {
		expect(classifyDateChange(day("2027-05-14", "14/05/2027"), year("2028-12-31", "2028"), NOW)).toBe("delayed");
	});

	it("reports a date appearing and disappearing", () => {
		expect(classifyDateChange(none, month("2027-04-30", "April 2027"), NOW)).toBe("announced");
		expect(classifyDateChange(tbd, year("2027-12-31", "2027"), NOW)).toBe("announced");
		expect(classifyDateChange(month("2027-04-30", "April 2027"), tbd, NOW)).toBe("tba");
		expect(classifyDateChange(month("2027-04-30", "April 2027"), none, NOW)).toBe("tba");
		expect(classifyDateChange(none, tbd, NOW)).toBeNull();
	});

	it("stays silent when the old date is already behind us", () => {
		// Sorti en Corée, la sélection passe à la sortie occidentale : pas un report.
		expect(classifyDateChange(day("2026-11-20", "20/11/2026"), day("2027-02-10", "10/02/2027"), NOW)).toBeNull();
		expect(classifyDateChange(day("2026-11-20", "20/11/2026"), none, NOW)).toBeNull();
	});
});

describe("yearEndShuffle", () => {
	const dec31 = day("2027-12-31", "31/12/2027");

	it("sees a 31 December and its own year, quarter or month as the same date", () => {
		expect(yearEndShuffle(dec31, year("2027-12-31", "2027"))).toBe(true);
		expect(yearEndShuffle(year("2027-12-31", "2027"), dec31)).toBe(true);
		expect(yearEndShuffle(dec31, quarter("2027-12-31", "Q4 2027"))).toBe(true);
		expect(yearEndShuffle(month("2027-12-31", "December 2027"), dec31)).toBe(true);
	});

	it("leaves real moves alone", () => {
		// L'année change : c'est un report, même parti d'un 31 décembre.
		expect(yearEndShuffle(dec31, year("2028-12-31", "2028"))).toBe(false);
		expect(yearEndShuffle(day("2027-03-15", "15/03/2027"), dec31)).toBe(false);
		// Une autre fin de période n'est pas une année déguisée.
		expect(yearEndShuffle(day("2027-06-30", "30/06/2027"), quarter("2027-06-30", "Q2 2027"))).toBe(false);
		// Deux périodes : ni l'une ni l'autre n'est un 31 décembre au jour près.
		expect(yearEndShuffle(quarter("2027-12-31", "Q4 2027"), year("2027-12-31", "2027"))).toBe(false);
		// Un TBD qui devient le 31 décembre gagne une année : ça s'annonce.
		expect(yearEndShuffle(tbd, dec31)).toBe(false);
	});
});

describe("notificationsFor", () => {
	const watched = (before: GameSnapshot, createdAt = LONG_AGO) => ({
		igdbGameId: 42,
		createdAt,
		before,
	});

	it("emits nothing when nothing changed far from release", () => {
		const s = month("2027-04-30", "April 2027");
		expect(notificationsFor(watched(s), s, NOW)).toEqual([]);
	});

	it("carries both labels with a date change", () => {
		const [n] = notificationsFor(
			watched(month("2027-03-31", "March 2027")),
			quarter("2027-06-30", "Q2 2027"),
			NOW
		);
		expect(n.type).toBe("date_changed");
		expect(n.data).toMatchObject({
			kind: "delayed",
			from: "March 2027",
			to: "Q2 2027",
			toPrecision: "quarter",
		});
	});

	it("keeps a 31 December turning into its year out of emails, and only that", () => {
		const [n] = notificationsFor(watched(day("2027-12-31", "31/12/2027")), year("2027-12-31", "2027"), NOW);
		expect(n.data).toMatchObject({ kind: "changed", from: "31/12/2027", to: "2027", bellOnly: true });
		const [m] = notificationsFor(watched(day("2027-05-14", "14/05/2027")), year("2027-12-31", "2027"), NOW);
		expect(m.data).not.toHaveProperty("bellOnly");
	});

	it("keys a date change by its hour, so a back-and-forth is not swallowed", () => {
		const a = day("2027-03-10", "10/03/2027");
		const b = day("2027-05-02", "02/05/2027");
		const first = notificationsFor(watched(a), b, NOW)[0].dedupeKey;
		const later = notificationsFor(watched(a), b, new Date("2026-12-20T10:00:00Z"))[0].dedupeKey;
		expect(first).not.toBe(later);
		expect(notificationsFor(watched(a), b, NOW)[0].dedupeKey).toBe(first);
	});

	it("warns a week ahead, once per release day", () => {
		const s = day("2026-12-09", "09/12/2026");
		const [n] = notificationsFor(watched(s), s, NOW);
		expect(n.type).toBe("release_soon");
		expect(n.data).toMatchObject({ daysLeft: 5 });
		expect(n.dedupeKey).toBe("soon:42:2026-12-09");
		expect(notificationsFor(watched(day("2026-12-20", "20/12/2026")), day("2026-12-20", "20/12/2026"), NOW)).toEqual([]);
	});

	it("does not warn about a game followed in the last day", () => {
		const s = day("2026-12-09", "09/12/2026");
		expect(notificationsFor(watched(s, new Date("2026-12-04T02:00:00Z")), s, NOW)).toEqual([]);
	});

	it("announces a release on the day, only for a game followed beforehand", () => {
		const s = day("2026-12-04", "04/12/2026");
		const [n] = notificationsFor(watched(s), s, NOW);
		expect(n.type).toBe("released");
		expect(n.dedupeKey).toBe("released:42:2026-12-04");
		expect(notificationsFor(watched(s, new Date("2026-12-04T08:00:00Z")), s, NOW)).toEqual([]);
	});

	it("folds a surprise release into a single \"out today\"", () => {
		const drafts = notificationsFor(
			watched(day("2027-01-15", "15/01/2027")),
			day("2026-12-04", "04/12/2026"),
			NOW
		);
		expect(drafts.map((d) => d.type)).toEqual(["released"]);
		expect(drafts[0].data).toMatchObject({ from: "15/01/2027", date: "04/12/2026" });
	});

	it("folds a date confirmed or announced on release day into the same \"out today\"", () => {
		const confirmed = notificationsFor(
			watched(month("2026-12-31", "December 2026")),
			day("2026-12-04", "04/12/2026"),
			NOW
		);
		expect(confirmed.map((d) => d.type)).toEqual(["released"]);
		// « Earlier than planned » n'appartient qu'à une date avancée.
		expect(confirmed[0].data).not.toHaveProperty("from");
		const announced = notificationsFor(watched(none), day("2026-12-04", "04/12/2026"), NOW);
		expect(announced.map((d) => d.type)).toEqual(["released"]);
	});

	it("still announces a release a pass or two late, not a week late", () => {
		expect(notificationsFor(watched(day("2026-12-02", "02/12/2026")), day("2026-12-02", "02/12/2026"), NOW)[0]?.type).toBe("released");
		expect(notificationsFor(watched(day("2026-11-25", "25/11/2026")), day("2026-11-25", "25/11/2026"), NOW)).toEqual([]);
	});

	it("keeps a 31 December release out of emails, coming soon or out today", () => {
		const s = day("2026-12-31", "31/12/2026");
		const [soon] = notificationsFor(watched(s), s, new Date("2026-12-28T10:00:00Z"));
		expect(soon).toMatchObject({ type: "release_soon", data: { daysLeft: 3, bellOnly: true } });
		const [out] = notificationsFor(watched(s), s, new Date("2026-12-31T10:00:00Z"));
		expect(out).toMatchObject({ type: "released", data: { bellOnly: true } });
		// Le 30 décembre est une vraie date.
		const real = day("2026-12-30", "30/12/2026");
		const [other] = notificationsFor(watched(real), real, new Date("2026-12-28T10:00:00Z"));
		expect(other.data).not.toHaveProperty("bellOnly");
	});

	it("never announces an imprecise date as imminent", () => {
		const s = month("2026-12-31", "December 2026");
		expect(notificationsFor(watched(s), s, NOW)).toEqual([]);
	});

	it("reports a cancellation once, and nothing about its release", () => {
		const before = day("2026-12-06", "06/12/2026");
		const after = { ...before, status: "Cancelled" };
		const drafts = notificationsFor(watched(before), after, NOW);
		expect(drafts.map((d) => d.type)).toEqual(["cancelled"]);
		expect(notificationsFor(watched(after), after, NOW)).toEqual([]);
	});

	it("reports a first Metascore around the release", () => {
		const before = day("2026-11-20", "20/11/2026");
		const [n] = notificationsFor(watched(before), { ...before, metacritic: 87 }, NOW);
		expect(n).toMatchObject({ type: "metascore", data: { score: 87 } });
	});

	it("ignores a Metascore on a long-released or far-off game", () => {
		const old = day("2019-01-29", "29/01/2019");
		expect(notificationsFor(watched(old), { ...old, metacritic: 83 }, NOW)).toEqual([]);
		const far = month("2027-09-30", "September 2027");
		expect(notificationsFor(watched(far), { ...far, metacritic: 70 }, NOW)).toEqual([]);
	});
});

describe("repeatsAnnouncement", () => {
	const draft = (type: string, iso: string) => ({
		type: type as "released",
		data: { releaseAt: `${iso}T00:00:00.000Z` },
		dedupeKey: "k",
	});
	const past = (type: string, iso: string) => ({ type, releaseAt: new Date(`${iso}T00:00:00.000Z`) });

	it("does not announce the same release twice when its date slips by a day", () => {
		expect(repeatsAnnouncement(draft("released", "2026-12-12"), [past("released", "2026-12-11")])).toBe(true);
		expect(repeatsAnnouncement(draft("release_soon", "2026-12-15"), [past("release_soon", "2026-12-14")])).toBe(true);
	});

	it("does not call an out-today game imminent again", () => {
		expect(repeatsAnnouncement(draft("release_soon", "2026-12-12"), [past("released", "2026-12-11")])).toBe(true);
	});

	it("still says out today after out in a few days", () => {
		expect(repeatsAnnouncement(draft("released", "2026-12-11"), [past("release_soon", "2026-12-11")])).toBe(false);
	});

	it("speaks again for a release that really moved, and ignores other notifications", () => {
		expect(repeatsAnnouncement(draft("released", "2026-12-13"), [past("released", "2026-12-11")])).toBe(false);
		expect(repeatsAnnouncement(draft("release_soon", "2026-12-11"), [])).toBe(false);
		const change = { type: "date_changed" as const, data: { releaseAt: "2026-12-11T00:00:00.000Z" }, dedupeKey: "k" };
		expect(repeatsAnnouncement(change, [past("released", "2026-12-11")])).toBe(false);
	});
});

describe("snapshotOf / sameSnapshot", () => {
	it("reads the payload fields", () => {
		const s = snapshotOf({
			release_at: "2027-04-30T00:00:00.000Z",
			date_precision: "month",
			date_label: "April 2027",
			status: "Beta",
			metacritic: null,
		});
		expect(s).toEqual({ ...month("2027-04-30", "April 2027"), status: "Beta" });
	});

	it("tells an unchanged game from a changed one", () => {
		const a = month("2027-04-30", "April 2027");
		expect(sameSnapshot(a, { ...a })).toBe(true);
		expect(sameSnapshot(a, { ...a, metacritic: 80 })).toBe(false);
		expect(sameSnapshot(a, month("2027-05-31", "May 2027"))).toBe(false);
	});
});
