import {
	CONTACT_EMAIL,
	describe as describeItem,
	EmailItem,
	MAX_EMAIL_ITEMS,
	orderItems,
	readableLabel,
	renderAlertEmail,
	sentByEmail,
	subjectOf,
	supersededByRelease,
} from "./email-template";

const now = new Date("2026-12-04T09:00:00Z");

const item = (overrides: Partial<EmailItem> & Pick<EmailItem, "type" | "data">): EmailItem => ({
	igdbGameId: 1,
	gameName: "Clockwork Revolution",
	coverUrl: "//images.igdb.com/igdb/image/upload/t_cover_big/abc.jpg",
	...overrides,
});

const context = {
	siteUrl: "https://gamecalendar.app",
	unsubscribeAllUrl: "https://gamecalendar.app/unsubscribe/u.all.sig",
	unsubscribeGameUrl: (id: number) => `https://gamecalendar.app/unsubscribe/u.${id}.sig`,
	firstEmail: false,
	now,
};

describe("readableLabel", () => {
	it("spells out a day-precise label and leaves vaguer ones alone", () => {
		expect(readableLabel("14/05/2027")).toBe("14 May 2027");
		expect(readableLabel("01/12/2026")).toBe("1 December 2026");
		expect(readableLabel("Q2 2027")).toBe("Q2 2027");
		expect(readableLabel("May 2027")).toBe("May 2027");
		expect(readableLabel(null)).toBeNull();
	});
});

describe("describe", () => {
	it("words each date change by its kind", () => {
		const delayed = describeItem(
			item({ type: "date_changed", data: { kind: "delayed", from: "14/05/2027", to: "Q4 2027" } }),
			now
		);
		expect(delayed.title).toBe("Delayed");
		expect(delayed.detail).toBe("14 May 2027 → Q4 2027");
		expect(delayed.subject).toBe("Clockwork Revolution has been delayed to Q4 2027");

		const narrowed = describeItem(
			item({
				type: "date_changed",
				data: { kind: "confirmed", from: "2027", to: "Q2 2027", toPrecision: "quarter" },
			}),
			now
		);
		expect(narrowed.title).toBe("Release window narrowed");

		const tba = describeItem(
			item({ type: "date_changed", data: { kind: "tba", from: "Q2 2027", to: null } }),
			now
		);
		expect(tba.detail).toBe("Was Q2 2027, now TBA");
	});

	it("says « already out » for a date announced in the past", () => {
		const out = describeItem(
			item({
				type: "date_changed",
				data: { kind: "announced", to: "01/12/2026", releaseAt: "2026-12-01T00:00:00.000Z" },
			}),
			now
		);
		expect(out.title).toBe("Already out");
	});

	it("counts the days left from the sending day, in UTC", () => {
		const soon = (releaseAt: string) =>
			describeItem(item({ type: "release_soon", data: { date: "x", releaseAt } }), now).title;
		expect(soon("2026-12-04T00:00:00.000Z")).toBe("Out today");
		expect(soon("2026-12-05T00:00:00.000Z")).toBe("Out tomorrow");
		expect(soon("2026-12-07T00:00:00.000Z")).toBe("Out in 3 days");
		expect(soon("2026-12-01T00:00:00.000Z")).toBe("Released");
	});

	it("colours the Metascore by Metacritic's own tiers", () => {
		const tone = (score: number) =>
			describeItem(item({ type: "metascore", data: { score } }), now).tone;
		expect(tone(88)).toBe("good");
		expect(tone(62)).toBe("warn");
		expect(tone(41)).toBe("bad");
	});
});

describe("orderItems and subjectOf", () => {
	it("puts releases first and keeps the received order within a type", () => {
		const ordered = orderItems([
			{ type: "metascore", n: 1 },
			{ type: "date_changed", n: 2 },
			{ type: "released", n: 3 },
			{ type: "date_changed", n: 4 },
		]);
		expect(ordered.map((o) => o.n)).toEqual([3, 2, 4, 1]);
	});

	it("names the games, not the number of lines", () => {
		const a = item({ gameName: "A", type: "metascore", data: { score: 80 } });
		const a2 = item({ gameName: "A", type: "released", data: {} });
		const b = item({ gameName: "B", type: "metascore", data: { score: 80 } });
		const c = item({ gameName: "C", type: "metascore", data: { score: 80 } });
		const d = item({ gameName: "D", type: "metascore", data: { score: 80 } });
		expect(subjectOf([a], now)).toBe("A gets a Metascore of 80");
		expect(subjectOf([a, a2], now)).toBe("Updates on A");
		expect(subjectOf([a, b], now)).toBe("Updates on A and B");
		expect(subjectOf([a, b, c], now)).toBe("Updates on A, B and C");
		expect(subjectOf([a, b, c, d], now)).toBe("Updates on A, B and 2 more games");
	});
});

describe("supersededByRelease", () => {
	it("lets « out today » speak alone for its game, and only for its game", () => {
		const out = item({ type: "released", data: {} });
		const soon = item({ type: "release_soon", data: {} });
		const confirmed = item({ type: "date_changed", data: { kind: "confirmed" } });
		const other = item({ igdbGameId: 2, gameName: "Judas", type: "release_soon", data: {} });
		expect(supersededByRelease([soon, out, confirmed, other])).toEqual([soon, confirmed]);
		expect(supersededByRelease([soon, other])).toEqual([]);
	});
});

describe("sentByEmail", () => {
	it("keeps the first Metascore in the bell only", () => {
		expect(sentByEmail({ type: "metascore", data: { score: 84 } })).toBe(false);
	});

	it("emails every change of date, release and cancellation", () => {
		for (const type of ["date_changed", "release_soon", "released", "cancelled"])
			expect(sentByEmail({ type, data: {} })).toBe(true);
	});

	it("keeps what the rules flag bellOnly in the bell only", () => {
		const data = { kind: "changed", from: "31/12/2027", to: "2027" };
		expect(sentByEmail({ type: "date_changed", data: { ...data, bellOnly: true } })).toBe(false);
		expect(sentByEmail({ type: "date_changed", data })).toBe(true);
		// Les lignes d'avant le champ, ou sans données : envoyées comme avant.
		expect(sentByEmail({ type: "date_changed", data: null })).toBe(true);
	});
});

describe("renderAlertEmail", () => {
	const cancelled = item({
		igdbGameId: 77,
		gameName: "<script>alert(1)</script> & Co",
		type: "cancelled",
		data: { from: "Q3 2027" },
	});

	it("escapes every dynamic value in the HTML", () => {
		const { html } = renderAlertEmail([cancelled], context);
		expect(html).not.toContain("<script>alert(1)</script>");
		expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt; &amp; Co");
	});

	it("carries the global and the per-game unsubscribe links, in HTML and text", () => {
		const { html, text } = renderAlertEmail([cancelled], context);
		for (const body of [html, text]) {
			expect(body).toContain(context.unsubscribeAllUrl);
			expect(body).toContain(context.unsubscribeGameUrl(77));
		}
	});

	it("gives the contact address of the legal pages, in HTML and text", () => {
		const { html, text } = renderAlertEmail([cancelled], context);
		expect(html).toContain(`mailto:${CONTACT_EMAIL}`);
		expect(text).toContain(CONTACT_EMAIL);
		expect(CONTACT_EMAIL).toBe("contact@gamecalendar.app");
	});

	it("links each game to its card and asks the small cover over HTTPS", () => {
		const { html } = renderAlertEmail([cancelled], context);
		expect(html).toContain("https://gamecalendar.app/?game=77");
		expect(html).toContain("https://images.igdb.com/igdb/image/upload/t_cover_small/abc.jpg");
	});

	it("introduces itself only in the first email", () => {
		const first = renderAlertEmail([cancelled], { ...context, firstEmail: true });
		const later = renderAlertEmail([cancelled], context);
		expect(first.text.length).toBeGreaterThan(later.text.length);
	});

	it("summarises what does not fit in one line", () => {
		const many = Array.from({ length: MAX_EMAIL_ITEMS + 3 }, (_, i) =>
			item({ igdbGameId: i + 1, gameName: `Game ${i + 1}`, type: "metascore", data: { score: 80 } })
		);
		const { html, text } = renderAlertEmail(many, context);
		expect(html).not.toContain(`?game=${MAX_EMAIL_ITEMS + 1}"`);
		expect(text).toContain("3 more updates");
	});
});
